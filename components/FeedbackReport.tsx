import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import gsap from 'gsap';
import { Candidate, InterviewFeedback, TranscriptionEntry } from '../types';
import { INTERVIEWER_NAME } from '../constants';
import { chatJsonWithFallback, type ChatMessage, type EmailStatus } from '../services/llm';
import { sendReportEmail } from '../services/email';
import ThemeToggle from './ThemeToggle';

interface FeedbackReportProps {
  history: TranscriptionEntry[];
  onRestart: () => void;
  topic: string;
  experienceLevel: string;
  candidate: Candidate;
  emailStatus: EmailStatus;
}

type EmailState =
  | { kind: 'idle' }
  | { kind: 'sending' }
  | { kind: 'sent'; to: string }
  | { kind: 'failed'; message: string }
  | { kind: 'unavailable' };

/** Maps a 0-100 score to a qualitative band and its palette. */
function band(score: number) {
  if (score >= 80) return { label: 'Strong', stroke: '#059669', text: 'text-emerald-700 dark:text-emerald-400', badge: 'badge-good' };
  if (score >= 60) return { label: 'Competent', stroke: '#0284c7', text: 'text-sky-700 dark:text-sky-400', badge: 'badge-brand' };
  if (score >= 40) return { label: 'Developing', stroke: '#d97706', text: 'text-amber-700 dark:text-amber-400', badge: 'badge-warn' };
  return { label: 'Needs work', stroke: '#dc2626', text: 'text-red-700 dark:text-red-400', badge: 'badge-bad' };
}

/**
 * Radial score gauge. The arc sweep and the number both animate from zero, which
 * gives the report a sense of being computed rather than merely printed.
 */
const Gauge: React.FC<{ score: number; label: string; description: string; size?: number; delay?: number }> = ({
  score,
  label,
  description,
  size = 132,
  delay = 0,
}) => {
  const arcRef = useRef<SVGCircleElement>(null);
  const numRef = useRef<HTMLSpanElement>(null);
  const { label: bandLabel, stroke, text } = band(score);

  const R = 54;
  const C = 2 * Math.PI * R;

  useEffect(() => {
    const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
    const target = Math.max(0, Math.min(100, score));

    if (reduce) {
      if (arcRef.current) arcRef.current.style.strokeDashoffset = String(C * (1 - target / 100));
      if (numRef.current) numRef.current.textContent = String(Math.round(target));
      return;
    }

    const ctx = gsap.context(() => {
      gsap.fromTo(
        arcRef.current,
        { strokeDashoffset: C },
        { strokeDashoffset: C * (1 - target / 100), duration: 1.4, delay, ease: 'power3.out' },
      );
      const counter = { v: 0 };
      gsap.to(counter, {
        v: target,
        duration: 1.4,
        delay,
        ease: 'power3.out',
        onUpdate: () => {
          if (numRef.current) numRef.current.textContent = String(Math.round(counter.v));
        },
      });
    });
    return () => ctx.revert();
  }, [score, C, delay]);

  return (
    <div className="flex flex-col items-center text-center">
      <div className="relative" style={{ width: size, height: size }}>
        <svg viewBox="0 0 132 132" className="w-full h-full -rotate-90" aria-hidden="true">
          <circle cx="66" cy="66" r={R} fill="none" strokeWidth="9" className="stroke-ink/8" />
          <circle
            ref={arcRef}
            cx="66"
            cy="66"
            r={R}
            fill="none"
            strokeWidth="9"
            strokeLinecap="round"
            stroke={stroke}
            strokeDasharray={C}
            strokeDashoffset={C}
          />
        </svg>
        <div className="absolute inset-0 grid place-content-center">
          <div className="flex items-baseline justify-center gap-0.5">
            <span ref={numRef} className="text-3xl font-semibold text-ink tabular leading-none">0</span>
            <span className="text-xs text-subtle">/100</span>
          </div>
          <span className={`text-2xs font-semibold uppercase tracking-wider mt-1 ${text}`}>{bandLabel}</span>
        </div>
      </div>
      <h3 className="text-sm font-semibold text-ink mt-3">{label}</h3>
      <p className="text-xs text-muted mt-1 leading-relaxed max-w-[15rem]">{description}</p>
    </div>
  );
};

const FindingList: React.FC<{ title: string; items: string[]; dot: string; empty: string }> = ({
  title,
  items,
  dot,
  empty,
}) => (
  <div className="card card-lit p-6">
    <h2 className="text-sm font-semibold text-ink pb-3 mb-3 border-b border-line">{title}</h2>
    {items.length === 0 ? (
      <p className="text-sm text-subtle">{empty}</p>
    ) : (
      <ul className="space-y-3">
        {items.map((item, i) => (
          <li key={i} className="flex gap-2.5 text-sm text-ink/90 leading-relaxed">
            <span className={`mt-1.5 w-1.5 h-1.5 rounded-full shrink-0 ${dot}`} aria-hidden="true" />
            {item}
          </li>
        ))}
      </ul>
    )}
  </div>
);

const FeedbackReport: React.FC<FeedbackReportProps> = ({
  history,
  onRestart,
  topic,
  experienceLevel,
  candidate,
  emailStatus,
}) => {
  const [feedback, setFeedback] = useState<InterviewFeedback | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [emailState, setEmailState] = useState<EmailState>(
    emailStatus.enabled ? { kind: 'idle' } : { kind: 'unavailable' },
  );
  const [showTranscript, setShowTranscript] = useState(false);

  // Guards against the automatic send firing twice (strict mode, re-renders).
  const autoSentRef = useRef(false);

  const deliver = useCallback(
    async (report: InterviewFeedback) => {
      if (!emailStatus.enabled) return;
      setEmailState({ kind: 'sending' });
      try {
        const result = await sendReportEmail({
          candidateName: candidate.fullName,
          candidateEmail: candidate.email,
          topic,
          experienceLevel,
          feedback: report,
          transcript: history,
        });
        setEmailState({ kind: 'sent', to: result.to });
      } catch (err: any) {
        setEmailState({ kind: 'failed', message: err?.message || 'Could not send the email.' });
      }
    },
    [candidate.fullName, candidate.email, topic, experienceLevel, history, emailStatus.enabled],
  );

  useEffect(() => {
    let cancelled = false;

    const generateFeedback = async () => {
      try {
        const transcriptText = history
          .map((h) => `${h.role === 'user' ? 'Candidate' : 'Interviewer'}: ${h.text}`)
          .join('\n');

        // Groq, Cerebras and OpenRouter honour response_format json_object;
        // NVIDIA NIM does not, so the contract is also enforced by prompt and
        // parsed tolerantly server-side.
        const messages: ChatMessage[] = [
          {
            role: 'system',
            content: `You are a rigorous, objective technical assessor writing a report the candidate will read. Reply with ONLY a single JSON object, no prose and no code fences, matching exactly this shape:
{
  "overallScore": <integer 0-100>,
  "technicalProficiency": <integer 0-100>,
  "communication": <integer 0-100>,
  "strengths": [<3-5 short strings>],
  "weaknesses": [<3-5 short strings>],
  "missingImports": [<0-8 specific concepts, libraries or modules that were relevant but never mentioned>],
  "detailedEvaluation": "<2-4 paragraph assessment>"
}
All three scores are on a 0-100 scale, not 0-10. Write in a constructive, professional tone, addressing the candidate as "you".`,
          },
          {
            role: 'user',
            content: `Assess this ${topic} interview for a candidate at ${experienceLevel} level. Be rigorous and objective.

TASK:
1. Evaluate technical proficiency (depth of knowledge, correctness, awareness of trade-offs).
2. Evaluate communication (clarity, structure, precision).
3. Produce an overall score.
4. List relevant concepts or dependencies the candidate never referenced.

If the candidate said very little, score low and state that explicitly.

Transcript:
${transcriptText}`,
          },
        ];

        // High reasoning effort produces the report in ~3s on Groq. The server
        // also fails over across providers, and this client-side retry flips the
        // preference as a second line of defence. Reasoning tokens count against
        // max_tokens, so the ceiling sits well above the reasoning budget.
        const { data: result } = await chatJsonWithFallback<InterviewFeedback>(
          messages,
          { provider: 'groq', maxTokens: 8000, enableThinking: true, temperature: 0.3 },
          { provider: 'openrouter', maxTokens: 8000, enableThinking: true, temperature: 0.3 },
        );

        if (cancelled) return;

        if (result) {
          const normalised: InterviewFeedback = {
            overallScore: Number(result.overallScore) || 0,
            technicalProficiency: Number(result.technicalProficiency) || 0,
            communication: Number(result.communication) || 0,
            strengths: Array.isArray(result.strengths) ? result.strengths : [],
            weaknesses: Array.isArray(result.weaknesses) ? result.weaknesses : [],
            missingImports: Array.isArray(result.missingImports) ? result.missingImports : [],
            detailedEvaluation: result.detailedEvaluation || '',
          };
          setFeedback(normalised);

          if (!autoSentRef.current) {
            autoSentRef.current = true;
            void deliver(normalised);
          }
        } else {
          setError('The assessor model returned an unreadable report.');
        }
      } catch (err: any) {
        console.error(err);
        if (!cancelled) setError(err?.message || 'Report generation failed.');
      } finally {
        if (!cancelled) setLoading(false);
      }
    };

    if (history.length > 0) generateFeedback();
    else setLoading(false);

    return () => {
      cancelled = true;
    };
  }, [history, topic, experienceLevel, deliver]);

  const answersGiven = useMemo(() => history.filter((h) => h.role === 'user').length, [history]);
  const completed = useMemo(() => new Date().toLocaleString(undefined, { dateStyle: 'long', timeStyle: 'short' }), []);

  if (loading) {
    return (
      <div className="min-h-screen grid place-items-center bg-canvas px-6">
        <div className="text-center max-w-sm">
          <div className="relative w-14 h-14 mx-auto">
            <div className="absolute inset-0 rounded-full border-2 border-line" />
            <div className="absolute inset-0 rounded-full border-2 border-transparent border-t-brand-500 animate-spin" />
          </div>
          <h1 className="text-base font-semibold text-ink mt-5">Preparing your assessment</h1>
          <p className="text-sm text-muted mt-1.5 leading-relaxed">
            Reviewing {history.length} transcript turns across technical depth and communication.
          </p>
          <div className="mt-6 space-y-2">
            <div className="skeleton h-2.5 rounded-full" />
            <div className="skeleton h-2.5 rounded-full w-4/5 mx-auto" />
          </div>
        </div>
      </div>
    );
  }

  const overall = feedback?.overallScore ?? 0;
  const overallBand = band(overall);

  return (
    <div className="min-h-screen bg-canvas">
      <header className="sticky top-0 z-30 border-b border-line bg-surface/85 backdrop-blur-xl no-print">
        <div className="max-w-5xl mx-auto px-6 h-14 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <img src="/logo.png" alt="" width={24} height={24} className="w-6 h-6 rounded-md shrink-0" />
            <span className="text-sm font-semibold text-ink truncate">Assessment report</span>
          </div>
          <div className="flex items-center gap-1.5">
            <button onClick={() => window.print()} className="btn btn-ghost btn-sm">
              <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" aria-hidden="true">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.75} d="M17 17h2a2 2 0 002-2v-4a2 2 0 00-2-2H5a2 2 0 00-2 2v4a2 2 0 002 2h2m2 4h6a2 2 0 002-2v-4H7v4a2 2 0 002 2zM7 9V5a2 2 0 012-2h6a2 2 0 012 2v4" />
              </svg>
              <span className="hidden sm:inline">Save PDF</span>
            </button>
            <ThemeToggle />
            <button onClick={onRestart} className="btn btn-secondary btn-sm">New interview</button>
          </div>
        </div>
      </header>

      <main className="max-w-5xl mx-auto px-6 py-8 space-y-5">
        {/* Summary banner */}
        <section className="card card-raised card-lit overflow-hidden animate-fade-up">
          <div className="p-6 sm:p-7 flex flex-wrap items-start justify-between gap-6">
            <div className="min-w-0">
              <span className={`badge ${overallBand.badge} mb-3`}>{overallBand.label}</span>
              <h1 className="text-2xl font-bold tracking-tight text-ink">{candidate.fullName}</h1>
              <p className="text-sm text-muted mt-1.5">
                {topic} · {experienceLevel} level · interviewed by {INTERVIEWER_NAME}
              </p>
              <p className="text-xs text-subtle mt-1">
                {completed} · {answersGiven} answer{answersGiven === 1 ? '' : 's'} · {history.length} turns
              </p>
            </div>
            <div className="text-right shrink-0">
              <div className="flex items-baseline gap-1 justify-end">
                <span className="text-5xl font-bold text-ink tabular leading-none">{overall}</span>
                <span className="text-lg text-subtle">/100</span>
              </div>
              <span className="text-2xs uppercase tracking-wider text-subtle font-semibold">Overall score</span>
            </div>
          </div>
        </section>

        {/* Email delivery */}
        <section
          className={`rounded-xl border px-4 py-3 flex items-start gap-3 no-print ${
            emailState.kind === 'sent'
              ? 'border-emerald-300/60 dark:border-emerald-500/30 bg-emerald-50 dark:bg-emerald-500/10'
              : emailState.kind === 'failed'
                ? 'border-red-300/60 dark:border-red-500/30 bg-red-50 dark:bg-red-500/10'
                : 'border-line bg-surface'
          }`}
          aria-live="polite"
        >
          <svg
            className={`w-4 h-4 mt-0.5 shrink-0 ${
              emailState.kind === 'sent'
                ? 'text-emerald-700 dark:text-emerald-400'
                : emailState.kind === 'failed'
                  ? 'text-red-700 dark:text-red-400'
                  : 'text-subtle'
            }`}
            fill="none"
            viewBox="0 0 24 24"
            stroke="currentColor"
            aria-hidden="true"
          >
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.75} d="M3 8l7.89 5.26a2 2 0 002.22 0L21 8M5 19h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v10a2 2 0 002 2z" />
          </svg>

          <div className="flex-1 min-w-0 text-sm">
            {emailState.kind === 'sending' && <p className="text-muted">Sending a copy to {candidate.email}…</p>}
            {emailState.kind === 'sent' && (
              <p className="text-emerald-900 dark:text-emerald-300">
                Emailed to <span className="font-medium">{emailState.to}</span>
                {emailStatus.domain ? <> from {emailStatus.domain}</> : null}. Check spam if it does not arrive shortly.
              </p>
            )}
            {emailState.kind === 'failed' && (
              <>
                <p className="text-red-900 dark:text-red-300">The report could not be emailed.</p>
                <p className="text-xs text-red-700 dark:text-red-400 mt-1 font-mono break-words">{emailState.message}</p>
              </>
            )}
            {emailState.kind === 'unavailable' && (
              <p className="text-muted">Email delivery is not configured, so this report is shown here only.</p>
            )}
            {emailState.kind === 'idle' && <p className="text-muted">Ready to email a copy to {candidate.email}.</p>}
          </div>

          {feedback && (emailState.kind === 'failed' || emailState.kind === 'idle') && (
            <button onClick={() => void deliver(feedback)} className="btn btn-secondary btn-sm shrink-0">
              {emailState.kind === 'failed' ? 'Try again' : 'Send now'}
            </button>
          )}
        </section>

        {error && (
          <div className="rounded-xl border border-red-300/60 dark:border-red-500/30 bg-red-50 dark:bg-red-500/10 px-4 py-3">
            <p className="text-sm text-red-900 dark:text-red-300">{error}</p>
          </div>
        )}

        {/* Gauges */}
        <section className="card card-lit p-7">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-8">
            <Gauge score={overall} label="Overall" description="Combined readiness across depth and communication." delay={0} />
            <Gauge
              score={feedback?.technicalProficiency ?? 0}
              label="Technical proficiency"
              description="Knowledge depth, correctness and awareness of trade-offs."
              delay={0.12}
            />
            <Gauge
              score={feedback?.communication ?? 0}
              label="Communication"
              description="Clarity, structure and precision when explaining ideas."
              delay={0.24}
            />
          </div>
        </section>

        {/* Findings */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
          <FindingList
            title="Strengths"
            items={feedback?.strengths ?? []}
            dot="bg-emerald-500"
            empty="No specific strengths were recorded for this session."
          />
          <FindingList
            title="Areas to improve"
            items={feedback?.weaknesses ?? []}
            dot="bg-amber-500"
            empty="No specific gaps were recorded for this session."
          />
        </div>

        {/* Concepts not referenced */}
        {feedback?.missingImports && feedback.missingImports.length > 0 && (
          <section className="card card-lit p-6">
            <h2 className="text-sm font-semibold text-ink">Concepts not referenced</h2>
            <p className="text-sm text-muted mt-1 mb-4 leading-relaxed">
              Relevant to the questions asked but never mentioned in your answers. Worth reviewing before a real interview.
            </p>
            <div className="flex flex-wrap gap-2">
              {feedback.missingImports.map((item, i) => (
                <span key={i} className="font-mono text-xs px-2.5 py-1 rounded-md bg-canvas border border-line text-ink/80">
                  {item}
                </span>
              ))}
            </div>
          </section>
        )}

        {/* Narrative */}
        <section className="card card-lit p-6 sm:p-7">
          <h2 className="text-sm font-semibold text-ink pb-3 mb-4 border-b border-line">Assessor summary</h2>
          <div className="space-y-3.5 max-w-[68ch]">
            {(feedback?.detailedEvaluation || 'No summary was produced for this session.')
              .split(/\n{2,}/)
              .filter((p) => p.trim())
              .map((paragraph, i) => (
                <p key={i} className="text-[0.9375rem] text-ink/90 leading-[1.75]">
                  {paragraph.trim()}
                </p>
              ))}
          </div>
        </section>

        {/* Transcript */}
        {history.length > 0 && (
          <section className="card card-lit overflow-hidden print-break">
            <button
              onClick={() => setShowTranscript((v) => !v)}
              className="w-full flex items-center justify-between px-6 py-4 text-left hover:bg-ink/[0.02] transition-colors no-print"
              aria-expanded={showTranscript}
            >
              <span className="text-sm font-semibold text-ink">
                Interview transcript
                <span className="ml-2 font-normal text-subtle">{history.length} turns</span>
              </span>
              <svg
                className={`w-4 h-4 text-subtle transition-transform ${showTranscript ? 'rotate-180' : ''}`}
                fill="none"
                viewBox="0 0 24 24"
                stroke="currentColor"
                aria-hidden="true"
              >
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
              </svg>
            </button>
            <div className={showTranscript ? 'block' : 'hidden print:block'}>
              <div className="border-t border-line px-6 py-5 max-h-[28rem] overflow-y-auto scrollable space-y-4 print:max-h-none print:overflow-visible">
                <h2 className="hidden print:block text-sm font-semibold text-ink mb-3">Interview transcript</h2>
                {history.map((entry, i) => (
                  <div key={i} className="flex gap-3">
                    <span
                      className={`text-2xs font-semibold uppercase tracking-wider w-16 shrink-0 pt-0.5 ${
                        entry.role === 'user' ? 'text-brand-600 dark:text-brand-400' : 'text-subtle'
                      }`}
                    >
                      {entry.role === 'user' ? 'You' : INTERVIEWER_NAME}
                    </span>
                    <p className="text-sm text-ink/90 leading-relaxed">{entry.text}</p>
                  </div>
                ))}
              </div>
            </div>
          </section>
        )}

        <div className="flex justify-center pt-2 pb-10 no-print">
          <button onClick={onRestart} className="btn btn-primary btn-lg">Start a new interview</button>
        </div>
      </main>
    </div>
  );
};

export default FeedbackReport;
