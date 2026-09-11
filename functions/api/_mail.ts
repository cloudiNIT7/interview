/**
 * Transactional email for assessment reports, sent from your own domain.
 *
 * Supports Resend, SendGrid or Mailgun — whichever key is configured. All three
 * are plain REST APIs, so they work inside the Cloudflare Workers runtime
 * (Nodemailer and other SMTP clients do not).
 *
 * SECURITY: this module never accepts caller-supplied HTML. The message is
 * rendered here from structured, HTML-escaped fields, and the sender, subject
 * and BCC are fixed server-side. The caller only chooses the recipient.
 */
import { bareAddress, sendViaSmtp } from './_smtp';

export interface MailEnv {
  /** SMTP submission (preferred when set). Port 587 with STARTTLS. */
  SMTP_HOST?: string;
  SMTP_PORT?: string;
  SMTP_USER?: string;
  SMTP_PASS?: string;

  /** HTTP API providers, used when SMTP is not configured. */
  RESEND_API_KEY?: string;
  SENDGRID_API_KEY?: string;
  MAILGUN_API_KEY?: string;
  /** Required for Mailgun, e.g. `mg.yourdomain.com`. */
  MAILGUN_DOMAIN?: string;
  /** Region host override, e.g. `api.eu.mailgun.net`. */
  MAILGUN_HOST?: string;

  /**
   * Sender address. Either `you@domain.com` or `Display Name <you@domain.com>`.
   * Required for sending. With SMTP this must match the authenticated account,
   * or the provider will reject or rewrite it.
   */
  MAIL_FROM?: string;
  MAIL_REPLY_TO?: string;
  /** Optional fixed archive copy, e.g. the hiring team inbox. */
  MAIL_BCC?: string;
  /** Test-only override of the HTTP provider base URL. */
  MAIL_BASE_URL?: string;
  /**
   * Absolute https URL of the logo shown in the email header. Defaults to the
   * copy served by this deployment, so the asset lives with the code rather
   * than on a third-party image host.
   */
  MAIL_LOGO_URL?: string;
  /** Brand name shown beside the logo, and used as the logo's alt text. */
  MAIL_BRAND?: string;
}

/** Logo path served from this site's own origin (see `public/logo.png`). */
export const LOGO_PATH = '/logo.png';
/** Used when the request origin is not publicly reachable, e.g. local dev. */
export const FALLBACK_ORIGIN = 'https://ai-interview-esc.pages.dev';
export const DEFAULT_BRAND = 'CloudInit';

export interface MailBranding {
  logoUrl: string;
  brand: string;
}

/**
 * Resolves the branding for an outgoing email.
 *
 * The logo must be fetchable by the recipient's mail client long after sending,
 * so a localhost origin is never used. An explicit `MAIL_LOGO_URL` always wins.
 */
export function branding(env: MailEnv, requestUrl?: string): MailBranding {
  let origin = FALLBACK_ORIGIN;
  if (requestUrl) {
    try {
      const url = new URL(requestUrl);
      const reachable = url.protocol === 'https:' && !/^(localhost|127\.|\[::1\])/.test(url.hostname);
      if (reachable) origin = url.origin;
    } catch {
      /* keep the fallback */
    }
  }

  return {
    logoUrl: env.MAIL_LOGO_URL || `${origin}${LOGO_PATH}`,
    brand: env.MAIL_BRAND || DEFAULT_BRAND,
  };
}

export type MailProviderId = 'smtp' | 'resend' | 'sendgrid' | 'mailgun';

export function detectProvider(env: MailEnv): MailProviderId | null {
  // SMTP first: it is the transport the operator configured most explicitly.
  if (env.SMTP_HOST && env.SMTP_USER && env.SMTP_PASS) return 'smtp';
  if (env.RESEND_API_KEY) return 'resend';
  if (env.SENDGRID_API_KEY) return 'sendgrid';
  if (env.MAILGUN_API_KEY && env.MAILGUN_DOMAIN) return 'mailgun';
  return null;
}

export function mailConfigured(env: MailEnv): boolean {
  return Boolean(detectProvider(env) && env.MAIL_FROM);
}

/** The domain reports are sent from, for display in the UI. */
export function senderDomain(env: MailEnv): string | null {
  const from = env.MAIL_FROM;
  if (!from) return null;
  const match = from.match(/<([^>]+)>/);
  const address = (match ? match[1] : from).trim();
  const at = address.lastIndexOf('@');
  return at === -1 ? null : address.slice(at + 1);
}

export function isValidEmail(value: unknown): value is string {
  return typeof value === 'string' && /^[^\s@]+@[^\s@.]+(\.[^\s@.]+)+$/.test(value.trim()) && value.length <= 254;
}

/** Escapes text for safe interpolation into HTML. */
export function escapeHtml(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export interface ReportPayload {
  candidateName: string;
  candidateEmail: string;
  topic: string;
  experienceLevel: string;
  completedAt: string;
  overallScore: number;
  technicalProficiency: number;
  communication: number;
  strengths: string[];
  weaknesses: string[];
  missingImports: string[];
  detailedEvaluation: string;
  transcript: { role: string; text: string }[];
}

function band(score: number): { label: string; colour: string } {
  if (score >= 80) return { label: 'Strong', colour: '#047857' };
  if (score >= 60) return { label: 'Competent', colour: '#0369a1' };
  if (score >= 40) return { label: 'Developing', colour: '#b45309' };
  return { label: 'Needs work', colour: '#b91c1c' };
}

function scoreCell(label: string, score: number): string {
  const { label: bandLabel, colour } = band(score);
  return `
    <td style="padding:0 6px;width:33.33%;vertical-align:top;">
      <div style="border:1px solid #e2e8f0;border-radius:8px;padding:14px;text-align:center;">
        <div style="font-size:11px;color:#64748b;text-transform:uppercase;letter-spacing:.04em;">${escapeHtml(label)}</div>
        <div style="font-size:28px;font-weight:700;color:${colour};margin-top:6px;line-height:1;">${score}<span style="font-size:13px;color:#94a3b8;font-weight:500;">/100</span></div>
        <div style="font-size:11px;color:${colour};margin-top:4px;">${bandLabel}</div>
      </div>
    </td>`;
}

function bulletList(items: string[], colour: string): string {
  if (items.length === 0) {
    return '<p style="margin:0;color:#94a3b8;font-size:14px;">None recorded.</p>';
  }
  return `<ul style="margin:0;padding-left:18px;">${items
    .map(
      (item) =>
        `<li style="font-size:14px;line-height:1.6;color:#334155;margin-bottom:6px;"><span style="color:${colour};">&#9679;</span> ${escapeHtml(item)}</li>`,
    )
    .join('')}</ul>`;
}

function section(title: string, inner: string): string {
  return `
    <tr><td style="padding:0 24px 20px;">
      <h2 style="font-size:13px;font-weight:600;color:#0f172a;text-transform:uppercase;letter-spacing:.05em;margin:0 0 10px;padding-bottom:8px;border-bottom:1px solid #e2e8f0;">${escapeHtml(title)}</h2>
      ${inner}
    </td></tr>`;
}

/**
 * Renders the report as table-based HTML. Email clients (notably Outlook) have
 * poor support for flexbox and grid, so tables and inline styles are correct here.
 */
export function renderReportHtml(
  r: ReportPayload,
  brand: MailBranding = { logoUrl: `${FALLBACK_ORIGIN}${LOGO_PATH}`, brand: DEFAULT_BRAND },
): string {
  const paragraphs = r.detailedEvaluation
    .split(/\n{2,}/)
    .filter((p) => p.trim())
    .map(
      (p) => `<p style="font-size:14px;line-height:1.7;color:#334155;margin:0 0 12px;">${escapeHtml(p.trim())}</p>`,
    )
    .join('');

  const transcriptRows = r.transcript
    .slice(0, 80)
    .map((entry) => {
      const isCandidate = entry.role === 'user';
      return `<tr>
        <td style="padding:6px 10px 6px 0;vertical-align:top;white-space:nowrap;font-size:11px;font-weight:600;color:${isCandidate ? '#4f46e5' : '#64748b'};">${isCandidate ? 'Candidate' : 'Interviewer'}</td>
        <td style="padding:6px 0;font-size:13px;line-height:1.6;color:#334155;">${escapeHtml(entry.text)}</td>
      </tr>`;
    })
    .join('');

  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Technical assessment report</title></head>
<body style="margin:0;padding:24px 12px;background:#f8fafc;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;">
<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="max-width:640px;margin:0 auto;background:#ffffff;border:1px solid #e2e8f0;border-radius:12px;">

  <!-- Brand header. Explicit width/height keeps the layout stable in clients
       that block remote images by default. -->
  <tr><td style="padding:20px 24px;border-bottom:1px solid #e2e8f0;">
    <table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr>
      <td style="vertical-align:middle;padding-right:10px;">
        <img src="${escapeHtml(brand.logoUrl)}" alt="${escapeHtml(brand.brand)}" width="36" height="36"
             style="display:block;width:36px;height:36px;border:0;border-radius:8px;" />
      </td>
      <td style="vertical-align:middle;">
        <span style="font-size:15px;font-weight:700;color:#0f172a;letter-spacing:-0.01em;">${escapeHtml(brand.brand)}</span><br>
        <span style="font-size:11px;color:#94a3b8;">Technical Interview Platform</span>
      </td>
    </tr></table>
  </td></tr>

  <tr><td style="padding:24px 24px 8px;">
    <h1 style="font-size:18px;font-weight:600;color:#0f172a;margin:0 0 4px;">Technical assessment report</h1>
    <p style="font-size:14px;color:#475569;margin:0;">${escapeHtml(r.candidateName)} &middot; ${escapeHtml(r.topic)}</p>
    <p style="font-size:12px;color:#94a3b8;margin:6px 0 0;">${escapeHtml(r.experienceLevel)} level &middot; ${escapeHtml(r.completedAt)}</p>
  </td></tr>

  <tr><td style="padding:16px 18px 20px;">
    <table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%"><tr>
      ${scoreCell('Overall', r.overallScore)}
      ${scoreCell('Technical', r.technicalProficiency)}
      ${scoreCell('Communication', r.communication)}
    </tr></table>
  </td></tr>

  ${section('Strengths', bulletList(r.strengths, '#047857'))}
  ${section('Areas to improve', bulletList(r.weaknesses, '#b45309'))}
  ${r.missingImports.length > 0 ? section('Concepts not referenced', bulletList(r.missingImports, '#b91c1c')) : ''}
  ${section('Assessor summary', paragraphs || '<p style="margin:0;color:#94a3b8;font-size:14px;">No summary produced.</p>')}
  ${transcriptRows ? section('Interview transcript', `<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%">${transcriptRows}</table>`) : ''}

  <tr><td style="padding:8px 24px 24px;border-top:1px solid #e2e8f0;">
    <p style="font-size:12px;color:#94a3b8;margin:0;line-height:1.6;">
      Generated automatically by ${escapeHtml(brand.brand)} from your interview transcript, as practice feedback.
      You are receiving it because this address was entered at the start of the session.
    </p>
  </td></tr>
</table>
</body></html>`;
}

/** Plain-text alternative, which improves deliverability and accessibility. */
export function renderReportText(r: ReportPayload): string {
  const list = (items: string[]) => (items.length ? items.map((i) => `  - ${i}`).join('\n') : '  None recorded.');
  return [
    'TECHNICAL ASSESSMENT REPORT',
    `${r.candidateName} | ${r.topic} | ${r.experienceLevel} level`,
    r.completedAt,
    '',
    `Overall: ${r.overallScore}/100`,
    `Technical proficiency: ${r.technicalProficiency}/100`,
    `Communication: ${r.communication}/100`,
    '',
    'STRENGTHS',
    list(r.strengths),
    '',
    'AREAS TO IMPROVE',
    list(r.weaknesses),
    '',
    ...(r.missingImports.length ? ['CONCEPTS NOT REFERENCED', list(r.missingImports), ''] : []),
    'ASSESSOR SUMMARY',
    r.detailedEvaluation || 'No summary produced.',
    '',
    '---',
    'Generated automatically from your interview transcript.',
  ].join('\n');
}

export interface SendResult {
  ok: boolean;
  provider: MailProviderId;
  status: number;
  detail?: string;
}

/** Sends the message through whichever provider is configured. */
export async function sendMail(
  env: MailEnv,
  options: { to: string; subject: string; html: string; text: string },
): Promise<SendResult> {
  const provider = detectProvider(env);
  if (!provider || !env.MAIL_FROM) {
    return { ok: false, provider: 'resend', status: 503, detail: 'Email is not configured.' };
  }

  const from = env.MAIL_FROM;
  const bcc = env.MAIL_BCC && isValidEmail(env.MAIL_BCC) ? env.MAIL_BCC : undefined;
  const replyTo = env.MAIL_REPLY_TO && isValidEmail(env.MAIL_REPLY_TO) ? env.MAIL_REPLY_TO : undefined;

  // ------------------------------------------------------------------- SMTP
  if (provider === 'smtp') {
    const port = Number(env.SMTP_PORT ?? '587');
    // Cloudflare blocks outbound port 25 outright; 587 submission is permitted.
    if (port === 25) {
      return { ok: false, provider, status: 400, detail: 'Port 25 is blocked by Cloudflare. Use 587.' };
    }
    const result = await sendViaSmtp(
      { host: env.SMTP_HOST!, port, user: env.SMTP_USER!, pass: env.SMTP_PASS! },
      {
        fromHeader: from,
        fromAddress: bareAddress(from),
        to: options.to,
        bcc,
        replyTo,
        subject: options.subject,
        text: options.text,
        html: options.html,
      },
    );
    return result.ok
      ? { ok: true, provider, status: 250 }
      : { ok: false, provider, status: 502, detail: result.detail };
  }

  // ------------------------------------------------------- HTTP API providers
  let url: string;
  let init: RequestInit;

  if (provider === 'resend') {
    url = `${(env.MAIL_BASE_URL || 'https://api.resend.com').replace(/\/+$/, '')}/emails`;
    init = {
      method: 'POST',
      headers: { authorization: `Bearer ${env.RESEND_API_KEY}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        from,
        to: [options.to],
        subject: options.subject,
        html: options.html,
        text: options.text,
        ...(bcc ? { bcc: [bcc] } : {}),
        ...(replyTo ? { reply_to: replyTo } : {}),
      }),
    };
  } else if (provider === 'sendgrid') {
    const fromMatch = from.match(/^(.*?)\s*<([^>]+)>$/);
    url = `${(env.MAIL_BASE_URL || 'https://api.sendgrid.com').replace(/\/+$/, '')}/v3/mail/send`;
    init = {
      method: 'POST',
      headers: { authorization: `Bearer ${env.SENDGRID_API_KEY}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        personalizations: [{ to: [{ email: options.to }], ...(bcc ? { bcc: [{ email: bcc }] } : {}) }],
        from: fromMatch ? { name: fromMatch[1].replace(/"/g, ''), email: fromMatch[2] } : { email: from },
        subject: options.subject,
        content: [
          { type: 'text/plain', value: options.text },
          { type: 'text/html', value: options.html },
        ],
        ...(replyTo ? { reply_to: { email: replyTo } } : {}),
      }),
    };
  } else {
    const host = env.MAILGUN_HOST || 'api.mailgun.net';
    url = `${(env.MAIL_BASE_URL || `https://${host}`).replace(/\/+$/, '')}/v3/${env.MAILGUN_DOMAIN}/messages`;
    const form = new URLSearchParams({
      from,
      to: options.to,
      subject: options.subject,
      text: options.text,
      html: options.html,
    });
    if (bcc) form.set('bcc', bcc);
    if (replyTo) form.set('h:Reply-To', replyTo);
    init = {
      method: 'POST',
      headers: {
        authorization: `Basic ${btoa(`api:${env.MAILGUN_API_KEY}`)}`,
        'content-type': 'application/x-www-form-urlencoded',
      },
      body: form.toString(),
    };
  }

  try {
    const res = await fetch(url, init);
    if (!res.ok) {
      const detail = await res.text().catch(() => '');
      return { ok: false, provider, status: res.status, detail: detail.slice(0, 400) };
    }
    return { ok: true, provider, status: res.status };
  } catch (err: any) {
    return { ok: false, provider, status: 502, detail: err?.message || 'Network error' };
  }
}
