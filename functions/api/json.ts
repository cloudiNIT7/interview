/**
 * POST /api/json
 *
 * Structured-output helper. Forces a non-streaming completion, walks the
 * provider failover chain, then strips reasoning blocks and code fences and
 * returns `{ data: <parsed object> }`.
 *
 * Groq, Cerebras and OpenRouter honour `response_format: json_object`; NVIDIA
 * NIM does not, so the JSON contract is also enforced by prompt and by tolerant
 * parsing here.
 */
import {
  callLlmWithFailover,
  checkAccess,
  describeAttempts,
  errorResponse,
  extractJson,
  jsonResponse,
  parseBody,
  type Env,
} from './_llm';

interface Context {
  request: Request;
  env: Env;
}

export async function onRequestPost(context: Context): Promise<Response> {
  const { request, env } = context;

  const denied = checkAccess(request, env);
  if (denied) return denied;

  let body;
  try {
    body = await parseBody(request, env);
  } catch (err: any) {
    return errorResponse(err?.message || 'Invalid request.', 400);
  }

  // Structured output is always non-streaming and always requests JSON mode
  // (silently skipped for providers that do not support it).
  body.stream = false;
  body.jsonMode = true;

  const result = await callLlmWithFailover(body, env);
  if (!result.ok) {
    return errorResponse(`All providers failed. ${describeAttempts(result.attempts)}`, 502);
  }

  const payload: any = await result.response.json().catch(() => null);
  const message = payload?.choices?.[0]?.message ?? {};
  const rawContent: string = message.content ?? '';
  const cleaned = rawContent.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();

  // Reasoning models return the scratchpad separately (`reasoning_content` on
  // NVIDIA, `reasoning` on Groq and Cerebras) and the answer in `content`. If
  // the answer came back empty because the budget ran out, scan the scratchpad.
  const scratchpad = String(message.reasoning_content ?? message.reasoning ?? '');
  const data = extractJson(cleaned) ?? extractJson(scratchpad);

  if (data === null) {
    return errorResponse('Model did not return parseable JSON.', 502);
  }

  return jsonResponse({ data, provider: result.provider, model: result.model });
}
