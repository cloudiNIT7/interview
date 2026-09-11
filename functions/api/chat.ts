/**
 * POST /api/chat
 *
 * Same-origin proxy to whichever LLM provider answers first. Supports
 * `stream: true`, in which case the upstream Server-Sent Events body is piped
 * straight through so the client can start speaking before generation finishes.
 */
import {
  callLlmWithFailover,
  checkAccess,
  describeAttempts,
  errorResponse,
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

  const result = await callLlmWithFailover(body, env);

  if (!result.ok) {
    return errorResponse(`All providers failed. ${describeAttempts(result.attempts)}`, 502);
  }

  const headers: Record<string, string> = {
    'cache-control': 'no-store',
    'x-llm-provider': result.provider,
    'x-llm-model': result.model,
  };
  // Surface which providers were skipped, for debugging in the browser console.
  if (result.attempts.length > 0) {
    headers['x-llm-failover'] = String(result.attempts.length);
  }

  if (body.stream) {
    return new Response(result.response.body, {
      status: 200,
      headers: {
        ...headers,
        'content-type': 'text/event-stream; charset=utf-8',
        'cache-control': 'no-cache, no-transform',
        connection: 'keep-alive',
        'x-accel-buffering': 'no',
      },
    });
  }

  return new Response(result.response.body, {
    status: 200,
    headers: { ...headers, 'content-type': 'application/json; charset=utf-8' },
  });
}

export async function onRequestGet(): Promise<Response> {
  return errorResponse('Use POST.', 405);
}
