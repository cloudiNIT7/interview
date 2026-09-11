/**
 * Provider-agnostic LLM proxy with automatic failover.
 *
 * Four OpenAI-compatible backends are supported. A request tries the preferred
 * provider first and then walks the rest of the chain, so a rate limit, an
 * expired key or an outage at one provider does not interrupt an interview.
 *
 * API keys never leave the edge runtime: the browser only talks to `/api/*` on
 * the same origin.
 */

export interface Env {
  GROQ_API_KEY?: string;
  CEREBRAS_API_KEY?: string;
  OPENROUTER_API_KEY?: string;
  NVIDIA_API_KEY?: string;

  GROQ_MODEL?: string;
  CEREBRAS_MODEL?: string;
  OPENROUTER_MODEL?: string;
  NVIDIA_MODEL?: string;

  GROQ_BASE_URL?: string;
  CEREBRAS_BASE_URL?: string;
  OPENROUTER_BASE_URL?: string;
  NVIDIA_BASE_URL?: string;

  /** Preferred first provider. Defaults to the head of PROVIDER_CHAIN. */
  DEFAULT_PROVIDER?: string;
  /** `"true"` enables deep reasoning by default. Off is right for live voice. */
  ENABLE_THINKING?: string;
  /** When set, `/api/*` requires an `x-app-token` header. */
  APP_ACCESS_TOKEN?: string;
}

export type ProviderId = 'groq' | 'cerebras' | 'openrouter' | 'nvidia';

/**
 * Failover order, fastest and most reliable first. Measured 2026-09-11:
 * groq ~0.5s, cerebras ~0.3s (but see note), openrouter ~0.6-1.8s,
 * nvidia 1.9s best case and 150s worst.
 */
export const PROVIDER_CHAIN: ProviderId[] = ['groq', 'cerebras', 'openrouter', 'nvidia'];

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

interface ProviderSpec {
  id: ProviderId;
  label: string;
  defaultBaseUrl: string;
  keyEnv: keyof Env;
  baseUrlEnv: keyof Env;
  modelEnv: keyof Env;
  fallbackModel: string;
  /** Models verified available on the provider. */
  models: Set<string>;
  /** Subset accepting reasoning controls. */
  reasoningModels: Set<string>;
  supportsJsonMode: boolean;
  /** Extra headers some providers require. */
  headers?: Record<string, string>;
  applyReasoning?(payload: Record<string, unknown>, body: ParsedBody): void;
}

export const PROVIDERS: Record<ProviderId, ProviderSpec> = {
  // Verified against GET /openai/v1/models on 2026-09-11.
  groq: {
    id: 'groq',
    label: 'Groq',
    defaultBaseUrl: 'https://api.groq.com/openai/v1',
    keyEnv: 'GROQ_API_KEY',
    baseUrlEnv: 'GROQ_BASE_URL',
    modelEnv: 'GROQ_MODEL',
    fallbackModel: 'openai/gpt-oss-120b',
    models: new Set([
      'openai/gpt-oss-120b',
      'openai/gpt-oss-20b',
      'qwen/qwen3.8-27b',
      'qwen/qwen3.6-27b',
      'groq/compound',
      'groq/compound-mini',
    ]),
    reasoningModels: new Set(['openai/gpt-oss-120b', 'openai/gpt-oss-20b']),
    supportsJsonMode: true,
    applyReasoning(payload, body) {
      // gpt-oss always reasons; the effort dial controls latency.
      payload.reasoning_effort = body.enableThinking ? 'high' : 'low';
    },
  },

  // Verified against GET /v1/models on 2026-09-11.
  // Note: api.cerebras.ai sits behind Cloudflare and returns 403 (error 1010)
  // to requests without a User-Agent, which is what a bare Worker fetch sends.
  cerebras: {
    id: 'cerebras',
    label: 'Cerebras',
    defaultBaseUrl: 'https://api.cerebras.ai/v1',
    keyEnv: 'CEREBRAS_API_KEY',
    baseUrlEnv: 'CEREBRAS_BASE_URL',
    modelEnv: 'CEREBRAS_MODEL',
    fallbackModel: 'gpt-oss-120b',
    models: new Set(['gpt-oss-120b', 'qwen-3.8-27b']),
    reasoningModels: new Set(['gpt-oss-120b']),
    supportsJsonMode: true,
    headers: {
      'user-agent': 'ai-interview/1.0 (+https://ai-interview-esc.pages.dev)',
    },
    applyReasoning(payload, body) {
      payload.reasoning_effort = body.enableThinking ? 'high' : 'low';
    },
  },

  // Verified against GET /api/v1/models on 2026-09-11 (free tier).
  openrouter: {
    id: 'openrouter',
    label: 'OpenRouter',
    defaultBaseUrl: 'https://openrouter.ai/api/v1',
    keyEnv: 'OPENROUTER_API_KEY',
    baseUrlEnv: 'OPENROUTER_BASE_URL',
    modelEnv: 'OPENROUTER_MODEL',
    fallbackModel: 'nvidia/nemotron-3-super-120b-a12b:free',
    models: new Set([
      'nvidia/nemotron-3-super-120b-a12b:free',
      'nex-agi/nex-n2.5-pro:free',
      'nex-agi/nex-n2.5-mini:free',
      'dots-studio/dots-3-note-preview:free',
      'google/gemma-4-31b-it:free',
    ]),
    // Reasoning params vary per underlying model, so they are not forwarded.
    reasoningModels: new Set(),
    supportsJsonMode: true,
    headers: {
      // OpenRouter attributes traffic using these.
      'HTTP-Referer': 'https://ai-interview-esc.pages.dev',
      'X-Title': 'AI Interview',
    },
  },

  // Verified against GET /v1/models on 2026-09-11.
  nvidia: {
    id: 'nvidia',
    label: 'NVIDIA NIM',
    defaultBaseUrl: 'https://integrate.api.nvidia.com/v1',
    keyEnv: 'NVIDIA_API_KEY',
    baseUrlEnv: 'NVIDIA_BASE_URL',
    modelEnv: 'NVIDIA_MODEL',
    fallbackModel: 'nvidia/nemotron-3.5-lightning-30b-a3b',
    models: new Set([
      'nvidia/nemotron-3.5-lightning-30b-a3b',
      'nvidia/nemotron-3-super-120b-a12b',
      'nvidia/nemotron-nano-3-30b-a3b',
      'nvidia/llama-3.1-nemotron-70b-instruct',
      'nvidia/llama-3.1-nemotron-51b-instruct',
      'mistralai/mistral-nemotron',
    ]),
    reasoningModels: new Set(['nvidia/nemotron-3.5-lightning-30b-a3b']),
    // NIM does not reliably implement response_format.
    supportsJsonMode: false,
    applyReasoning(payload, body) {
      payload.chat_template_kwargs = { enable_thinking: body.enableThinking };
      if (body.enableThinking) payload.reasoning_budget = body.reasoningBudget;
    },
  },
};

/** Abuse guardrails. */
const MAX_MESSAGES = 120;
const MAX_TOTAL_CHARS = 120_000;
const MAX_TOKENS_CAP = 16_384;
const MAX_REASONING_BUDGET = 16_384;
const MAX_BODY_BYTES = 256 * 1024;

export function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  });
}

export function errorResponse(message: string, status = 400): Response {
  return jsonResponse({ error: message }, status);
}

export function hasKey(env: Env, provider: ProviderId): boolean {
  return Boolean(env[PROVIDERS[provider].keyEnv]);
}

/** Providers that have a key configured, in failover order. */
export function configuredProviders(env: Env): ProviderId[] {
  return PROVIDER_CHAIN.filter((id) => hasKey(env, id));
}

export function defaultProvider(env: Env): ProviderId {
  const named = PROVIDER_CHAIN.find((id) => id === env.DEFAULT_PROVIDER);
  if (named && hasKey(env, named)) return named;
  return configuredProviders(env)[0] ?? 'groq';
}

/** Returns a Response when the request must be rejected, otherwise null. */
export function checkAccess(request: Request, env: Env): Response | null {
  if (configuredProviders(env).length === 0) {
    return errorResponse(
      'No LLM provider is configured on the server. Set at least one of GROQ_API_KEY, CEREBRAS_API_KEY, OPENROUTER_API_KEY or NVIDIA_API_KEY.',
      503,
    );
  }
  if (env.APP_ACCESS_TOKEN && request.headers.get('x-app-token') !== env.APP_ACCESS_TOKEN) {
    return errorResponse('Unauthorized.', 401);
  }
  return null;
}

export interface ParsedBody {
  /** Provider the caller asked for, if any. Failover may pick another. */
  preferredProvider: ProviderId | null;
  /** Model the caller asked for; only used if the chosen provider has it. */
  requestedModel: string;
  messages: ChatMessage[];
  temperature: number;
  top_p: number;
  max_tokens: number;
  stream: boolean;
  enableThinking: boolean;
  reasoningBudget: number;
  jsonMode: boolean;
}

export async function parseBody(request: Request, env: Env): Promise<ParsedBody> {
  const raw = await request.text();
  if (raw.length > MAX_BODY_BYTES) throw new Error('Request body too large.');

  let body: any;
  try {
    body = JSON.parse(raw);
  } catch {
    throw new Error('Body must be valid JSON.');
  }

  const incoming = Array.isArray(body?.messages) ? body.messages : null;
  if (!incoming || incoming.length === 0) throw new Error('`messages` must be a non-empty array.');
  if (incoming.length > MAX_MESSAGES) throw new Error(`Too many messages (max ${MAX_MESSAGES}).`);

  let totalChars = 0;
  const messages: ChatMessage[] = incoming.map((m: any, i: number) => {
    const role = m?.role;
    if (role !== 'system' && role !== 'user' && role !== 'assistant') {
      throw new Error(`messages[${i}].role must be system, user or assistant.`);
    }
    const content = typeof m?.content === 'string' ? m.content : '';
    if (!content.trim()) throw new Error(`messages[${i}].content must be a non-empty string.`);
    totalChars += content.length;
    return { role, content };
  });
  if (totalChars > MAX_TOTAL_CHARS) throw new Error(`Conversation too large (max ${MAX_TOTAL_CHARS} characters).`);

  const preferred = PROVIDER_CHAIN.find((id) => id === body.provider) ?? null;

  return {
    preferredProvider: preferred,
    requestedModel: typeof body.model === 'string' ? body.model : '',
    messages,
    temperature: clamp(numberOr(body.temperature, 0.7), 0, 1.5),
    top_p: clamp(numberOr(body.top_p, 0.95), 0.01, 1),
    max_tokens: Math.round(clamp(numberOr(body.max_tokens, 512), 16, MAX_TOKENS_CAP)),
    stream: body.stream === true,
    enableThinking: typeof body.enable_thinking === 'boolean' ? body.enable_thinking : env.ENABLE_THINKING === 'true',
    reasoningBudget: Math.round(clamp(numberOr(body.reasoning_budget, 3072), 0, MAX_REASONING_BUDGET)),
    jsonMode: body.json_mode === true,
  };
}

function numberOr(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/** Picks a model that actually exists on the given provider. */
export function resolveModel(spec: ProviderSpec, env: Env, requestedModel: string): string {
  if (spec.models.has(requestedModel)) return requestedModel;
  const envModel = env[spec.modelEnv];
  if (typeof envModel === 'string' && spec.models.has(envModel)) return envModel;
  return spec.fallbackModel;
}

/** Ordered providers to attempt: the preferred one first, then the rest. */
export function attemptOrder(env: Env, preferred: ProviderId | null): ProviderId[] {
  const configured = configuredProviders(env);
  if (!preferred || !configured.includes(preferred)) return configured;
  return [preferred, ...configured.filter((id) => id !== preferred)];
}

async function callProvider(
  provider: ProviderId,
  body: ParsedBody,
  env: Env,
): Promise<{ response: Response; model: string }> {
  const spec = PROVIDERS[provider];
  const configuredBase = env[spec.baseUrlEnv];
  const baseUrl = (typeof configuredBase === 'string' && configuredBase ? configuredBase : spec.defaultBaseUrl).replace(
    /\/+$/,
    '',
  );
  const model = resolveModel(spec, env, body.requestedModel);

  const payload: Record<string, unknown> = {
    model,
    messages: body.messages,
    temperature: body.temperature,
    top_p: body.top_p,
    max_tokens: body.max_tokens,
    stream: body.stream,
  };

  // Reasoning controls are provider and model specific. NVIDIA returns HTTP 410
  // if they are sent to a model that does not accept them.
  if (spec.applyReasoning && spec.reasoningModels.has(model)) {
    spec.applyReasoning(payload, body);
  }

  if (body.jsonMode && spec.supportsJsonMode) {
    // Groq rejects response_format unless the word "json" appears in the prompt.
    if (!body.messages.some((m) => /json/i.test(m.content))) {
      payload.messages = [
        ...body.messages,
        { role: 'system', content: 'Respond with a single valid JSON object and nothing else.' },
      ];
    }
    payload.response_format = { type: 'json_object' };
  }

  const response = await fetch(`${baseUrl}/chat/completions`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${env[spec.keyEnv]}`,
      'content-type': 'application/json',
      accept: body.stream ? 'text/event-stream' : 'application/json',
      ...(spec.headers ?? {}),
    },
    body: JSON.stringify(payload),
  });

  return { response, model };
}

export interface Attempt {
  provider: ProviderId;
  model: string;
  status: number;
  detail: string;
}

export type FailoverResult =
  | { ok: true; response: Response; provider: ProviderId; model: string; attempts: Attempt[] }
  | { ok: false; attempts: Attempt[] };

/**
 * Tries each configured provider in turn until one returns a usable response.
 *
 * Failover happens before any response body is read, so a streaming request can
 * still switch providers on a rate limit or outage. Once bytes are flowing the
 * stream is committed, which is unavoidable with SSE.
 */
export async function callLlmWithFailover(body: ParsedBody, env: Env): Promise<FailoverResult> {
  const order = attemptOrder(env, body.preferredProvider);
  const attempts: Attempt[] = [];

  for (const provider of order) {
    let model = PROVIDERS[provider].fallbackModel;
    try {
      const result = await callProvider(provider, body, env);
      model = result.model;

      if (result.response.ok) {
        return { ok: true, response: result.response, provider, model, attempts };
      }

      const detail = await result.response.text().catch(() => '');
      attempts.push({
        provider,
        model,
        status: result.response.status,
        detail: detail.slice(0, 300) || result.response.statusText,
      });
    } catch (err: any) {
      attempts.push({ provider, model, status: 0, detail: err?.message || 'network error' });
    }
    // Any failure moves to the next provider: a 429, an expired key, a retired
    // model or a network fault should never end the interview.
  }

  return { ok: false, attempts };
}

/** Human-readable summary of a failed failover chain. */
export function describeAttempts(attempts: Attempt[]): string {
  if (attempts.length === 0) return 'no providers configured';
  return attempts
    .map((a) => `${PROVIDERS[a.provider].label}(${a.model}) -> ${a.status || 'network'}: ${a.detail}`)
    .join(' | ');
}

/**
 * Extracts the first balanced JSON object from a model response, tolerating
 * ```json fences and leading or trailing prose.
 */
export function extractJson(text: string): unknown | null {
  if (!text) return null;

  const withoutFences = text.replace(/```(?:json)?/gi, '').trim();
  const candidates = [withoutFences, text];

  for (const candidate of candidates) {
    try {
      return JSON.parse(candidate);
    } catch {
      /* fall through to brace scanning */
    }

    const start = candidate.indexOf('{');
    if (start === -1) continue;

    let depth = 0;
    let inString = false;
    let escaped = false;

    for (let i = start; i < candidate.length; i++) {
      const ch = candidate[i];

      if (inString) {
        if (escaped) escaped = false;
        else if (ch === '\\') escaped = true;
        else if (ch === '"') inString = false;
        continue;
      }

      if (ch === '"') inString = true;
      else if (ch === '{') depth++;
      else if (ch === '}') {
        depth--;
        if (depth === 0) {
          try {
            return JSON.parse(candidate.slice(start, i + 1));
          } catch {
            break;
          }
        }
      }
    }
  }

  return null;
}
