# Technical Interview Platform

**Live:** https://ai-interview-esc.pages.dev

A 21-minute spoken technical screening interview, followed by a written assessment
report that is shown on screen and optionally emailed to the candidate.

- **Interview turns**: Groq `openai/gpt-oss-120b` — ~0.5s per turn
- **Failover**: automatic chain across Groq, Cerebras, OpenRouter and NVIDIA NIM
- **Interviewer**: animated cartoon avatar ("Sofia") with speech-driven lip sync
- **Voice in**: browser `SpeechRecognition` (Chrome, Edge, Safari)
- **Voice out**: browser `SpeechSynthesis`
- **Email**: Resend, SendGrid or Mailgun, sent from your own domain
- **Hosting**: Cloudflare Pages + Pages Functions
- **UI**: token-driven design system with light and dark themes, and a print
  stylesheet so the report saves cleanly to PDF
- **Branding**: `public/logo.png` is served by the deployment and reused in the
  app header, the favicon and the report email, so there is no external image
  dependency

All provider keys stay server-side in the Cloudflare edge runtime. The browser only
calls same-origin `/api/*` routes, so no credential ships in the bundle.

## Provider failover

Requests try providers in order and fall through on **any** failure — a rate limit,
an expired key, a retired model or a network fault:

```
groq -> cerebras -> openrouter -> nvidia
```

Failover happens before any response body is read, so a streaming turn can still
switch providers. Once SSE bytes are flowing the provider is committed; if it dies
mid-sentence that turn is lost, though the room recovers and reopens the mic.

`GET /api/health` reports the live chain. Responses carry `x-llm-provider`,
`x-llm-model` and, when a fallback was used, `x-llm-failover`.

Measured 2026-09-11:

| Provider | Latency | Notes |
| --- | --- | --- |
| Groq | ~0.5s | Primary. Free tier has rate limits |
| Cerebras | ~0.3s | **Requires billing**; returns HTTP 402 without credit. Also 403s any request with no `User-Agent` |
| OpenRouter | 0.6–1.8s | Free-tier models; individual models can return 429 |
| NVIDIA NIM | 1.9s–150s | Very variable. Last resort |

## Architecture

```
browser (React SPA)
  ├── POST /api/chat    → SSE stream of interviewer turns
  ├── POST /api/json    → per-answer scoring + final report
  ├── POST /api/email   → emails the report from your domain
  └── GET  /api/health  → which providers and email sender are configured
              │
        Pages Functions (functions/api/*)
              │
              ├── Authorization: Bearer $GROQ_API_KEY   → api.groq.com
              ├── Authorization: Bearer $NVIDIA_API_KEY → integrate.api.nvidia.com
              └── Authorization: Bearer $RESEND_API_KEY → api.resend.com
```

## Candidate flow

1. **Your details** — full name and email, validated client-side. The email is where
   the report is delivered.
2. **Interview track** — AWS DevOps, .NET, or Java Core.
3. **Experience level** — Fresher through Professional. Question depth is calibrated to it.
4. **Focus areas** — optional; leave blank to cover the whole track.
5. **Interview** — spoken and turn-based. A turn is submitted after a short pause in
   speech, or immediately via the **Done speaking** button.
6. **Report** — scores, strengths, gaps, concepts not referenced, assessor summary,
   and the full transcript. Emailed automatically if mail is configured.

## Local development

```bash
npm install
cp .dev.vars.example .dev.vars     # add your keys
npm run dev                        # http://localhost:3000
```

`npm run dev` runs the Pages Functions inside Vite, so `/api/*` behaves the same as
in production. To exercise the real Cloudflare runtime instead:

```bash
npm run cf:dev                     # vite build + wrangler pages dev
```

## Deploy

```bash
npx wrangler login
npm run build
npx wrangler pages secret put GROQ_API_KEY       --project-name ai-interview
npx wrangler pages secret put CEREBRAS_API_KEY   --project-name ai-interview
npx wrangler pages secret put OPENROUTER_API_KEY --project-name ai-interview
npx wrangler pages secret put NVIDIA_API_KEY     --project-name ai-interview
npx wrangler pages deploy --project-name ai-interview --branch main
```

Repeat the secret commands with `--env preview` to cover preview deployments.

## Development harnesses

`__preview/` contains dev-only pages used to verify behaviour that is hard to test
otherwise. They are excluded from the production bundle (only `index.html` is a
build input) but are covered by `tsc`.

```bash
npx vite build --config vite.preview.config.ts   # builds them to /tmp/avatar-build
```

- `avatar.html` — the avatar in every conversational state, with synthetic
  speech-boundary events, for visual inspection of lip sync
- `camera.html` — the real `InterviewRoom` with the network and speech APIs
  stubbed, used to verify camera attachment and mid-stream failure recovery
- `mic.html` — the recognizer lifecycle against a fake engine that reproduces
  Chrome's auto-end, dropout and `InvalidStateError` behaviour
- `screens.html?screen=hero|report&theme=light|dark` — the setup and report
  screens with stubbed data, for reviewing both themes

Every harness page is generated from the real `index.html` head, so they share
the production design tokens rather than drifting from them.

## Environment variables

### Inference

| Name | Kind | Required | Purpose |
| --- | --- | --- | --- |
| `GROQ_API_KEY` | secret | at least one | Groq credential (`gsk_…`) |
| `CEREBRAS_API_KEY` | secret | at least one | Cerebras credential (`csk-…`), needs billing |
| `OPENROUTER_API_KEY` | secret | at least one | OpenRouter credential (`sk-or-v1-…`) |
| `NVIDIA_API_KEY` | secret | at least one | NVIDIA NIM credential (`nvapi-…`) |
| `DEFAULT_PROVIDER` | var | no | First provider to try. Default `groq` |
| `GROQ_MODEL` / `CEREBRAS_MODEL` / `OPENROUTER_MODEL` / `NVIDIA_MODEL` | var | no | Per-provider model, validated against the allowlist in `functions/api/_llm.ts` |
| `ENABLE_THINKING` | var | no | `"true"` enables deep reasoning globally. Leave off — see below |
| `APP_ACCESS_TOKEN` | secret | no | When set, `/api/*` requires header `x-app-token` |

### Email delivery

Optional. Without it, the report is shown on screen only and the UI says so.
Set `MAIL_FROM` **plus exactly one** provider key.

| Name | Kind | Purpose |
| --- | --- | --- |
| `MAIL_FROM` | var | Sender on your domain: `Interview Reports <reports@yourdomain.com>` |
| `MAIL_REPLY_TO` | var | Optional reply-to address |
| `MAIL_BCC` | var | Optional fixed archive copy, e.g. the hiring inbox |
| `RESEND_API_KEY` | secret | Resend (`re_…`) |
| `SENDGRID_API_KEY` | secret | SendGrid (`SG.…`) |
| `MAILGUN_API_KEY` + `MAILGUN_DOMAIN` | secret + var | Mailgun; add `MAILGUN_HOST` for the EU region |
| `SMTP_HOST` / `SMTP_PORT` / `SMTP_USER` / `SMTP_PASS` | secret | SMTP submission, tried before the HTTP providers. Port 587 only |
| `MAIL_LOGO_URL` | var | Overrides the email header logo. Defaults to this deployment's own `/logo.png` |
| `MAIL_BRAND` | var | Brand name beside the logo |

**The sending domain must be verified with your provider** (SPF and DKIM DNS
records) or mail will be rejected or land in spam. If your domain's DNS is on
Cloudflare, add the records the provider gives you as normal DNS entries.

**SMTP works, on port 587 only.** Cloudflare Workers can open raw TCP sockets via
`cloudflare:sockets`, so `functions/api/_smtp.ts` implements SMTP submission with
STARTTLS. Verified from production against Gmail:

```
smtp.gmail.com:587 -> 220 ESMTP ... gsmtp        (works)
smtp.gmail.com:25  -> Connections to port 25 are prohibited
```

For Gmail, use an **App Password** rather than the account password, and set
`MAIL_FROM` to the same address as `SMTP_USER` — Gmail rewrites a sender it has
not authenticated. Gmail's free sending limit is roughly 500 messages a day.

If SMTP is not configured, the HTTP API providers below are used instead.

## Model behaviour worth knowing

Measured against the live APIs on 2026-09-11:

- **Groq is the right default for live turns.** 0.5s per turn versus 1.9s best case
  and 150s worst case on NVIDIA for the same request.
- **Keep deep reasoning off during the interview.** On NVIDIA Nemotron it adds
  20–30s of silence before the first spoken word. The report opts in per-request,
  where a spinner covers the wait (~3s on Groq at `reasoning_effort: high`).
- **Reasoning tokens count against `max_tokens`.** The report asks for 8000 max
  tokens so the JSON answer is not truncated by the scratchpad.
- **Reasoning is never spoken.** Groq streams it on `delta.reasoning` and NVIDIA on
  `delta.reasoning_content`; both are routed to a separate channel.
- **Reasoning params are model-specific.** NVIDIA returns HTTP 410 if
  `reasoning_budget` is sent to a model that does not support it, so it is gated by
  the `reasoningModels` set per provider.
- **Providers retire models often**, also returning 410. The allowlists in
  `functions/api/_llm.ts` were validated against each provider's `/models`
  endpoint; re-check them if calls start failing.
- **NVIDIA Nemotron degenerates at `temperature: 1`** with thinking disabled — about
  1 turn in 3 became word salad. Interview turns run at 0.7.

## Security notes

- `/api/*` is **public and unauthenticated by default**. Anyone who finds the URL can
  spend your inference quota and, if mail is configured, send report emails to
  arbitrary addresses. Mitigations in place: model allowlists, a 16k token cap,
  120-message and 120 KB request caps, and payload caps on the email route.
- For real protection put the project behind **Cloudflare Access**, or add a WAF
  rate-limiting rule on `/api/*`. `APP_ACCESS_TOKEN` only deters casual abuse, since
  a browser-only SPA cannot keep a shared token secret.
- The email route never accepts caller-supplied HTML. Sender, subject and BCC are
  fixed server-side and every interpolated field is HTML-escaped, so the report
  cannot be used as an open relay for arbitrary content.
- The candidate's camera feed stays local; no frames are sent to any model.

## Browser support

The interview is **voice-only** — there is no typed input path. Speech recognition
is therefore a hard requirement, enforced both on the setup screen and at preflight.

| Browser | Supported |
| --- | --- |
| Chrome / Edge | yes |
| Safari | yes |
| Firefox | no — `SpeechRecognition` is not implemented |

A turn is submitted automatically after a short pause in speech, or immediately via
the **Done speaking** button.

## Possible next step

Your Groq key also exposes `whisper-large-v3`. Routing microphone audio through
Whisper instead of the browser `SpeechRecognition` API would add Firefox support
(currently blocked outright, since there is no typed fallback) and noticeably
improve accuracy on technical vocabulary. It needs a `MediaRecorder` capture loop
and a new `/api/transcribe` route.
