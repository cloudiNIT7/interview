import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Candidate, InterviewFeedback, TranscriptionEntry } from '../types';
import { chatJsonWithFallback, type ChatMessage, type EmailStatus } from '../services/llm';
import { sendReportEmail } from '../services/email';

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

/** Maps a 0-100 score to a qualitative band and its accent colour. */
function band(score: number): { label: string; text: string; bar: string } {
  if (score >= 80) return { label: 'Strong', text: 'text-emerald-700', bar: 'bg-emerald-600' };
  if (score >= 60) return { label: 'Competent', text: 'text-sky-700', bar: 'bg-sky-600' };
  if (score >= 40) return { label: 'Developing', text: 'text-amber-700', bar: 'bg-amber-600' };
  return { label: 'Needs work', text: 'text-red-700', bar: 'bg-red-600' };
}

const ScoreCard: React.FC<{ label: string; score: number; description: string }> = ({ label, score, description }) => {
  const { label: bandLabel, text, bar } = band(score);
  return (
    <div className="card p-5">
      <div className="flex items-baseline justify-between">
        <span className="text-sm font-medium text-slate-700">{label}</span>
        <span className={`text-xs font-medium ${text}`}>{bandLabel}</span>
      </div>
      <div className="flex items-baseline gap-1 mt-2">
        <span className="text-3xl font-semibold text-slate-900 tabular">{score}</span>
        <span className="text-sm text-slate-400">/100</span>
      </div>
      <div
        className="h-1.5 w-full bg-slate-100 rounded-full mt-3 overflow-hidden"
        role="progressbar"
        aria-valuenow={score}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-label={`${label} score`}
      >
        <div className={`h-full ${bar} rounded-full transition-all duration-700`} style={{ width: `${score}%` }} />
      </div>
      <p className="text-xs text-slate-500 mt-3 leading-relaxed">{description}</p>
    </div>
  );
};

const FindingList: React.FC<{ title: string; items: string[]; dot: string; empty: string }> = ({
  title,
  items,
  dot,
  empty,
}) => (
  <div className="card p-6">
    <h2 className="text-sm font-semibold text-slate-900 pb-3 mb-3 border-b border-slate-200">{title}</h2>
    {items.length === 0 ? (
      <p className="text-sm text-slate-500">{empty}</p>
    ) : (
      <ul className="space-y-2.5">
        {items.map((item, i) => (
          <li key={i} className="flex gap-2.5 text-sm text-slate-700 leading-relaxed">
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

  // Guards against the automatic send firing twice (React strict mode, re-renders).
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

        // Groq honours response_format json_object; NVIDIA NIM does not, so the
        // JSON contract is also enforced by prompt and parsed tolerantly server-side.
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

        // Groq gpt-oss-120b at high reasoning effort produces the report in ~3s.
        // If Groq is rate-limited or down, retry on NVIDIA Nemotron so the
        // candidate still gets a report. Reasoning tokens are billed against
        // max_tokens, so the ceiling sits well above the reasoning budget.
        const { data: result } = await chatJsonWithFallback<InterviewFeedback>(
          messages,
          { provider: 'groq', maxTokens: 8000, enableThinking: true, temperature: 0.3 },
          { provider: 'nvidia', maxTokens: 8000, enableThinking: true, reasoningBudget: 3072, temperature: 0.3 },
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

  if (loading) {
    return (
      <div className="min-h-screen w-full flex flex-col items-center justify-center gap-4 bg-slate-50">
        <div className="w-8 h-8 border-2 border-slate-200 border-t-indigo-600 rounded-full animate-spin" />
        <div className="text-center">
          <p className="text-sm font-medium text-slate-900">Preparing your assessment report</p>
          <p className="text-sm text-slate-500 mt-1">Reviewing the transcript. This usually takes a few seconds.</p>
        </div>
      </div>
    );
  }

  const completed = new Date().toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });

  return (
    <div className="min-h-screen w-full bg-slate-50">
      <header className="bg-white border-b border-slate-200 sticky top-0 z-10">
        <div className="max-w-4xl mx-auto px-6 h-14 flex items-center justify-between gap-4">
          <span className="font-semibold text-slate-900 text-sm">Assessment report</span>
          <button onClick={onRestart} className="btn btn-secondary text-xs">
            New interview
          </button>
        </div>
      </header>

      <main className="max-w-4xl mx-auto px-6 py-8 space-y-5">
        {/* Summary header */}
        <section className="card p-6">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div>
              <h1 className="text-xl font-semibold text-slate-900">{candidate.fullName}</h1>
              <p className="text-sm text-slate-600 mt-1">
                {topic} &middot; {experienceLevel} level
              </p>
              <p className="text-xs text-slate-500 mt-1">Completed {completed}</p>
            </div>
            <div className="text-right">
              <div className="text-3xl font-semibold text-slate-900 tabular">
                {feedback?.overallScore ?? 0}
                <span className="text-base text-slate-400 font-normal">/100</span>
              </div>
              <span className="text-xs text-slate-500">Overall score</span>
            </div>
          </div>
        </section>

        {/* Email delivery status */}
        <section
          className={`rounded-lg border px-4 py-3 flex items-start gap-3 ${
            emailState.kind === 'sent'
              ? 'bg-emerald-50 border-emerald-200'
              : emailState.kind === 'failed'
                ? 'bg-red-50 border-red-200'
                : 'bg-white border-slate-200'
          }`}
          aria-live="polite"
        >
          <svg
            className={`w-4 h-4 mt-0.5 shrink-0 ${
              emailState.kind === 'sent'
                ? 'text-emerald-700'
                : emailState.kind === 'failed'
                  ? 'text-red-700'
                  : 'text-slate-400'
            }`}
            fill="none"
            viewBox="0 0 24 24"
            stroke="currentColor"
            aria-hidden="true"
          >
            <path
              strokeLinecap="round"
              strokeLinejoin="round"
              strokeWidth={1.75}
              d="M3 8l7.89 5.26a2 2 0 002.22 0L21 8M5 19h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v10a2 2 0 002 2z"
            />
          </svg>

          <div className="flex-1 min-w-0">
            {emailState.kind === 'sending' && <p className="text-sm text-slate-700">Sending a copy to {candidate.email}…</p>}

            {emailState.kind === 'sent' && (
              <p className="text-sm text-emerald-900">
                A copy of this report has been emailed to <span className="font-medium">{emailState.to}</span>
                {emailStatus.domain ? <> from {emailStatus.domain}</> : null}. Check your spam folder if it does not
                arrive within a few minutes.
              </p>
            )}

            {emailState.kind === 'failed' && (
              <>
                <p className="text-sm text-red-900">The report could not be emailed.</p>
                <p className="text-xs text-red-700 mt-1 font-mono break-words">{emailState.message}</p>
              </>
            )}

            {emailState.kind === 'unavailable' && (
              <p className="text-sm text-slate-600">
                Email delivery is not configured on this deployment, so the report is shown here only.
              </p>
            )}

            {emailState.kind === 'idle' && (
              <p className="text-sm text-slate-600">Ready to email a copy to {candidate.email}.</p>
            )}
          </div>

          {feedback && (emailState.kind === 'failed' || emailState.kind === 'idle') && (
            <button onClick={() => void deliver(feedback)} className="btn btn-secondary text-xs shrink-0">
              {emailState.kind === 'failed' ? 'Try again' : 'Send now'}
            </button>
          )}
        </section>

        {error && (
          <div className="rounded-lg border border-red-200 bg-red-50 px-4 py-3">
            <p className="text-sm text-red-900">{error}</p>
          </div>
        )}

        {/* Scores */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          <ScoreCard
            label="Overall"
            score={feedback?.overallScore ?? 0}
            description="Combined readiness across technical depth and communication."
          />
          <ScoreCard
            label="Technical proficiency"
            score={feedback?.technicalProficiency ?? 0}
            description="Depth of knowledge, correctness, and awareness of trade-offs."
          />
          <ScoreCard
            label="Communication"
            score={feedback?.communication ?? 0}
            description="Clarity, structure, and precision when explaining ideas."
          />
        </div>

        {/* Findings */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <FindingList
            title="Strengths"
            items={feedback?.strengths ?? []}
            dot="bg-emerald-600"
            empty="No specific strengths were recorded for this session."
          />
          <FindingList
            title="Areas to improve"
            items={feedback?.weaknesses ?? []}
            dot="bg-amber-600"
            empty="No specific gaps were recorded for this session."
          />
        </div>

        {/* Concepts not referenced */}
        {feedback?.missingImports && feedback.missingImports.length > 0 && (
          <section className="card p-6">
            <h2 className="text-sm font-semibold text-slate-900">Concepts not referenced</h2>
            <p className="text-sm text-slate-600 mt-1 mb-4">
              Relevant to the questions asked, but never mentioned in your answers. Worth reviewing before a real
              interview.
            </p>
            <div className="flex flex-wrap gap-2">
              {feedback.missingImports.map((item, i) => (
                <span
                  key={i}
                  className="font-mono text-xs px-2.5 py-1 rounded-md bg-slate-50 border border-slate-200 text-slate-700"
                >
                  {item}
                </span>
              ))}
            </div>
          </section>
        )}

        {/* Narrative */}
        <section className="card p-6">
          <h2 className="text-sm font-semibold text-slate-900 pb-3 mb-3 border-b border-slate-200">
            Assessor summary
          </h2>
          <div className="space-y-3">
            {(feedback?.detailedEvaluation || 'No summary was produced for this session.')
              .split(/\n{2,}/)
              .filter((p) => p.trim())
              .map((paragraph, i) => (
                <p key={i} className="text-sm text-slate-700 leading-relaxed">
                  {paragraph.trim()}
                </p>
              ))}
          </div>
        </section>

        {/* Transcript */}
        {history.length > 0 && (
          <section className="card overflow-hidden">
            <button
              onClick={() => setShowTranscript((v) => !v)}
              className="w-full flex items-center justify-between px-6 py-4 text-left hover:bg-slate-50 transition-colors"
              aria-expanded={showTranscript}
            >
              <span className="text-sm font-semibold text-slate-900">
                Interview transcript
                <span className="ml-2 font-normal text-slate-500">{history.length} turns</span>
              </span>
              <svg
                className={`w-4 h-4 text-slate-400 transition-transform ${showTranscript ? 'rotate-180' : ''}`}
                fill="none"
                viewBox="0 0 24 24"
                stroke="currentColor"
                aria-hidden="true"
              >
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
              </svg>
            </button>
            {showTranscript && (
              <div className="border-t border-slate-200 px-6 py-4 max-h-96 overflow-y-auto scrollable space-y-3">
                {history.map((entry, i) => (
                  <div key={i} className="flex gap-3">
                    <span
                      className={`text-xs font-medium w-20 shrink-0 pt-0.5 ${
                        entry.role === 'user' ? 'text-indigo-700' : 'text-slate-500'
                      }`}
                    >
                      {entry.role === 'user' ? 'You' : 'Interviewer'}
                    </span>
                    <p className="text-sm text-slate-700 leading-relaxed">{entry.text}</p>
                  </div>
                ))}
              </div>
            )}
          </section>
        )}

        <div className="flex justify-center pt-2 pb-8">
          <button onClick={onRestart} className="btn btn-primary px-5 py-2.5">
            Start a new interview
          </button>
        </div>
      </main>
    </div>
  );
};

export default FeedbackReport;
