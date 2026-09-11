/**
 * Browser-side client for the same-origin LLM proxy (`/api/*`).
 * No API key is ever present in this bundle.
 *
 * Provider strategy:
 *   groq   - live interview turns (~0.4-0.8s round trip)
 *   nvidia - fallback, and available for deep reasoning
 */

export type ProviderId = 'groq' | 'cerebras' | 'openrouter' | 'nvidia';

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface ChatOptions {
  /** Preferred provider. The server falls back to others automatically. */
  provider?: ProviderId;
  model?: string;
  temperature?: number;
  topP?: number;
  maxTokens?: number;
  /**
   * Deep reasoning. Maps to `reasoning_effort: high` on Groq and Cerebras and to
   * `enable_thinking` on NVIDIA. Keep it off for live voice turns.
   */
  enableThinking?: boolean;
  reasoningBudget?: number;
  signal?: AbortSignal;
}

export interface ProviderStatus {
  id: ProviderId;
  label: string;
  configured: boolean;
  model: string;
  supportsThinking: boolean;
}

export interface EmailStatus {
  enabled: boolean;
  provider: 'resend' | 'sendgrid' | 'mailgun' | null;
  /** Domain reports are sent from, e.g. "yourdomain.com". */
  domain: string | null;
}

export interface HealthStatus {
  ok: boolean;
  providers: ProviderStatus[];
  failoverChain: ProviderId[];
  defaultProvider: ProviderId;
  keyConfigured: boolean;
  requiresAppToken: boolean;
  thinkingDefault: boolean;
  email: EmailStatus;
}

/** Strips reasoning scratchpads that would otherwise be spoken aloud. */
export function stripReasoning(text: string): string {
  return text.replace(/<think>[\s\S]*?<\/think>/gi, '').replace(/<\/?think>/gi, '');
}

export async function checkHealth(): Promise<HealthStatus> {
  const res = await fetch('/api/health', { headers: { accept: 'application/json' } });
  if (!res.ok) throw new Error(`Health check failed (${res.status})`);
  return res.json();
}

async function readError(res: Response): Promise<string> {
  try {
    const body = await res.json();
    return (body as any)?.error || `Request failed (${res.status})`;
  } catch {
    return `Request failed (${res.status})`;
  }
}

function requestBody(messages: ChatMessage[], options: ChatOptions, extra: Record<string, unknown>) {
  return JSON.stringify({
    messages,
    provider: options.provider,
    model: options.model,
    temperature: options.temperature ?? 0.7,
    top_p: options.topP ?? 0.95,
    enable_thinking: options.enableThinking ?? false,
    reasoning_budget: options.reasoningBudget,
    ...extra,
  });
}

/**
 * Streams a chat completion, invoking `onDelta` with each text fragment.
 * Resolves with the full assistant message.
 *
 * Reasoning models emit their scratchpad on a separate field
 * (`reasoning_content` on NVIDIA, `reasoning` on Groq). That is routed to
 * `onReasoning` and excluded from the return value so it is never spoken.
 */
export async function streamChat(
  messages: ChatMessage[],
  onDelta: (delta: string) => void,
  options: ChatOptions & { onReasoning?: (delta: string) => void } = {},
): Promise<string> {
  const res = await fetch('/api/chat', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    signal: options.signal,
    body: requestBody(messages, options, { stream: true, max_tokens: options.maxTokens ?? 400 }),
  });

  if (!res.ok || !res.body) {
    throw new Error(await readError(res));
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let full = '';

  while (true) {
    const { value, done } = await reader.read();
    if (done) break;

    buffer += decoder.decode(value, { stream: true });

    // SSE frames are separated by a blank line.
    let boundary = buffer.indexOf('\n\n');
    while (boundary !== -1) {
      const frame = buffer.slice(0, boundary);
      buffer = buffer.slice(boundary + 2);
      boundary = buffer.indexOf('\n\n');

      for (const line of frame.split('\n')) {
        if (!line.startsWith('data:')) continue;
        const payload = line.slice(5).trim();
        if (!payload || payload === '[DONE]') continue;

        try {
          const parsed = JSON.parse(payload);
          const delta = parsed?.choices?.[0]?.delta ?? {};

          const reasoning: string = delta.reasoning_content ?? delta.reasoning ?? '';
          if (reasoning) options.onReasoning?.(reasoning);

          const content: string = delta.content ?? '';
          if (content) {
            full += content;
            onDelta(content);
          }
        } catch {
          /* ignore keep-alive / partial frames */
        }
      }
    }
  }

  return full;
}

/** Non-streaming structured output. Returns null when the model misbehaves. */
export async function chatJson<T>(messages: ChatMessage[], options: ChatOptions = {}): Promise<T | null> {
  const res = await fetch('/api/json', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    signal: options.signal,
    body: requestBody(messages, { temperature: 0.3, ...options }, {
      stream: false,
      max_tokens: options.maxTokens ?? 1200,
    }),
  });

  if (!res.ok) {
    throw new Error(await readError(res));
  }

  const body = await res.json();
  return ((body as any)?.data ?? null) as T | null;
}

/**
 * Runs `chatJson` against the preferred provider and transparently retries on
 * the other one. Providers retire models and rate-limit independently, so a
 * single failure should not cost the user their whole report.
 */
export async function chatJsonWithFallback<T>(
  messages: ChatMessage[],
  primary: ChatOptions,
  fallback: ChatOptions,
): Promise<{ data: T | null; usedFallback: boolean }> {
  try {
    const data = await chatJson<T>(messages, primary);
    if (data) return { data, usedFallback: false };
  } catch (err) {
    console.warn(`Primary provider (${primary.provider ?? 'default'}) failed:`, err);
  }

  const data = await chatJson<T>(messages, fallback);
  return { data, usedFallback: true };
}
