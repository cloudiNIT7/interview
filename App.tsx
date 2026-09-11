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
      <div className="min-h-screen flex flex-col items-center justify-center gap-4 bg-slate-50">
        <div className="w-8 h-8 border-2 border-slate-200 border-t-indigo-600 rounded-full animate-spin" />
        <p className="text-sm text-slate-600">Checking service status…</p>
      </div>
    );
  }

  if (backend !== 'ready') {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-50 px-6 py-10">
        <div className="card card-raised max-w-lg w-full p-8">
          <div className="w-9 h-9 rounded-lg bg-amber-50 border border-amber-200 flex items-center justify-center">
            <svg className="w-5 h-5 text-amber-700" fill="none" viewBox="0 0 24 24" stroke="currentColor" aria-hidden="true">
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth={1.75}
                d="M12 9v4m0 4h.01M10.29 3.86L1.82 18a2 2 0 001.71 3h16.94a2 2 0 001.71-3L13.71 3.86a2 2 0 00-3.42 0z"
              />
            </svg>
          </div>

          <h1 className="text-lg font-semibold text-slate-900 mt-4">Service not configured</h1>
          <p className="text-sm text-slate-600 mt-2 leading-relaxed">
            This platform runs inference through Groq for the live interview and NVIDIA NIM as a fallback, using
            server-side keys so nothing sensitive reaches the browser. Set at least one of{' '}
            <code className="font-mono text-xs bg-slate-100 px-1 py-0.5 rounded">GROQ_API_KEY</code> or{' '}
            <code className="font-mono text-xs bg-slate-100 px-1 py-0.5 rounded">NVIDIA_API_KEY</code> as a secret on
            your Cloudflare Pages project, or in{' '}
            <code className="font-mono text-xs bg-slate-100 px-1 py-0.5 rounded">.dev.vars</code> locally.
          </p>

          {backendDetail && (
            <div className="mt-4 rounded-lg border border-red-200 bg-red-50 px-3 py-2">
              <p className="text-xs text-red-800 font-mono break-words">{backendDetail}</p>
            </div>
          )}

          <button onClick={() => window.location.reload()} className="btn btn-primary w-full mt-6 py-2.5">
            Retry
          </button>

          <div className="flex flex-wrap gap-x-4 gap-y-1 mt-4">
            <a
              href="https://console.groq.com/keys"
              target="_blank"
              rel="noopener noreferrer"
              className="text-xs text-indigo-600 hover:underline"
            >
              Get a Groq API key
            </a>
            <a
              href="https://build.nvidia.com/"
              target="_blank"
              rel="noopener noreferrer"
              className="text-xs text-indigo-600 hover:underline"
            >
              Get an NVIDIA API key
            </a>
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
