import fs from 'node:fs';
import path from 'node:path';
import { defineConfig, loadEnv, type Plugin, type ViteDevServer } from 'vite';
import react from '@vitejs/plugin-react';

/**
 * Reads Cloudflare's `.dev.vars` so `npm run dev` and `wrangler pages dev`
 * share one local secrets file.
 */
function readDevVars(dir: string): Record<string, string> {
  const file = path.join(dir, '.dev.vars');
  if (!fs.existsSync(file)) return {};

  const vars: Record<string, string> = {};
  for (const rawLine of fs.readFileSync(file, 'utf8').split('\n')) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq === -1) continue;
    const key = line.slice(0, eq).trim();
    const value = line.slice(eq + 1).trim().replace(/^["']|["']$/g, '');
    if (key) vars[key] = value;
  }
  return vars;
}

/**
 * Runs the Cloudflare Pages Functions in the Vite dev server so `npm run dev`
 * serves `/api/*` exactly like production, without a second process.
 */
function pagesFunctionsDev(env: Record<string, string>): Plugin {
  const routes: Record<string, string> = {
    '/api/chat': '/functions/api/chat.ts',
    '/api/json': '/functions/api/json.ts',
    '/api/email': '/functions/api/email.ts',
    '/api/health': '/functions/api/health.ts',
  };

  return {
    name: 'pages-functions-dev',
    configureServer(server: ViteDevServer) {
      server.middlewares.use(async (req, res, next) => {
        const url = req.url || '';
        const pathname = url.split('?')[0];
        const modulePath = routes[pathname];
        if (!modulePath) return next();

        const fail = (status: number, message: string) => {
          res.statusCode = status;
          res.setHeader('content-type', 'application/json; charset=utf-8');
          res.end(JSON.stringify({ error: message }));
        };

        try {
          const mod = await server.ssrLoadModule(modulePath);
          const method = (req.method || 'GET').toUpperCase();
          const handler =
            method === 'POST' ? mod.onRequestPost : method === 'GET' ? mod.onRequestGet : undefined;

          if (typeof handler !== 'function') {
            return fail(405, `${method} not supported on ${pathname}.`);
          }

          const chunks: Buffer[] = [];
          for await (const chunk of req) chunks.push(chunk as Buffer);
          const rawBody = chunks.length > 0 ? Buffer.concat(chunks) : undefined;

          const headers = new Headers();
          for (const [key, value] of Object.entries(req.headers)) {
            if (typeof value === 'string') headers.set(key, value);
            else if (Array.isArray(value)) headers.set(key, value.join(', '));
          }

          const request = new Request(`http://localhost${url}`, {
            method,
            headers,
            body: rawBody ? new Uint8Array(rawBody) : undefined,
          });

          const response: Response = await handler({ request, env });

          res.statusCode = response.status;
          response.headers.forEach((value, key) => {
            if (key === 'content-encoding' || key === 'content-length') return;
            res.setHeader(key, value);
          });

          if (response.body) {
            const reader = response.body.getReader();
            for (;;) {
              const { value, done } = await reader.read();
              if (done) break;
              res.write(Buffer.from(value));
              // Flush SSE chunks immediately.
              (res as any).flush?.();
            }
          }
          res.end();
        } catch (err: any) {
          fail(500, `Dev API error: ${err?.message || 'unknown'}`);
        }
      });
    },
  };
}

export default defineConfig(({ mode }) => {
  const dotEnv = loadEnv(mode, '.', '');
  // `.dev.vars` wins so it matches what Wrangler would inject.
  const serverEnv = { ...dotEnv, ...readDevVars(process.cwd()) };

  return {
    server: {
      port: 3000,
      host: '0.0.0.0',
    },
    plugins: [react(), pagesFunctionsDev(serverEnv)],
    // No API keys are injected into the client bundle: all inference goes
    // through the same-origin /api/* routes.
    resolve: {
      alias: {
        '@': path.resolve(__dirname, '.'),
      },
    },
    build: {
      outDir: 'dist',
      sourcemap: false,
    },
  };
});
