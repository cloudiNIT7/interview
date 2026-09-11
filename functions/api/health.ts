/**
 * GET /api/health
 *
 * Reports which providers and which email sender are configured, without ever
 * exposing a key.
 */
import {
  PROVIDERS,
  PROVIDER_CHAIN,
  configuredProviders,
  defaultProvider,
  hasKey,
  jsonResponse,
  resolveModel,
  type Env as LlmEnv,
} from './_llm';
import { detectProvider, mailConfigured, senderDomain, type MailEnv } from './_mail';

interface Context {
  env: LlmEnv & MailEnv;
}

export async function onRequestGet(context: Context): Promise<Response> {
  const { env } = context;

  const providers = PROVIDER_CHAIN.map((id) => {
    const spec = PROVIDERS[id];
    const model = resolveModel(spec, env, '');
    return {
      id,
      label: spec.label,
      configured: hasKey(env, id),
      model,
      supportsThinking: spec.reasoningModels.has(model),
    };
  });

  const configured = configuredProviders(env);

  return jsonResponse({
    ok: true,
    providers,
    // Failover order actually in effect.
    failoverChain: configured,
    defaultProvider: defaultProvider(env),
    keyConfigured: configured.length > 0,
    requiresAppToken: Boolean(env.APP_ACCESS_TOKEN),
    thinkingDefault: env.ENABLE_THINKING === 'true',
    email: {
      enabled: mailConfigured(env),
      provider: detectProvider(env),
      domain: senderDomain(env),
    },
  });
}
