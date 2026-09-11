import React, { useMemo, useState } from 'react';
import { INTERVIEW_TRACKS, InterviewTrack, EXPERIENCE_LEVELS, INTERVIEW_DURATION_MS } from '../constants';
import { Candidate, ExperienceLevel } from '../types';
import { isSpeechRecognitionSupported } from '../services/speech';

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
 * Pragmatic email check: a single @, no whitespace, and a dot-separated domain.
 * Deliberately not RFC 5322 — over-strict patterns reject valid addresses.
 */
function isValidEmail(value: string): boolean {
  return /^[^\s@]+@[^\s@.]+(\.[^\s@.]+)+$/.test(value.trim());
}

const TrackIcon: React.FC<{ name: string; className?: string }> = ({ name, className = 'w-5 h-5' }) => {
  const paths: Record<string, string> = {
    cloud: 'M3 15a4 4 0 004 4h9a5 5 0 10-.1-9.999 5.002 5.002 0 10-9.78 2.096A4.001 4.001 0 003 15z',
    // CI/CD loop
    pipeline:
      'M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15',
    // Globe, for multi-cloud
    multicloud:
      'M21 12a9 9 0 01-9 9m9-9a9 9 0 00-9-9m9 9H3m9 9a9 9 0 01-9-9m9 9c1.657 0 3-4.03 3-9s-1.343-9-3-9m0 18c-1.657 0-3-4.03-3-9s1.343-9 3-9m-9 9a9 9 0 019-9',
    code: 'M10 20l4-16m4 4l4 4-4 4M6 16l-4-4 4-4',
    coffee: 'M16 8v8a4 4 0 01-8 0V8m8 0V5a3 3 0 10-6 0v3m6 0h1m-7 0H7m12 0v1a2 2 0 01-2 2h-1',
  };
  return (
    <svg className={className} fill="none" viewBox="0 0 24 24" stroke="currentColor" aria-hidden="true">
      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.75} d={paths[name] ?? paths.code} />
    </svg>
  );
};

/** Difficulty badge colouring, so the three tracks are distinguishable at a glance. */
const DIFFICULTY_STYLES: Record<string, string> = {
  Basic: 'bg-emerald-50 border-emerald-200 text-emerald-800',
  Medium: 'bg-amber-50 border-amber-200 text-amber-800',
  Hard: 'bg-red-50 border-red-200 text-red-800',
};

const StepHeading: React.FC<{ step: number; title: string; description: string }> = ({ step, title, description }) => (
  <div className="flex items-start gap-3 mb-5">
    <span
      className="shrink-0 w-6 h-6 rounded-full bg-slate-900 text-white text-xs font-semibold flex items-center justify-center mt-0.5"
      aria-hidden="true"
    >
      {step}
    </span>
    <div>
      <h2 className="text-base font-semibold text-slate-900">{title}</h2>
      <p className="text-sm text-slate-600 mt-0.5">{description}</p>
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

  // The interview is voice-only, so speech recognition is a hard requirement.
  const voiceSupported = isSpeechRecognitionSupported();

  const nameError = touched.name && fullName.trim().length < 2 ? 'Enter your full name.' : null;
  const emailError = touched.email && !isValidEmail(email) ? 'Enter a valid email address.' : null;
  const detailsComplete = fullName.trim().length >= 2 && isValidEmail(email);

  const canStart = useMemo(
    () => detailsComplete && Boolean(selectedTrack) && Boolean(selectedLevelId),
    [detailsComplete, selectedTrack, selectedLevelId],
  );

  const toggleTopic = (topic: string) => {
    setSelectedTopics((prev) => (prev.includes(topic) ? prev.filter((t) => t !== topic) : [...prev, topic]));
  };

  const handleStart = () => {
    setTouched({ name: true, email: true });
    if (!canStart || !selectedTrack || !selectedLevelId) return;

    const levelEnum = ExperienceLevel[selectedLevelId as keyof typeof ExperienceLevel];
    const topics = selectedTopics.length > 0 ? selectedTopics : selectedTrack.topics.map((t) => t.title);

    onStart(selectedTrack, topics, levelEnum, {
      fullName: fullName.trim(),
      email: email.trim().toLowerCase(),
    });
  };

  return (
    <div className="w-full min-h-screen bg-slate-50">
      {/* Masthead */}
      <header className="bg-white border-b border-slate-200">
        <div className="max-w-5xl mx-auto px-6 h-14 flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <div className="w-7 h-7 rounded-md bg-slate-900 flex items-center justify-center" aria-hidden="true">
              <svg className="w-4 h-4 text-white" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 12l2 2 4-4m6 2a9 9 0 11-18 0 9 9 0 0118 0z" />
              </svg>
            </div>
            <span className="font-semibold text-slate-900 text-sm">Technical Interview Platform</span>
          </div>
          <span className="text-xs text-slate-500 hidden sm:block">{DURATION_MINUTES}-minute structured screening</span>
        </div>
      </header>

      <main className="max-w-5xl mx-auto px-6 py-10 space-y-6">
        {/* Introduction */}
        <section>
          <h1 className="text-2xl font-semibold text-slate-900 tracking-tight">Begin your technical screening</h1>
          <p className="text-slate-600 mt-2 max-w-2xl leading-relaxed">
            A {DURATION_MINUTES}-minute spoken interview with an AI interviewer, followed by a written assessment
            report covering technical proficiency, communication, and areas to improve.
          </p>
        </section>

        {/* Step 1 — candidate details */}
        <section className="card p-6" aria-labelledby="step-details">
          <div id="step-details">
            <StepHeading
              step={1}
              title="Your details"
              description={
                emailEnabled
                  ? 'We use your email to send a copy of your assessment report when the interview ends.'
                  : 'Used to personalise the interview and label your report.'
              }
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 max-w-2xl">
            <div>
              <label htmlFor="candidate-name" className="block text-sm font-medium text-slate-700 mb-1.5">
                Full name
              </label>
              <input
                id="candidate-name"
                type="text"
                autoComplete="name"
                value={fullName}
                onChange={(e) => setFullName(e.target.value)}
                onBlur={() => setTouched((t) => ({ ...t, name: true }))}
                placeholder="Priya Raman"
                className={`field ${nameError ? 'field-error' : ''}`}
                aria-invalid={Boolean(nameError)}
                aria-describedby={nameError ? 'candidate-name-error' : undefined}
              />
              {nameError && (
                <p id="candidate-name-error" className="text-xs text-red-700 mt-1.5" role="alert">
                  {nameError}
                </p>
              )}
            </div>

            <div>
              <label htmlFor="candidate-email" className="block text-sm font-medium text-slate-700 mb-1.5">
                Email address
              </label>
              <input
                id="candidate-email"
                type="email"
                autoComplete="email"
                inputMode="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                onBlur={() => setTouched((t) => ({ ...t, email: true }))}
                placeholder="priya@example.com"
                className={`field ${emailError ? 'field-error' : ''}`}
                aria-invalid={Boolean(emailError)}
                aria-describedby={emailError ? 'candidate-email-error' : undefined}
              />
              {emailError && (
                <p id="candidate-email-error" className="text-xs text-red-700 mt-1.5" role="alert">
                  {emailError}
                </p>
              )}
            </div>
          </div>

          {!emailEnabled && detailsComplete && (
            <p className="text-xs text-amber-700 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2 mt-4 max-w-2xl">
              Email delivery is not configured on this deployment, so your report will be shown on screen only.
            </p>
          )}
        </section>

        {/* Step 2 — track */}
        <section className="card p-6" aria-labelledby="step-track">
          <div id="step-track">
            <StepHeading step={2} title="Interview track" description="Choose the role you are being assessed for." />
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-3" role="radiogroup" aria-label="Interview track">
            {INTERVIEW_TRACKS.map((track) => {
              const active = selectedTrackId === track.id;
              return (
                <button
                  key={track.id}
                  role="radio"
                  aria-checked={active}
                  onClick={() => {
                    setSelectedTrackId(track.id);
                    setSelectedTopics([]);
                  }}
                  className={`text-left p-4 rounded-lg border transition-colors ${
                    active
                      ? 'border-indigo-600 bg-indigo-50 ring-1 ring-indigo-600'
                      : 'border-slate-200 bg-white hover:border-slate-300 hover:bg-slate-50'
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className={`p-1.5 rounded-md ${active ? 'bg-indigo-600 text-white' : 'bg-slate-100 text-slate-600'}`}>
                      <TrackIcon name={track.icon} />
                    </div>
                    {active && (
                      <svg className="w-4 h-4 text-indigo-600 mt-1" fill="currentColor" viewBox="0 0 20 20" aria-hidden="true">
                        <path
                          fillRule="evenodd"
                          d="M16.7 5.3a1 1 0 010 1.4l-7.5 7.5a1 1 0 01-1.4 0L3.3 9.7a1 1 0 011.4-1.4l3.3 3.29 6.8-6.79a1 1 0 011.4 0z"
                          clipRule="evenodd"
                        />
                      </svg>
                    )}
                  </div>
                  <h3 className="font-semibold text-slate-900 text-sm mt-3">{track.name}</h3>
                  <p className="text-xs text-slate-600 mt-1 leading-relaxed">{track.description}</p>
                  <div className="flex items-center gap-2 mt-3">
                    <span className={`badge ${DIFFICULTY_STYLES[track.difficulty] ?? ''}`}>{track.difficulty}</span>
                    <span className="text-xs text-slate-500">{track.topics.length} focus areas</span>
                  </div>
                </button>
              );
            })}
          </div>
        </section>

        {/* Step 3 — seniority */}
        <section className="card p-6" aria-labelledby="step-level">
          <div id="step-level">
            <StepHeading
              step={3}
              title="Experience level"
              description="Question depth is calibrated to the level you select."
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3" role="radiogroup" aria-label="Experience level">
            {EXPERIENCE_LEVELS.map((level) => {
              const active = selectedLevelId === level.id;
              return (
                <button
                  key={level.id}
                  role="radio"
                  aria-checked={active}
                  onClick={() => setSelectedLevelId(level.id)}
                  className={`text-left p-4 rounded-lg border transition-colors ${
                    active
                      ? 'border-indigo-600 bg-indigo-50 ring-1 ring-indigo-600'
                      : 'border-slate-200 bg-white hover:border-slate-300 hover:bg-slate-50'
                  }`}
                >
                  <span className={`text-sm font-semibold ${active ? 'text-indigo-700' : 'text-slate-900'}`}>
                    {level.name}
                  </span>
                  <p className="text-xs text-slate-600 mt-1 leading-relaxed">{level.description}</p>
                </button>
              );
            })}
          </div>
        </section>

        {/* Step 4 — focus areas */}
        {selectedTrack && (
          <section className="card p-6" aria-labelledby="step-focus">
            <div id="step-focus" className="flex items-start justify-between gap-4">
              <StepHeading
                step={4}
                title="Focus areas"
                description="Optional. Leave all unselected to cover the full track."
              />
              {selectedTopics.length > 0 && (
                <button onClick={() => setSelectedTopics([])} className="btn btn-quiet text-xs shrink-0">
                  Clear selection
                </button>
              )}
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              {selectedTrack.topics.map((topic) => {
                const active = selectedTopics.includes(topic.title);
                return (
                  <label
                    key={topic.title}
                    className={`flex gap-3 p-4 rounded-lg border cursor-pointer transition-colors ${
                      active ? 'border-indigo-600 bg-indigo-50' : 'border-slate-200 bg-white hover:border-slate-300'
                    }`}
                  >
                    <input
                      type="checkbox"
                      checked={active}
                      onChange={() => toggleTopic(topic.title)}
                      className="mt-0.5 w-4 h-4 shrink-0 rounded border-slate-300 text-indigo-600 focus:ring-indigo-600"
                    />
                    <div>
                      <span className="text-sm font-medium text-slate-900 block">{topic.title}</span>
                      <span className="text-xs text-slate-600 leading-relaxed block mt-0.5">{topic.details}</span>
                    </div>
                  </label>
                );
              })}
            </div>
          </section>
        )}

        {/* Start */}
        <section className="card card-raised p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <h2 className="text-sm font-semibold text-slate-900">Ready to begin</h2>
            <p className="text-sm text-slate-600 mt-1">
              This interview is spoken, so you will need a working microphone. Headphones are recommended so the
              interviewer's voice is not picked up by your microphone.
            </p>
            {!voiceSupported && (
              <p className="text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg px-3 py-2 mt-2">
                This browser does not support speech recognition. Please use Chrome, Edge, or Safari.
              </p>
            )}
            {!canStart && voiceSupported && (
              <p className="text-xs text-slate-500 mt-2">
                Complete your details, then select a track and experience level.
              </p>
            )}
          </div>
          <button
            onClick={handleStart}
            disabled={!canStart || !voiceSupported}
            className="btn btn-primary shrink-0 px-5 py-2.5"
          >
            Start interview
            <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" aria-hidden="true">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M14 5l7 7m0 0l-7 7m7-7H3" />
            </svg>
          </button>
        </section>

        <p className="text-xs text-slate-500 text-center pb-4">
          Your camera feed stays on your device and is never uploaded. The interview transcript is used to generate
          your report.
        </p>
      </main>
    </div>
  );
};

export default Hero;
