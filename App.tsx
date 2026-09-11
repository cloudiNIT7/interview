import React, { useState, useEffect } from 'react';
import { InterviewStatus, InterviewConfig, TranscriptionEntry, ExperienceLevel, Candidate } from './types';
import { InterviewTrack, INTERVIEW_DURATION_MS } from './constants';
import Hero from './components/Hero';
import InterviewRoom from './components/InterviewRoom';
import FeedbackReport from './components/FeedbackReport';
import { checkHealth, type EmailStatus } from './services/llm';

type BackendState = 'checking' | 'ready' | 'misconfigured' | 'unreachable';

const EMPTY_CANDIDATE: Candidate = { fullName: '', email: '' };
const EMAIL_OFF: EmailStatus = { enabled: false, provider: null, domain: null };

const App: React.FC = () => {
  const [status, setStatus] = useState<InterviewStatus>(InterviewStatus.IDLE);
  const [backend, setBackend] = useState<BackendState>('checking');
  const [backendDetail, setBackendDetail] = useState<string>('');
  const [emailStatus, setEmailStatus] = useState<EmailStatus>(EMAIL_OFF);
  const [config, setConfig] = useState<InterviewConfig>({
    topic: 'Technical Interview',
    durationMinutes: Math.round(INTERVIEW_DURATION_MS / 60000),
    subTopics: [],
    experienceLevel: ExperienceLevel.FRESHER,
    difficulty: 'Basic',
    candidate: EMPTY_CANDIDATE,
  });
  const [transcriptionHistory, setTranscriptionHistory] = useState<TranscriptionEntry[]>([]);

  // Provider keys live only in the Cloudflare edge runtime. The browser just
  // asks whether the backend is wired up, and whether email delivery is on.
  useEffect(() => {
    let cancelled = false;
    const verify = async () => {
      try {
        const health = await checkHealth();
        if (cancelled) return;
        setEmailStatus(health.email ?? EMAIL_OFF);
        if (health.keyConfigured) {
          setBackend('ready');
        } else {
          setBackend('misconfigured');
          setBackendDetail('The API route responded but no provider key is set.');
        }
      } catch (err: any) {
        if (cancelled) return;
        setBackend('unreachable');
        setBackendDetail(err?.message || 'Could not reach /api/health.');
      }
    };
    verify();
    return () => {
      cancelled = true;
    };
  }, []);

  const startInterview = (
    track: InterviewTrack,
    selectedSubTopics: string[],
    experienceLevel: ExperienceLevel,
    candidate: Candidate,
  ) => {
    setConfig({
      topic: track.name,
      durationMinutes: Math.round(INTERVIEW_DURATION_MS / 60000),
      subTopics: selectedSubTopics,
      experienceLevel,
      difficulty: track.difficulty,
      candidate,
    });
    setStatus(InterviewStatus.PREPARING);
  };

  const handleFinish = (history: TranscriptionEntry[]) => {
    setTranscriptionHistory(history);
    setStatus(InterviewStatus.FINISHED);
  };

  const handleRestart = () => {
    setStatus(InterviewStatus.IDLE);
    setTranscriptionHistory([]);
  };

  if (backend === 'checking') {
    return (
      <div className="min-h-screen grid place-items-center bg-canvas">
        <div className="text-center">
          <div className="relative w-12 h-12 mx-auto">
            <div className="absolute inset-0 rounded-full border-2 border-line" />
            <div className="absolute inset-0 rounded-full border-2 border-transparent border-t-brand-500 animate-spin" />
          </div>
          <p className="text-sm text-muted mt-4">Checking service status…</p>
        </div>
      </div>
    );
  }

  if (backend !== 'ready') {
    return (
      <div className="min-h-screen grid place-items-center bg-canvas px-6 py-10">
        <div className="card card-raised card-lit max-w-lg w-full p-7 animate-scale-in">
          <div className="w-10 h-10 rounded-xl bg-amber-50 dark:bg-amber-500/10 border border-amber-300/60 dark:border-amber-500/30 grid place-items-center">
            <svg className="w-5 h-5 text-amber-700 dark:text-amber-400" fill="none" viewBox="0 0 24 24" stroke="currentColor" aria-hidden="true">
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth={1.75}
                d="M12 9v4m0 4h.01M10.29 3.86L1.82 18a2 2 0 001.71 3h16.94a2 2 0 001.71-3L13.71 3.86a2 2 0 00-3.42 0z"
              />
            </svg>
          </div>

          <h1 className="text-lg font-semibold text-ink mt-4">Service not configured</h1>
          <p className="text-sm text-muted mt-2 leading-relaxed">
            Inference runs through a server-side provider chain so no credential reaches the browser. Set at least one of
            these as a secret on your Cloudflare Pages project, or in{' '}
            <code className="font-mono text-xs bg-ink/5 dark:bg-white/10 px-1 py-0.5 rounded">.dev.vars</code> locally.
          </p>

          <ul className="mt-4 grid grid-cols-2 gap-2">
            {['GROQ_API_KEY', 'CEREBRAS_API_KEY', 'OPENROUTER_API_KEY', 'NVIDIA_API_KEY'].map((k) => (
              <li key={k} className="font-mono text-xs text-ink/80 bg-canvas border border-line rounded-lg px-2.5 py-1.5">
                {k}
              </li>
            ))}
          </ul>

          {backendDetail && (
            <div className="mt-4 rounded-xl border border-red-300/60 dark:border-red-500/30 bg-red-50 dark:bg-red-500/10 px-3 py-2">
              <p className="text-xs text-red-800 dark:text-red-300 font-mono break-words">{backendDetail}</p>
            </div>
          )}

          <button onClick={() => window.location.reload()} className="btn btn-primary btn-lg w-full mt-6">
            Retry
          </button>

          <div className="flex flex-wrap gap-x-4 gap-y-1 mt-4">
            {[
              ['Groq', 'https://console.groq.com/keys'],
              ['Cerebras', 'https://cloud.cerebras.ai'],
              ['OpenRouter', 'https://openrouter.ai/keys'],
              ['NVIDIA', 'https://build.nvidia.com/'],
            ].map(([name, href]) => (
              <a
                key={name}
                href={href}
                target="_blank"
                rel="noopener noreferrer"
                className="text-xs text-brand-600 dark:text-brand-400 hover:underline"
              >
                Get a {name} key
              </a>
            ))}
          </div>
        </div>
      </div>
    );
  }

  return (
    <>
      {status === InterviewStatus.IDLE && <Hero onStart={startInterview} emailEnabled={emailStatus.enabled} />}

      {(status === InterviewStatus.PREPARING || status === InterviewStatus.ACTIVE) && (
        <InterviewRoom config={config} onFinish={handleFinish} onAbort={handleRestart} />
      )}

      {status === InterviewStatus.FINISHED && (
        <FeedbackReport
          history={transcriptionHistory}
          onRestart={handleRestart}
          topic={config.topic}
          experienceLevel={config.experienceLevel}
          candidate={config.candidate}
          emailStatus={emailStatus}
        />
      )}
    </>
  );
};

export default App;
