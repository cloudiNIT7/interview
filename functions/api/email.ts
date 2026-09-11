/**
 * POST /api/email
 *
 * Emails a completed assessment report to the candidate from your own domain.
 *
 * The caller supplies only structured report fields and one recipient address.
 * Sender, subject, BCC and all HTML are decided here, so this route cannot be
 * used to send arbitrary content.
 */
import {
  branding,
  isValidEmail,
  mailConfigured,
  renderReportHtml,
  renderReportText,
  sendMail,
  type MailEnv,
  type ReportPayload,
} from './_mail';
import { errorResponse, jsonResponse, type Env as LlmEnv } from './_llm';

type Env = LlmEnv & MailEnv;

interface Context {
  request: Request;
  env: Env;
}

const MAX_BODY_BYTES = 512 * 1024;
const MAX_LIST_ITEMS = 12;
const MAX_ITEM_CHARS = 400;
const MAX_SUMMARY_CHARS = 8000;
const MAX_TRANSCRIPT_ENTRIES = 80;
const MAX_TRANSCRIPT_CHARS = 4000;

function clampScore(value: unknown): number {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(100, Math.round(n)));
}

function cleanList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
    .slice(0, MAX_LIST_ITEMS)
    .map((v) => v.trim().slice(0, MAX_ITEM_CHARS));
}

function cleanText(value: unknown, limit: number): string {
  return typeof value === 'string' ? value.trim().slice(0, limit) : '';
}

export async function onRequestPost(context: Context): Promise<Response> {
  const { request, env } = context;

  if (env.APP_ACCESS_TOKEN && request.headers.get('x-app-token') !== env.APP_ACCESS_TOKEN) {
    return errorResponse('Unauthorized.', 401);
  }

  if (!mailConfigured(env)) {
    return errorResponse(
      'Email delivery is not configured. Set MAIL_FROM plus one of RESEND_API_KEY, SENDGRID_API_KEY or MAILGUN_API_KEY (+ MAILGUN_DOMAIN).',
      503,
    );
  }

  const raw = await request.text();
  if (raw.length > MAX_BODY_BYTES) return errorResponse('Report payload too large.', 413);

  let body: any;
  try {
    body = JSON.parse(raw);
  } catch {
    return errorResponse('Body must be valid JSON.', 400);
  }

  const to = typeof body?.candidateEmail === 'string' ? body.candidateEmail.trim().toLowerCase() : '';
  if (!isValidEmail(to)) return errorResponse('A valid candidateEmail is required.', 400);

  const candidateName = cleanText(body.candidateName, 120) || 'Candidate';
  const topic = cleanText(body.topic, 120) || 'Technical interview';

  const report: ReportPayload = {
    candidateName,
    candidateEmail: to,
    topic,
    experienceLevel: cleanText(body.experienceLevel, 40) || 'Unspecified',
    completedAt: new Date().toUTCString(),
    overallScore: clampScore(body.overallScore),
    technicalProficiency: clampScore(body.technicalProficiency),
    communication: clampScore(body.communication),
    strengths: cleanList(body.strengths),
    weaknesses: cleanList(body.weaknesses),
    missingImports: cleanList(body.missingImports),
    detailedEvaluation: cleanText(body.detailedEvaluation, MAX_SUMMARY_CHARS),
    transcript: Array.isArray(body.transcript)
      ? body.transcript
          .slice(0, MAX_TRANSCRIPT_ENTRIES)
          .filter((e: any) => typeof e?.text === 'string' && e.text.trim())
          .map((e: any) => ({
            role: e.role === 'user' ? 'user' : 'interviewer',
            text: String(e.text).trim().slice(0, MAX_TRANSCRIPT_CHARS),
          }))
      : [],
  };

  const result = await sendMail(env, {
    to,
    // Subject is fixed server-side; only the sanitised name and topic vary.
    subject: `Your ${topic} assessment report — ${report.overallScore}/100`,
    html: renderReportHtml(report, branding(env, request.url)),
    text: renderReportText(report),
  });

  if (!result.ok) {
    return errorResponse(
      `Email provider (${result.provider}) rejected the message: ${result.detail || result.status}`,
      result.status === 503 ? 503 : 502,
    );
  }

  return jsonResponse({ sent: true, to, provider: result.provider });
}

export async function onRequestGet(): Promise<Response> {
  return errorResponse('Use POST.', 405);
}
