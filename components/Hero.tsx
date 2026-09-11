import React, { useMemo, useState } from 'react';
import { INTERVIEW_TRACKS, InterviewTrack, EXPERIENCE_LEVELS, INTERVIEW_DURATION_MS, INTERVIEWER_NAME } from '../constants';
import { Candidate, ExperienceLevel } from '../types';
import { isSpeechRecognitionSupported } from '../services/speech';
import ThemeToggle from './ThemeToggle';

interface HeroProps {
  onStart: (
    track: InterviewTrack,
    subTopics: string[],
    experienceLevel: ExperienceLevel,
    candidate: Candidate,
  ) => void;
  /** Whether the server can deliver the report by email. */
  emailEnabled: boolean;
}

const DURATION_MINUTES = Math.round(INTERVIEW_DURATION_MS / 60000);

/**
 * Pragmatic email check: one @, no whitespace, dot-separated domain.
 * Deliberately not RFC 5322 — over-strict patterns reject valid addresses.
 */
function isValidEmail(value: string): boolean {
  return /^[^\s@]+@[^\s@.]+(\.[^\s@.]+)+$/.test(value.trim());
}

const ICONS: Record<string, string> = {
  cloud: 'M3 15a4 4 0 004 4h9a5 5 0 10-.1-9.999 5.002 5.002 0 10-9.78 2.096A4.001 4.001 0 003 15z',
  pipeline:
    'M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15',
  multicloud:
    'M21 12a9 9 0 01-9 9m9-9a9 9 0 00-9-9m9 9H3m9 9a9 9 0 01-9-9m9 9c1.657 0 3-4.03 3-9s-1.343-9-3-9m0 18c-1.657 0-3-4.03-3-9s1.343-9 3-9m-9 9a9 9 0 019-9',
  code: 'M10 20l4-16m4 4l4 4-4 4M6 16l-4-4 4-4',
};

const Icon: React.FC<{ name: string; className?: string }> = ({ name, className = 'w-5 h-5' }) => (
  <svg className={className} fill="none" viewBox="0 0 24 24" stroke="currentColor" aria-hidden="true">
    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.75} d={ICONS[name] ?? ICONS.code} />
  </svg>
);

const Check: React.FC<{ className?: string }> = ({ className = 'w-4 h-4' }) => (
  <svg className={className} viewBox="0 0 20 20" fill="currentColor" aria-hidden="true">
    <path
      fillRule="evenodd"
      d="M16.7 5.3a1 1 0 010 1.4l-7.5 7.5a1 1 0 01-1.4 0L3.3 9.7a1 1 0 011.4-1.4l3.3 3.29 6.8-6.79a1 1 0 011.4 0z"
      clipRule="evenodd"
    />
  </svg>
);

const DIFFICULTY_BADGE: Record<string, string> = {
  Basic: 'badge-good',
  Medium: 'badge-warn',
  Hard: 'badge-bad',
};

/** A numbered section header with a completion state. */
const Step: React.FC<{ index: number; title: string; description: string; done: boolean }> = ({
  index,
  title,
  description,
  done,
}) => (
  <div className="flex items-start gap-3 mb-5">
    <span
      className={`shrink-0 w-7 h-7 rounded-full grid place-items-center text-xs font-bold transition-colors ${
        done ? 'bg-brand-600 text-white' : 'bg-ink/5 dark:bg-white/10 text-muted'
      }`}
      aria-hidden="true"
    >
      {done ? <Check className="w-4 h-4" /> : index}
    </span>
    <div className="min-w-0">
      <h2 className="text-[0.9375rem] font-semibold text-ink leading-6">{title}</h2>
      <p className="text-sm text-muted mt-0.5 leading-relaxed">{description}</p>
    </div>
  </div>
);

const Hero: React.FC<HeroProps> = ({ onStart, emailEnabled }) => {
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [touched, setTouched] = useState<{ name: boolean; email: boolean }>({ name: false, email: false });

  const [selectedTrackId, setSelectedTrackId] = useState<string | null>(null);
  const [selectedTopics, setSelectedTopics] = useState<string[]>([]);
  const [selectedLevelId, setSelectedLevelId] = useState<string | null>(null);

  const selectedTrack = INTERVIEW_TRACKS.find((t) => t.id === selectedTrackId);
  const selectedLevel = EXPERIENCE_LEVELS.find((l) => l.id === selectedLevelId);
  const voiceSupported = isSpeechRecognitionSupported();

  const nameError = touched.name && fullName.trim().length < 2 ? 'Enter your full name.' : null;
  const emailError = touched.email && !isValidEmail(email) ? 'Enter a valid email address.' : null;

  const detailsDone = fullName.trim().length >= 2 && isValidEmail(email);
  const canStart = useMemo(
    () => detailsDone && Boolean(selectedTrack) && Boolean(selectedLevelId) && voiceSupported,
    [detailsDone, selectedTrack, selectedLevelId, voiceSupported],
  );

  const completed = [detailsDone, Boolean(selectedTrack), Boolean(selectedLevelId)].filter(Boolean).length;
  const progress = Math.round((completed / 3) * 100);

  const toggleTopic = (topic: string) =>
    setSelectedTopics((prev) => (prev.includes(topic) ? prev.filter((t) => t !== topic) : [...prev, topic]));

  const handleStart = () => {
    setTouched({ name: true, email: true });
    if (!canStart || !selectedTrack || !selectedLevelId) return;
    const levelEnum = ExperienceLevel[selectedLevelId as keyof typeof ExperienceLevel];
    const topics = selectedTopics.length > 0 ? selectedTopics : selectedTrack.topics.map((t) => t.title);
    onStart(selectedTrack, topics, levelEnum, { fullName: fullName.trim(), email: email.trim().toLowerCase() });
  };

  return (
    <div className="min-h-screen bg-canvas">
      {/* Masthead */}
      <header className="sticky top-0 z-30 border-b border-line bg-surface/85 backdrop-blur-xl">
        <div className="max-w-6xl mx-auto px-6 h-14 flex items-center justify-between gap-4">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-7 h-7 rounded-lg bg-gradient-to-br from-brand-500 to-brand-700 grid place-items-center shadow-xs">
              <svg className="w-4 h-4 text-white" fill="none" viewBox="0 0 24 24" stroke="currentColor" aria-hidden="true">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.25} d="M9 12l2 2 4-4" />
                <circle cx="12" cy="12" r="9" strokeWidth={1.75} />
              </svg>
            </div>
            <span className="font-semibold text-ink text-sm truncate">Technical Interview Platform</span>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            <span className="badge hidden sm:inline-flex">{DURATION_MINUTES} min · voice</span>
            <ThemeToggle />
          </div>
        </div>
      </header>

      {/* Intro */}
      <section className="relative border-b border-line overflow-hidden">
        <div className="absolute inset-0 grid-backdrop pointer-events-none" aria-hidden="true" />
        <div className="relative max-w-6xl mx-auto px-6 pt-12 pb-10">
          <div className="max-w-2xl animate-fade-up">
            <span className="badge badge-brand mb-4">
              <span className="pulse-dot bg-brand-500" />
              Live voice interview
            </span>
            <h1 className="text-3xl sm:text-4xl font-bold tracking-tight text-ink">
              Practise a real technical screening
            </h1>
            <p className="text-[0.9375rem] text-muted mt-3 leading-relaxed">
              A {DURATION_MINUTES}-minute spoken interview with {INTERVIEWER_NAME}, your AI interviewer, followed by a
              written assessment covering technical depth, communication and the gaps worth closing.
            </p>
            <dl className="flex flex-wrap gap-x-8 gap-y-3 mt-7">
              {[
                { k: 'Format', v: 'Spoken, turn-based' },
                { k: 'Duration', v: `${DURATION_MINUTES} minutes` },
                { k: 'Output', v: 'Scored written report' },
              ].map((item) => (
                <div key={item.k}>
                  <dt className="text-2xs uppercase tracking-wider text-subtle font-semibold">{item.k}</dt>
                  <dd className="text-sm text-ink font-medium mt-0.5">{item.v}</dd>
                </div>
              ))}
            </dl>
          </div>
        </div>
      </section>

      <main className="max-w-6xl mx-auto px-6 py-8 grid grid-cols-1 lg:grid-cols-[1fr_20rem] gap-8 items-start">
        {/* ---------------------------------------------------- configuration */}
        <div className="space-y-5 min-w-0">
          {/* Step 1 — details */}
          <section className="card card-lit p-6 animate-fade-up" aria-labelledby="s1">
            <div id="s1">
              <Step
                index={1}
                title="Your details"
                description={
                  emailEnabled
                    ? 'Your report is emailed here when the interview ends.'
                    : 'Used to personalise the interview and label your report.'
                }
                done={detailsDone}
              />
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 max-w-xl">
              <div>
                <label htmlFor="cand-name" className="label">Full name</label>
                <input
                  id="cand-name"
                  type="text"
                  autoComplete="name"
                  value={fullName}
                  onChange={(e) => setFullName(e.target.value)}
                  onBlur={() => setTouched((t) => ({ ...t, name: true }))}
                  placeholder="Priya Raman"
                  className={`field ${nameError ? 'field-error' : ''}`}
                  aria-invalid={Boolean(nameError)}
                  aria-describedby={nameError ? 'cand-name-err' : undefined}
                />
                {nameError && (
                  <p id="cand-name-err" className="text-xs text-red-600 dark:text-red-400 mt-1.5" role="alert">
                    {nameError}
                  </p>
                )}
              </div>
              <div>
                <label htmlFor="cand-email" className="label">Email address</label>
                <input
                  id="cand-email"
                  type="email"
                  autoComplete="email"
                  inputMode="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  onBlur={() => setTouched((t) => ({ ...t, email: true }))}
                  placeholder="priya@example.com"
                  className={`field ${emailError ? 'field-error' : ''}`}
                  aria-invalid={Boolean(emailError)}
                  aria-describedby={emailError ? 'cand-email-err' : undefined}
                />
                {emailError && (
                  <p id="cand-email-err" className="text-xs text-red-600 dark:text-red-400 mt-1.5" role="alert">
                    {emailError}
                  </p>
                )}
              </div>
            </div>
            {!emailEnabled && detailsDone && (
              <p className="hint mt-4 max-w-xl rounded-lg border border-amber-300/60 bg-amber-50 dark:bg-amber-500/10 dark:border-amber-500/30 px-3 py-2">
                Email delivery is not configured on this deployment, so your report will be shown on screen only.
              </p>
            )}
          </section>

          {/* Step 2 — track */}
          <section className="card card-lit p-6" aria-labelledby="s2">
            <div id="s2">
              <Step index={2} title="Interview track" description="Choose the subject you want to be assessed on." done={Boolean(selectedTrack)} />
            </div>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-3" role="radiogroup" aria-label="Interview track">
              {INTERVIEW_TRACKS.map((track) => {
                const active = selectedTrackId === track.id;
                return (
                  <button
                    key={track.id}
                    role="radio"
                    aria-checked={active}
                    data-selected={active}
                    onClick={() => {
                      setSelectedTrackId(track.id);
                      setSelectedTopics([]);
                    }}
                    className="option p-4 flex flex-col"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <span
                        className={`p-2 rounded-lg transition-colors ${
                          active ? 'bg-brand-600 text-white' : 'bg-ink/5 dark:bg-white/10 text-muted'
                        }`}
                      >
                        <Icon name={track.icon} />
                      </span>
                      {active && <Check className="w-4 h-4 text-brand-600 dark:text-brand-400 mt-1.5" />}
                    </div>
                    <h3 className="font-semibold text-ink text-sm mt-3">{track.name}</h3>
                    <p className="text-xs text-muted mt-1 leading-relaxed flex-1">{track.description}</p>
                    <div className="flex items-center gap-2 mt-3">
                      <span className={`badge ${DIFFICULTY_BADGE[track.difficulty] ?? ''}`}>{track.difficulty}</span>
                      <span className="text-xs text-subtle">{track.topics.length} areas</span>
                    </div>
                  </button>
                );
              })}
            </div>
          </section>

          {/* Step 3 — seniority */}
          <section className="card card-lit p-6" aria-labelledby="s3">
            <div id="s3">
              <Step index={3} title="Experience level" description="Question depth is calibrated to this, within the track's ceiling." done={Boolean(selectedLevelId)} />
            </div>
            <div className="segmented w-full max-w-2xl" role="radiogroup" aria-label="Experience level">
              {EXPERIENCE_LEVELS.map((level) => (
                <button
                  key={level.id}
                  role="radio"
                  aria-checked={selectedLevelId === level.id}
                  onClick={() => setSelectedLevelId(level.id)}
                >
                  {level.name}
                </button>
              ))}
            </div>
            {selectedLevel && (
              <p className="hint mt-3 max-w-2xl animate-fade-in">{selectedLevel.description}</p>
            )}
          </section>

          {/* Step 4 — focus areas */}
          {selectedTrack && (
            <section className="card card-lit p-6 animate-fade-up" aria-labelledby="s4">
              <div id="s4" className="flex items-start justify-between gap-4">
                <Step
                  index={4}
                  title="Focus areas"
                  description="Optional. Leave all unselected to cover the whole track."
                  done={selectedTopics.length > 0}
                />
                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    onClick={() => setSelectedTopics(selectedTrack.topics.map((t) => t.title))}
                    className="btn btn-ghost btn-sm"
                  >
                    Select all
                  </button>
                  {selectedTopics.length > 0 && (
                    <button onClick={() => setSelectedTopics([])} className="btn btn-ghost btn-sm">
                      Clear
                    </button>
                  )}
                </div>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                {selectedTrack.topics.map((topic) => {
                  const active = selectedTopics.includes(topic.title);
                  return (
                    <label key={topic.title} data-selected={active} className="option p-4 flex gap-3">
                      <input
                        type="checkbox"
                        checked={active}
                        onChange={() => toggleTopic(topic.title)}
                        className="mt-0.5 w-4 h-4 shrink-0 rounded border-line text-brand-600 focus:ring-brand-500 bg-surface"
                      />
                      <span className="min-w-0">
                        <span className="text-sm font-medium text-ink block">{topic.title}</span>
                        <span className="text-xs text-muted leading-relaxed block mt-0.5">{topic.details}</span>
                      </span>
                    </label>
                  );
                })}
              </div>
            </section>
          )}
        </div>

        {/* ------------------------------------------------------ summary rail */}
        <aside className="lg:sticky lg:top-20 space-y-4">
          <div className="card card-raised card-lit overflow-hidden">
            <div className="px-5 pt-5 pb-4">
              <div className="flex items-center justify-between mb-3">
                <h2 className="text-sm font-semibold text-ink">Session summary</h2>
                <span className="text-xs text-subtle tabular">{completed}/3</span>
              </div>
              <div className="h-1.5 rounded-full bg-ink/8 dark:bg-white/10 overflow-hidden" role="progressbar" aria-valuenow={progress} aria-valuemin={0} aria-valuemax={100} aria-label="Setup progress">
                <div
                  className="h-full rounded-full bg-gradient-to-r from-brand-500 to-brand-600 transition-all duration-500 ease-out-expo"
                  style={{ width: `${progress}%` }}
                />
              </div>
            </div>

            <dl className="px-5 pb-5 space-y-3 text-sm">
              {[
                { k: 'Candidate', v: fullName.trim() || null },
                { k: 'Email', v: email.trim() || null },
                { k: 'Track', v: selectedTrack?.name ?? null },
                { k: 'Difficulty', v: selectedTrack?.difficulty ?? null },
                { k: 'Level', v: selectedLevel?.name ?? null },
                {
                  k: 'Focus',
                  v: selectedTrack
                    ? selectedTopics.length > 0
                      ? `${selectedTopics.length} of ${selectedTrack.topics.length} areas`
                      : 'Whole track'
                    : null,
                },
              ].map((row) => (
                <div key={row.k} className="flex items-baseline justify-between gap-3">
                  <dt className="text-xs text-subtle shrink-0">{row.k}</dt>
                  <dd className={`text-right truncate ${row.v ? 'text-ink font-medium' : 'text-subtle'}`}>
                    {row.v ?? 'Not set'}
                  </dd>
                </div>
              ))}
            </dl>

            <div className="border-t border-line p-5 space-y-3">
              {!voiceSupported && (
                <p className="text-xs text-red-700 dark:text-red-400 rounded-lg border border-red-300/60 dark:border-red-500/30 bg-red-50 dark:bg-red-500/10 px-3 py-2">
                  This browser has no speech recognition. Use Chrome, Edge or Safari.
                </p>
              )}
              <button onClick={handleStart} disabled={!canStart} className="btn btn-primary btn-lg w-full">
                Start interview
                <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" aria-hidden="true">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M14 5l7 7m0 0l-7 7m7-7H3" />
                </svg>
              </button>
              {!canStart && voiceSupported && (
                <p className="hint text-center">Complete your details, track and level to begin.</p>
              )}
            </div>
          </div>

          <div className="card p-4">
            <h3 className="text-xs font-semibold text-ink mb-2.5">Before you start</h3>
            <ul className="space-y-2">
              {[
                'Use headphones so the interviewer is not picked up by your mic.',
                'Speak naturally and pause when you have finished answering.',
                'Your camera stays on your device and is never uploaded.',
              ].map((tip) => (
                <li key={tip} className="flex gap-2 text-xs text-muted leading-relaxed">
                  <Check className="w-3.5 h-3.5 text-brand-500 shrink-0 mt-0.5" />
                  {tip}
                </li>
              ))}
            </ul>
          </div>
        </aside>
      </main>
    </div>
  );
};

export default Hero;
