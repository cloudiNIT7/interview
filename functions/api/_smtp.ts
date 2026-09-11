/**
 * SMTP client for the Cloudflare Workers runtime.
 *
 * Cloudflare blocks outbound port 25 but permits 587, so STARTTLS submission
 * works. Verified against smtp.gmail.com from production:
 *   587  -> "220 smtp.gmail.com ESMTP ... gsmtp"
 *   25   -> "Connections to port 25 are prohibited"
 *
 * Deliberately small: connect, EHLO, STARTTLS, AUTH LOGIN, MAIL/RCPT/DATA, QUIT.
 * No connection pooling or pipelining — one message per request is all this app
 * needs, and the report is sent once per interview.
 */
import { connect } from 'cloudflare:sockets';

export interface SmtpConfig {
  host: string;
  port: number;
  user: string;
  pass: string;
}

export interface SmtpMessage {
  fromHeader: string;
  fromAddress: string;
  to: string;
  bcc?: string;
  replyTo?: string;
  subject: string;
  text: string;
  html: string;
}

const CRLF = '\r\n';
/** Guard against a server that accepts the connection then never replies. */
const REPLY_TIMEOUT_MS = 15000;

/** Extracts the bare address from `Display Name <addr@host>` or `addr@host`. */
export function bareAddress(value: string): string {
  const match = value.match(/<([^>]+)>/);
  return (match ? match[1] : value).trim();
}

/** RFC 2047 encodes a header value only when it contains non-ASCII characters. */
function encodeHeader(value: string): string {
  if (!/[^\x20-\x7E]/.test(value)) return value;
  const bytes = new TextEncoder().encode(value);
  let binary = '';
  for (const b of bytes) binary += String.fromCharCode(b);
  return `=?UTF-8?B?${btoa(binary)}?=`;
}

/** Base64 for AUTH LOGIN, which is defined over octets. */
function b64(value: string): string {
  const bytes = new TextEncoder().encode(value);
  let binary = '';
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary);
}

/**
 * Prepares a body for the DATA command: normalise newlines to CRLF and
 * dot-stuff, so a line consisting of "." cannot terminate the message early.
 */
function prepareBody(body: string): string {
  return body
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .split('\n')
    .map((line) => (line.startsWith('.') ? '.' + line : line))
    .join(CRLF);
}

class SmtpSession {
  private socket: ReturnType<typeof connect>;
  private reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
  private writer: WritableStreamDefaultWriter<Uint8Array> | null = null;
  private buffer = '';
  private decoder = new TextDecoder();
  private encoder = new TextEncoder();
  /** Command/response log, surfaced on failure to make diagnosis possible. */
  readonly trace: string[] = [];

  constructor(host: string, port: number) {
    this.socket = connect({ hostname: host, port }, { secureTransport: 'starttls', allowHalfOpen: false });
    this.bind();
  }

  private bind() {
    this.reader = this.socket.readable.getReader();
    this.writer = this.socket.writable.getWriter();
  }

  private unbind() {
    try {
      this.reader?.releaseLock();
    } catch {
      /* already released */
    }
    try {
      this.writer?.releaseLock();
    } catch {
      /* already released */
    }
    this.reader = null;
    this.writer = null;
  }

  /** Upgrades the plaintext connection to TLS and rebinds the streams. */
  upgrade() {
    this.unbind();
    this.socket = this.socket.startTls();
    this.buffer = '';
    this.bind();
  }

  /**
   * Reads one complete SMTP reply. Multi-line replies use `250-` continuations
   * and terminate on a line of the form `250 `.
   */
  private async readReply(): Promise<{ code: number; text: string }> {
    const deadline = Date.now() + REPLY_TIMEOUT_MS;

    for (;;) {
      const complete = this.buffer.match(/^(?:\d{3}-[^\r\n]*\r?\n)*(\d{3})(?: [^\r\n]*)?\r?\n/);
      if (complete) {
        const raw = complete[0];
        this.buffer = this.buffer.slice(raw.length);
        const reply = { code: Number(complete[1]), text: raw.trim() };
        this.trace.push(`S: ${reply.text.replace(/\r?\n/g, ' | ').slice(0, 300)}`);
        return reply;
      }

      if (Date.now() > deadline) throw new Error(`SMTP timeout waiting for a reply. Buffer: ${this.buffer.slice(0, 120)}`);
      if (!this.reader) throw new Error('SMTP stream is not bound.');

      const { value, done } = await this.reader.read();
      if (done) throw new Error(`SMTP connection closed unexpectedly. Buffer: ${this.buffer.slice(0, 120)}`);
      this.buffer += this.decoder.decode(value, { stream: true });
    }
  }

  /** Sends a line and returns the reply. `redact` hides credentials from traces. */
  async command(line: string, redact = false): Promise<{ code: number; text: string }> {
    if (!this.writer) throw new Error('SMTP stream is not bound.');
    this.trace.push(`C: ${redact ? '<redacted>' : line.slice(0, 200)}`);
    await this.writer.write(this.encoder.encode(line + CRLF));
    return this.readReply();
  }

  /** Writes raw payload with no reply expected (used for the DATA body). */
  async write(payload: string) {
    if (!this.writer) throw new Error('SMTP stream is not bound.');
    await this.writer.write(this.encoder.encode(payload));
  }

  async expect(reply: { code: number; text: string }, allowed: number[], step: string) {
    if (!allowed.includes(reply.code)) {
      throw new Error(`SMTP ${step} failed: ${reply.text.replace(/\r?\n/g, ' ').slice(0, 220)}`);
    }
  }

  /** Reads a reply with no command sent: the greeting, or the DATA ack. */
  async reply(): Promise<{ code: number; text: string }> {
    return this.readReply();
  }

  async close() {
    this.unbind();
    try {
      await this.socket.close();
    } catch {
      /* already closed */
    }
  }
}

export interface SmtpResult {
  ok: boolean;
  detail?: string;
  trace: string[];
}

/** Sends one message over SMTP submission with STARTTLS. */
export async function sendViaSmtp(config: SmtpConfig, message: SmtpMessage): Promise<SmtpResult> {
  const session = new SmtpSession(config.host, config.port);
  const domain = config.host.split('.').slice(-2).join('.') || 'localhost';

  try {
    await session.expect(await session.reply(), [220], 'greeting');
    await session.expect(await session.command(`EHLO ${domain}`), [250], 'EHLO');
    await session.expect(await session.command('STARTTLS'), [220], 'STARTTLS');

    session.upgrade();

    // The EHLO must be repeated on the encrypted channel.
    await session.expect(await session.command(`EHLO ${domain}`), [250], 'EHLO (TLS)');

    await session.expect(await session.command('AUTH LOGIN'), [334], 'AUTH LOGIN');
    await session.expect(await session.command(b64(config.user), true), [334], 'AUTH username');
    await session.expect(await session.command(b64(config.pass), true), [235], 'AUTH password');

    await session.expect(await session.command(`MAIL FROM:<${message.fromAddress}>`), [250], 'MAIL FROM');
    await session.expect(await session.command(`RCPT TO:<${message.to}>`), [250, 251], 'RCPT TO');
    if (message.bcc) {
      await session.expect(await session.command(`RCPT TO:<${message.bcc}>`), [250, 251], 'RCPT TO (bcc)');
    }
    await session.expect(await session.command('DATA'), [354], 'DATA');

    const boundary = `b${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
    const headers = [
      `From: ${message.fromHeader}`,
      `To: ${message.to}`,
      ...(message.replyTo ? [`Reply-To: ${message.replyTo}`] : []),
      `Subject: ${encodeHeader(message.subject)}`,
      `Date: ${new Date().toUTCString()}`,
      `Message-ID: <${boundary}@${bareAddress(message.fromAddress).split('@')[1] || domain}>`,
      'MIME-Version: 1.0',
      `Content-Type: multipart/alternative; boundary="${boundary}"`,
    ].join(CRLF);

    const body = [
      headers,
      '',
      `--${boundary}`,
      'Content-Type: text/plain; charset="UTF-8"',
      'Content-Transfer-Encoding: 8bit',
      '',
      prepareBody(message.text),
      '',
      `--${boundary}`,
      'Content-Type: text/html; charset="UTF-8"',
      'Content-Transfer-Encoding: 8bit',
      '',
      prepareBody(message.html),
      '',
      `--${boundary}--`,
      '',
    ].join(CRLF);

    await session.write(body + CRLF + '.' + CRLF);
    // The queue acknowledgement is the reply to the terminating dot; read it
    // directly rather than sending another command, which would desync replies.
    await session.expect(await session.reply(), [250], 'end of DATA');

    await session.command('QUIT');
    await session.close();
    return { ok: true, trace: session.trace };
  } catch (err: any) {
    await session.close();
    return { ok: false, detail: err?.message || String(err), trace: session.trace };
  }
}
