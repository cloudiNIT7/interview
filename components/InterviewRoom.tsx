import React, { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import { InterviewConfig, TranscriptionEntry } from '../types';
import { SYSTEM_INSTRUCTION, INTERVIEW_DURATION_MS, INTERVIEWER_NAME } from '../constants';
import Interviewer, { type InterviewerHandle, type InterviewerState } from './Interviewer';
import ThemeToggle from './ThemeToggle';
import {
  ChatMessage,
  streamChat,
  chatJson,
  stripReasoning,
} from '../services/llm';
import {
  createRecognizer,
  createSpeaker,
  isSpeechRecognitionSupported,
  isSpeechSynthesisSupported,
  type Recognizer,
  type Speaker,
} from '../services/speech';

interface InterviewRoomProps {
  config: InterviewConfig;
  onFinish: (history: TranscriptionEntry[]) => void;
  onAbort: () => void;
}

/** Silence after a finalised phrase that counts as "candidate finished talking". */
const TURN_SILENCE_MS = 1800;
/** Idle time before the on-screen prompt appears. */
const IDLE_WARNING_MS = 15000;
/** Idle time before the interviewer proactively re-engages. */
const IDLE_NUDGE_MS = 30000;
/** Conversation messages (excluding the system prompt) kept in context. */
const CONTEXT_WINDOW = 24;
/** How long the mic may be wanted-but-not-running before it is force-restarted. */
const MIC_STALL_MS = 3000;

const VOICE_MODE_RULES = `
DELIVERY FORMAT (SPOKEN INTERVIEW):
- Your reply is converted to speech, so write in plain conversational prose.
- No markdown, no bullet points, no code blocks, no emoji, no stage directions.
- Keep each turn to 2-4 sentences (roughly 60 words). Ask exactly one question per turn.
- Never read out labels like "Interviewer:" and never repeat the candidate's answer back to them.
`;

/** Circular countdown ring. Cheap to animate: one stroke-dashoffset value. */
const TimerRing: React.FC<{ remainingMs: number; totalMs: number; label: string }> = ({
  remainingMs,
  totalMs,
  label,
}) => {
  const R = 20;
  const C = 2 * Math.PI * R;
  const fraction = Math.max(0, Math.min(1, remainingMs / totalMs));
  const low = remainingMs < 180000;
  return (
    <div className="relative w-12 h-12 shrink-0" title={`${label} remaining`}>
      <svg className="w-12 h-12 -rotate-90" viewBox="0 0 48 48" aria-hidden="true">
        <circle cx="24" cy="24" r={R} fill="none" strokeWidth="3.5" className="stroke-ink/10" />
        <circle
          cx="24"
          cy="24"
          r={R}
          fill="none"
          strokeWidth="3.5"
          strokeLinecap="round"
          strokeDasharray={C}
          strokeDashoffset={C * (1 - fraction)}
          className={low ? 'stroke-red-500' : 'stroke-brand-500'}
          style={{ transition: 'stroke-dashoffset 0.9s linear' }}
        />
      </svg>
      <span
        className={`absolute inset-0 grid place-items-center text-[0.6875rem] font-semibold tabular ${
          low ? 'text-red-600 dark:text-red-400' : 'text-ink'
        }`}
      >
        {label}
      </span>
    </div>
  );
};

/**
 * Live microphone spectrum. Runs its own animation loop and writes bar heights
 * straight to the DOM, so an input meter never re-renders the interview screen.
 */
const MicMeter: React.FC<{ analyser: React.RefObject<AnalyserNode | null>; bars?: number; active: boolean }> = ({
  analyser,
  bars = 44,
  active,
}) => {
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let raf = 0;
    const data = new Uint8Array(128);
    const tick = () => {
      const node = analyser.current;
      const host = containerRef.current;
      if (host) {
        const children = host.children;
        if (node && active) {
          node.getByteFrequencyData(data);
          const usable = Math.min(data.length, 64);
          const per = Math.max(1, Math.floor(usable / children.length));
          for (let i = 0; i < children.length; i++) {
            let sum = 0;
            for (let j = 0; j < per; j++) sum += data[i * per + j] ?? 0;
            const v = sum / per / 255;
            const height = Math.max(8, Math.min(100, v * 260));
            (children[i] as HTMLElement).style.height = `${height}%`;
          }
        } else {
          for (let i = 0; i < children.length; i++) {
            (children[i] as HTMLElement).style.height = '8%';
          }
        }
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [analyser, active]);

  return (
    <div ref={containerRef} className="flex items-end gap-[2px] h-8 w-full max-w-[19rem]" aria-hidden="true">
      {Array.from({ length: bars }).map((_, i) => (
        <span
          key={i}
          className={`flex-1 rounded-[2px] transition-colors ${active ? 'bg-emerald-500/85' : 'bg-ink/15'}`}
          style={{ height: '8%' }}
        />
      ))}
    </div>
  );
};

const InterviewRoom: React.FC<InterviewRoomProps> = ({ config, onFinish, onAbort }) => {
  const [isPreflight, setIsPreflight] = useState(true);
  const [timeLeft, setTimeLeft] = useState(INTERVIEW_DURATION_MS);
  const [isInterviewerSpeaking, setIsInterviewerSpeaking] = useState(false);
  const [isThinking, setIsThinking] = useState(false);
  const [userAudioLevel, setUserAudioLevel] = useState(0);
  const [showInactivityPrompt, setShowInactivityPrompt] = useState(false);
  const [currentTranscription, setCurrentTranscription] = useState<{ user: string; interviewer: string }>({ user: '', interviewer: '' });
  const [history, setHistory] = useState<TranscriptionEntry[]>([]);
  const [isConnecting, setIsConnecting] = useState(false);
  const [connectionError, setConnectionError] = useState<string | null>(null);
  const [averageScore, setAverageScore] = useState<number>(0);
  const [isListening, setIsListening] = useState(false);
  const [showEndConfirm, setShowEndConfirm] = useState(false);
  const [cameraReady, setCameraReady] = useState(false);

  const sttSupported = isSpeechRecognitionSupported();
  const ttsSupported = isSpeechSynthesisSupported();

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const audioContextRef = useRef<AudioContext | null>(null);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const levelRafRef = useRef<number | null>(null);
  const transcriptionEndRef = useRef<HTMLDivElement>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const wakeLockRef = useRef<any>(null);

  const recognizerRef = useRef<Recognizer | null>(null);
  const speakerRef = useRef<Speaker | null>(null);
  const speakChainRef = useRef<Promise<void>>(Promise.resolve());
  const abortRef = useRef<AbortController | null>(null);
  /** Imperative handle into the avatar, used to drive lip sync. */
  const avatarRef = useRef<InterviewerHandle>(null);

  /** Full LLM conversation (system prompt + alternating turns). */
  const messagesRef = useRef<ChatMessage[]>([]);
  /** Candidate speech waiting to be submitted as a turn. */
  const pendingUserRef = useRef<string>('');
  /** The phrase still being recognised, not yet finalised by the engine. */
  const interimUserRef = useRef<string>('');
  /** Mirrors `timeLeft` so turn prompts never read a stale render's value. */
  const timeLeftRef = useRef<number>(INTERVIEW_DURATION_MS);
  const silenceTimerRef = useRef<number | null>(null);
  const lastActivityTimeRef = useRef<number>(Date.now());
  const interviewStartTimeRef = useRef<number | null>(null);
  const sessionActiveRef = useRef<boolean>(false);
  const turnInFlightRef = useRef<boolean>(false);
  const currentQuestionRef = useRef<string>('Introduction');
  const historyRef = useRef<TranscriptionEntry[]>([]);
  const finishedRef = useRef<boolean>(false);
  const nudgeSentAtRef = useRef<number>(0);
  /** Whether the mic should be open right now, per the turn state machine. */
  const micWantedRef = useRef<boolean>(false);
  /** Last time the recognizer was confirmed running, for the stall watchdog. */
  const micHealthyAtRef = useRef<number>(0);

  const appendHistory = useCallback((entry: TranscriptionEntry) => {
    historyRef.current = [...historyRef.current, entry];
    setHistory(historyRef.current);
  }, []);

  /**
   * Attaches the media stream whenever a <video> element mounts.
   *
   * This must be a callback ref rather than an assignment at acquisition time:
   * the stream is obtained during the preflight screen, when the live room's
   * <video> does not exist yet, so `videoRef.current` would be null and the
   * tile would stay blank for the whole interview.
   */
  const attachVideo = useCallback((node: HTMLVideoElement | null) => {
    videoRef.current = node;
    const stream = mediaStreamRef.current;
    if (node && stream && node.srcObject !== stream) {
      node.srcObject = stream;
      node.play?.().catch(() => {
        /* autoplay can be refused; the element is muted so this is rare */
      });
    }
  }, []);

  // ---------------------------------------------------------------- lifecycle

  useEffect(() => {
    const requestWakeLock = async () => {
      if ('wakeLock' in navigator) {
        try {
          wakeLockRef.current = await (navigator as any).wakeLock.request('screen');
        } catch (err) {
          console.warn('Screen wake lock unavailable:', err);
        }
      }
    };
    if (!isPreflight) requestWakeLock();
    return () => {
      if (wakeLockRef.current) {
        wakeLockRef.current.release().catch(() => {});
        wakeLockRef.current = null;
      }
    };
  }, [isPreflight]);

  useEffect(() => {
    transcriptionEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [history, currentTranscription]);

  const teardown = useCallback(() => {
    sessionActiveRef.current = false;

    if (silenceTimerRef.current !== null) {
      clearTimeout(silenceTimerRef.current);
      silenceTimerRef.current = null;
    }
    if (levelRafRef.current !== null) {
      cancelAnimationFrame(levelRafRef.current);
      levelRafRef.current = null;
    }

    abortRef.current?.abort();
    abortRef.current = null;

    recognizerRef.current?.destroy();
    recognizerRef.current = null;

    speakerRef.current?.cancel();
    speakerRef.current = null;

    if (audioContextRef.current) {
      try {
        audioContextRef.current.close();
      } catch {
        /* already closed */
      }
      audioContextRef.current = null;
    }
    analyserRef.current = null;

    mediaStreamRef.current?.getTracks().forEach((t) => t.stop());
    mediaStreamRef.current = null;
  }, []);

  const endInterview = useCallback(() => {
    if (finishedRef.current) return;
    finishedRef.current = true;
    teardown();
    onFinish(historyRef.current);
  }, [teardown, onFinish]);

  // Acquire mic and camera for the preview and the level meter.
  useEffect(() => {
    let cancelled = false;

    const initStream = async () => {
      // Microphone is mandatory; the camera is not. Requesting them separately
      // means a missing or busy webcam cannot block the whole interview.
      let stream: MediaStream;
      try {
        stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      } catch {
        if (!cancelled) {
          setConnectionError('Microphone access was denied. Allow microphone permission and reload to continue.');
        }
        return;
      }

      try {
        const camera = await navigator.mediaDevices.getUserMedia({
          video: { width: 640, height: 480, frameRate: 15 },
        });
        camera.getVideoTracks().forEach((track) => stream.addTrack(track));
        if (!cancelled) setCameraReady(true);
      } catch {
        // No camera, or it is in use elsewhere. Audio-only is fine.
        if (!cancelled) setCameraReady(false);
      }

      if (cancelled) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }

      mediaStreamRef.current = stream;
      // Attach immediately if a <video> is already mounted; otherwise the
      // callback ref handles it when one mounts.
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        videoRef.current.play?.().catch(() => {});
      }
    };

    initStream();
    return () => {
      cancelled = true;
      teardown();
    };
  }, [teardown]);

  // ------------------------------------------------------------- session timer

  useEffect(() => {
    if (isPreflight || connectionError) return;

    if (interviewStartTimeRef.current === null) {
      interviewStartTimeRef.current = Date.now();
    }

    let rafId: number;
    const update = () => {
      const now = Date.now();
      const elapsed = now - (interviewStartTimeRef.current as number);
      const remaining = Math.max(0, INTERVIEW_DURATION_MS - elapsed);
      // Re-render once per displayed second, not on every animation frame;
      // 60 renders a second of the whole room starved the speech callbacks.
      if (Math.ceil(remaining / 1000) !== Math.ceil(timeLeftRef.current / 1000)) {
        setTimeLeft(remaining);
      }
      timeLeftRef.current = remaining;

      if (remaining === 0) {
        endInterview();
        return;
      }

      const idleMs = now - lastActivityTimeRef.current;
      const idle = sessionActiveRef.current && !isInterviewerSpeaking && !turnInFlightRef.current;
      setShowInactivityPrompt(idle && idleMs > IDLE_WARNING_MS);

      // Microphone stall watchdog. Chrome's speech service can drop out during a
      // long session; if the mic should be open but the engine has not been
      // confirmed running for a while, restart it. Without this the interview
      // silently stops listening partway through.
      if (
        micWantedRef.current &&
        sessionActiveRef.current &&
        !turnInFlightRef.current &&
        !isInterviewerSpeaking &&
        !isListening &&
        now - micHealthyAtRef.current > MIC_STALL_MS
      ) {
        micHealthyAtRef.current = now;
        recognizerRef.current?.start();
      }

      // Only nudge while genuinely waiting on the candidate: never over a
      // half-captured answer or one about to be submitted.
      const awaitingCandidate =
        micWantedRef.current &&
        silenceTimerRef.current === null &&
        !pendingUserRef.current.trim() &&
        !interimUserRef.current.trim();
      if (
        idle &&
        awaitingCandidate &&
        idleMs > IDLE_NUDGE_MS &&
        now - nudgeSentAtRef.current > IDLE_NUDGE_MS
      ) {
        nudgeSentAtRef.current = now;
        lastActivityTimeRef.current = now;
        void runTurnRef.current?.({ kind: 'nudge' });
      }

      rafId = requestAnimationFrame(update);
    };

    rafId = requestAnimationFrame(update);
    return () => cancelAnimationFrame(rafId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isPreflight, connectionError, isInterviewerSpeaking, isListening, endInterview]);

  // --------------------------------------------------------------- scoring

  const evaluateAnswer = useCallback(
    async (question: string, answer: string) => {
      if (!answer || answer.trim().length < 15) return;
      try {
        const result = await chatJson<{ score: number; reasoning: string }>([
          {
            role: 'system',
            content:
              'You are a strict technical assessor. Reply with ONLY a JSON object of the form ' +
              '{"score": <integer 0-100>, "reasoning": "<one sentence>"}. No prose, no code fences.',
          },
          {
            role: 'user',
            content: `Role: ${config.topic} (${config.experienceLevel}).\nQuestion: "${question}"\nAnswer: "${answer}"\n\nScore the technical depth and correctness of the answer.`,
          },
        // Runs in the background between turns, so it must be fast and must not
        // compete for latency with the interviewer's next question.
        ], { provider: 'groq', maxTokens: 600, enableThinking: false });

        const score = Number(result?.score);
        if (Number.isFinite(score)) {
          const bounded = Math.max(0, Math.min(100, Math.round(score)));
          setAverageScore((prev) => (prev === 0 ? bounded : Math.round((prev + bounded) / 2)));
        }
      } catch (err) {
        console.warn('Turn scoring skipped:', err);
      }
    },
    [config.topic, config.experienceLevel],
  );

  // ------------------------------------------------------------ speech output

  const enqueueSpeech = useCallback((text: string) => {
    const speaker = speakerRef.current;
    if (!speaker || !text.trim()) return;
    // Skip sentences queued before the session ended, so the interviewer does
    // not keep talking after "End interview".
    speakChainRef.current = speakChainRef.current
      .then(() => (speakerRef.current === speaker ? speaker.speak(text) : undefined))
      .catch(() => {});
  }, []);

  const startListening = useCallback(() => {
    if (!sessionActiveRef.current || !recognizerRef.current) return;
    pendingUserRef.current = '';
    interimUserRef.current = '';
    lastActivityTimeRef.current = Date.now();
    micWantedRef.current = true;
    recognizerRef.current.start();
    // `isListening` is not set here: it follows the engine's onStateChange so
    // the UI cannot claim to be listening while the microphone is actually shut.
  }, []);

  const stopListening = useCallback(() => {
    micWantedRef.current = false;
    interimUserRef.current = '';
    recognizerRef.current?.stop();
    if (silenceTimerRef.current !== null) {
      clearTimeout(silenceTimerRef.current);
      silenceTimerRef.current = null;
    }
  }, []);

  // ---------------------------------------------------------------- LLM turn

  type TurnInput =
    | { kind: 'begin' }
    | { kind: 'answer'; text: string }
    | { kind: 'nudge' }
    | { kind: 'wrapup' };

  const buildRequestMessages = useCallback(
    (input: TurnInput): ChatMessage[] => {
      const minutesLeft = Math.max(0, Math.round(timeLeftRef.current / 60000));
      const conversation = messagesRef.current.slice(-CONTEXT_WINDOW);

      const directive =
        input.kind === 'begin'
          ? `Begin the interview now: introduce yourself by name as ${INTERVIEWER_NAME}, greet the candidate briefly by their name, say in one sentence what the session covers, then ask your first question.`
          : input.kind === 'nudge'
            ? 'The candidate has been quiet for a while. Check in briefly, offer a small hint or rephrase the question, then ask again.'
            : input.kind === 'wrapup'
              ? 'Time is nearly up. Ask one final short question.'
              : `The candidate has answered. Respond briefly, then ask the next question. Minutes remaining: ${minutesLeft}.`;

      return [
        {
          role: 'system',
          content: [
            SYSTEM_INSTRUCTION.trim(),
            VOICE_MODE_RULES.trim(),
            `YOUR NAME: ${INTERVIEWER_NAME}. Introduce yourself by this name at the start, and never use any other name for yourself.`,
            `CANDIDATE NAME: ${config.candidate.fullName}`,
            `TRACK: ${config.topic}`,
            `TRACK DIFFICULTY: ${config.difficulty}`,
            `EXPERIENCE LEVEL: ${config.experienceLevel}`,
            `FOCUS AREAS: ${config.subTopics.join(', ') || 'General'}`,
            `MINUTES REMAINING: ${minutesLeft}`,
          ].join('\n\n'),
        },
        ...conversation,
        { role: 'user', content: `[DIRECTOR] ${directive}` },
      ];
    },
    [config.topic, config.experienceLevel, config.difficulty, config.subTopics, config.candidate.fullName],
  );

  const runAssistantTurn = useCallback(
    async (input: TurnInput) => {
      if (turnInFlightRef.current) return;
      if (input.kind !== 'begin' && !sessionActiveRef.current) return;

      turnInFlightRef.current = true;
      setIsThinking(true);
      stopListening();

      // Record the candidate turn before asking for the next question.
      if (input.kind === 'answer') {
        messagesRef.current.push({ role: 'user', content: input.text });
        appendHistory({ role: 'user', text: input.text, timestamp: Date.now() });
        void evaluateAnswer(currentQuestionRef.current, input.text);
      }

      const controller = new AbortController();
      abortRef.current = controller;

      let spoken = '';
      let buffer = '';
      let assistantText = '';
      let streamFailed: string | null = null;

      try {
        assistantText = await streamChat(
          buildRequestMessages(input),
          (delta) => {
            buffer += delta;
            const visible = stripReasoning(buffer);
            setCurrentTranscription({ user: '', interviewer: visible.trim() });

            // Speak sentence-by-sentence so the candidate hears audio early.
            const remainder = visible.slice(spoken.length);
            const lastBreak = Math.max(
              remainder.lastIndexOf('. '),
              remainder.lastIndexOf('? '),
              remainder.lastIndexOf('! '),
              remainder.lastIndexOf('\n'),
            );
            if (lastBreak > 40) {
              const sentence = remainder.slice(0, lastBreak + 1).trim();
              spoken += remainder.slice(0, lastBreak + 1);
              setIsInterviewerSpeaking(true);
              enqueueSpeech(sentence);
            }
          },
          {
            signal: controller.signal,
            maxTokens: 300,
            // Groq's LPU returns a full turn in ~0.4-0.8s, which is what makes
            // spoken turn-taking feel natural. NVIDIA took 2-16s for the same
            // call, so it is only used as a fallback.
            provider: 'groq',
            temperature: 0.7,
            topP: 0.95,
            // Deep reasoning adds dead air mid-conversation. Off here; the final
            // report turns it on where the latency is hidden by a spinner.
            enableThinking: false,
          },
        );
      } catch (err: any) {
        streamFailed = controller.signal.aborted ? 'aborted' : err?.message || 'Unknown inference error';
      }

      setIsThinking(false);

      // A failed turn must still release the microphone and clear the speaking
      // flag. Leaving `isInterviewerSpeaking` true (which happens as soon as one
      // sentence has been queued) previously froze the interview mid-session:
      // the status stayed on "Interviewer is speaking", the Done button stayed
      // disabled, and the idle nudge could never fire because it requires
      // `!isInterviewerSpeaking`.
      if (streamFailed) {
        setCurrentTranscription({ user: '', interviewer: '' });
        // Let already-queued audio finish rather than cutting it off mid-word.
        await speakChainRef.current.catch(() => {});
        setIsInterviewerSpeaking(false);
        turnInFlightRef.current = false;

        if (streamFailed !== 'aborted') {
          if (input.kind === 'begin') {
            setConnectionError(streamFailed);
            setIsConnecting(false);
            setIsPreflight(true);
            return;
          }
          appendHistory({
            role: 'interviewer',
            text: `[Connection issue: ${streamFailed}]`,
            timestamp: Date.now(),
          });
        }

        // Reopen the mic on every recoverable path, aborts included, so the
        // candidate is never left with a dead microphone.
        if (sessionActiveRef.current && !finishedRef.current) {
          lastActivityTimeRef.current = Date.now();
          startListening();
        }
        return;
      }

      // `stripped` is the exact string the sentence-chunker measured against, so
      // slicing by `spoken.length` cannot drop or duplicate words.
      const stripped = stripReasoning(assistantText);
      const finalText = stripped.trim();
      setCurrentTranscription({ user: '', interviewer: '' });

      if (finalText) {
        // Flush whatever was not covered by sentence-level chunks.
        const tail = stripped.slice(spoken.length).trim();
        if (tail) {
          setIsInterviewerSpeaking(true);
          enqueueSpeech(tail);
        }

        messagesRef.current.push({ role: 'assistant', content: finalText });
        currentQuestionRef.current = finalText;
        appendHistory({ role: 'interviewer', text: finalText, timestamp: Date.now() });
      }

      if (input.kind === 'begin') {
        setIsConnecting(false);
        setIsPreflight(false);
        sessionActiveRef.current = true;
      }

      // Wait for playback to finish before re-opening the mic (avoids the
      // interviewer's own voice being transcribed as the candidate).
      await speakChainRef.current;
      setIsInterviewerSpeaking(false);
      turnInFlightRef.current = false;

      if (sessionActiveRef.current && !finishedRef.current) {
        lastActivityTimeRef.current = Date.now();
        startListening();
      }
    },
    [appendHistory, buildRequestMessages, enqueueSpeech, evaluateAnswer, startListening, stopListening],
  );

  /** Latest turn runner, for the timer loop that outlives the render it was made in. */
  const runTurnRef = useRef<typeof runAssistantTurn | null>(null);
  runTurnRef.current = runAssistantTurn;

  // ------------------------------------------------------------ turn submission

  const submitPendingAnswer = useCallback(() => {
    // A turn is already running: keep the words rather than dropping them.
    if (turnInFlightRef.current) return;
    if (silenceTimerRef.current !== null) {
      clearTimeout(silenceTimerRef.current);
      silenceTimerRef.current = null;
    }
    // Include a phrase the engine had not finalised yet, so an answer cut off
    // by a recogniser restart is still submitted instead of hanging.
    const text = `${pendingUserRef.current} ${interimUserRef.current}`.trim();
    pendingUserRef.current = '';
    interimUserRef.current = '';
    setCurrentTranscription({ user: '', interviewer: '' });
    if (!text) return;
    void runAssistantTurn({ kind: 'answer', text });
  }, [runAssistantTurn]);

  const scheduleSubmit = useCallback(
    (delay: number) => {
      if (silenceTimerRef.current !== null) clearTimeout(silenceTimerRef.current);
      silenceTimerRef.current = window.setTimeout(() => {
        silenceTimerRef.current = null;
        submitPendingAnswer();
      }, delay);
    },
    [submitPendingAnswer],
  );

  // ------------------------------------------------------------ start session

  const beginSession = useCallback(async () => {
    if (!mediaStreamRef.current) {
      setConnectionError('No microphone stream available. Grant permission and reload.');
      return;
    }

    setConnectionError(null);
    setIsConnecting(true);
    finishedRef.current = false;
    historyRef.current = [];
    setHistory([]);
    messagesRef.current = [];
    nudgeSentAtRef.current = 0;
    interviewStartTimeRef.current = Date.now();

    // Output audio must be unlocked from within the click handler chain.
    // Speech events are forwarded to the avatar so its mouth tracks real audio.
    speakerRef.current = createSpeaker({
      onChunkStart: (text) => avatarRef.current?.chunkStarted(text),
      onBoundary: (charIndex, charLength, text) => avatarRef.current?.wordBoundary(charIndex, charLength, text),
      onChunkEnd: () => avatarRef.current?.chunkEnded(),
    });
    speakerRef.current.unlock();
    speakChainRef.current = Promise.resolve();

    // Mic level meter for the input indicator.
    try {
      const ctx = new (window.AudioContext || (window as any).webkitAudioContext)();
      audioContextRef.current = ctx;
      const source = ctx.createMediaStreamSource(mediaStreamRef.current);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 64;
      source.connect(analyser);
      analyserRef.current = analyser;

      const data = new Uint8Array(analyser.frequencyBinCount);
      let lastLevelAt = 0;
      const tick = () => {
        if (!analyserRef.current) return;
        const now = performance.now();
        // ~20 updates a second is smooth for the meter without re-rendering
        // the whole room on every frame.
        if (now - lastLevelAt > 50) {
          lastLevelAt = now;
          analyserRef.current.getByteFrequencyData(data);
          const level = data.reduce((a, b) => a + b, 0) / data.length;
          setUserAudioLevel(Math.round(level));
        }
        levelRafRef.current = requestAnimationFrame(tick);
      };
      tick();
    } catch (err) {
      console.warn('Audio level meter unavailable:', err);
    }

    // Speech-to-text.
    recognizerRef.current = createRecognizer({
      onStateChange: (listening) => {
        setIsListening(listening);
        if (listening) micHealthyAtRef.current = Date.now();
      },
      // Speech is only accepted while the mic is meant to be open. Anything
      // heard while the interviewer is thinking or talking is either a late
      // result from the last answer or the interviewer's own voice, and used
      // to start a second, overlapping turn.
      onInterim: (text) => {
        if (!micWantedRef.current || turnInFlightRef.current) return;
        lastActivityTimeRef.current = Date.now();
        interimUserRef.current = text;
        setCurrentTranscription({ user: `${pendingUserRef.current} ${text}`.trim(), interviewer: '' });
        // Keep pushing the deadline out while the candidate is mid-sentence.
        // Also covers a phrase the engine never finalises.
        scheduleSubmit(TURN_SILENCE_MS + 1200);
      },
      onFinal: (text) => {
        if (!micWantedRef.current || turnInFlightRef.current) return;
        lastActivityTimeRef.current = Date.now();
        interimUserRef.current = '';
        pendingUserRef.current = `${pendingUserRef.current} ${text}`.trim();
        setCurrentTranscription({ user: pendingUserRef.current, interviewer: '' });
        scheduleSubmit(TURN_SILENCE_MS);
      },
      onError: (message, fatal) => {
        if (fatal) {
          setConnectionError(message);
          setIsListening(false);
        } else {
          console.warn(message);
        }
      },
    });

    sessionActiveRef.current = true;
    await runAssistantTurn({ kind: 'begin' });
  }, [runAssistantTurn, scheduleSubmit]);

  const formatTime = (ms: number) => {
    const totalSecs = Math.floor(ms / 1000);
    const mins = Math.floor(totalSecs / 60);
    const secs = totalSecs % 60;
    return `${mins}:${secs.toString().padStart(2, '0')}`;
  };

  const status = isThinking
    ? { label: 'Thinking', tone: 'bg-amber-500', text: 'text-amber-700 dark:text-amber-400' }
    : isInterviewerSpeaking
      ? { label: 'Speaking', tone: 'bg-brand-500', text: 'text-brand-700 dark:text-brand-400' }
      : isListening
        ? { label: 'Listening', tone: 'bg-emerald-500', text: 'text-emerald-700 dark:text-emerald-400' }
        : { label: 'Paused', tone: 'bg-subtle', text: 'text-muted' };

  const lowTime = timeLeft < 180000;
  const elapsedPct = ((INTERVIEW_DURATION_MS - timeLeft) / INTERVIEW_DURATION_MS) * 100;

  const avatarState: InterviewerState = isInterviewerSpeaking
    ? 'speaking'
    : isThinking
      ? 'thinking'
      : isListening
        ? 'listening'
        : 'idle';

  const answersGiven = history.filter((h) => h.role === 'user').length;
  const latestQuestion =
    currentTranscription.interviewer || [...history].reverse().find((h) => h.role === 'interviewer')?.text || '';

  /**
   * Which focus areas have come up so far. A keyword match on the transcript is
   * approximate, but it gives the candidate a useful sense of coverage without
   * spending a model call on it.
   */
  const coverage = useMemo(() => {
    const transcript = history.map((h) => h.text).join(' ').toLowerCase();
    return config.subTopics.map((topic) => {
      const words = topic.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 3);
      const hit = words.length > 0 && words.some((w) => transcript.includes(w));
      return { topic, covered: hit };
    });
  }, [history, config.subTopics]);

  const coveredCount = coverage.filter((c) => c.covered).length;

  // ------------------------------------------------------------------ preflight

  if (isPreflight || connectionError) {
    return (
      <div className="min-h-screen bg-canvas flex flex-col">
        <header className="border-b border-line bg-surface/85 backdrop-blur-xl">
          <div className="max-w-3xl mx-auto px-6 h-14 flex items-center justify-between">
            <span className="text-sm font-semibold text-ink">Interview setup</span>
            <ThemeToggle />
          </div>
        </header>

        <div className="flex-1 grid place-items-center px-6 py-10">
          <div className="card card-raised card-lit max-w-2xl w-full overflow-hidden animate-scale-in">
            <div className="p-7 pb-0">
              <span className="badge badge-brand mb-3">Ready to begin</span>
              <h1 className="text-xl font-semibold text-ink">Sound and camera check</h1>
              <p className="text-sm text-muted mt-2 leading-relaxed">
                A {Math.round(INTERVIEW_DURATION_MS / 60000)}-minute spoken interview on{' '}
                <span className="font-medium text-ink">{config.topic}</span> at{' '}
                <span className="font-medium text-ink">{config.experienceLevel}</span> level, difficulty{' '}
                <span className="font-medium text-ink">{config.difficulty}</span>.
              </p>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-5 p-7">
              <div>
                <div className="flex items-center justify-between mb-2">
                  <span className="label mb-0">Camera</span>
                  <span className={`badge ${cameraReady ? 'badge-good' : ''}`}>
                    {cameraReady ? 'Connected' : 'Not detected'}
                  </span>
                </div>
                <div className="relative rounded-xl overflow-hidden bg-slate-900 aspect-video ring-1 ring-line">
                  <video ref={attachVideo} autoPlay muted playsInline className="w-full h-full object-cover scale-x-[-1]" />
                  {!cameraReady && (
                    <div className="absolute inset-0 grid place-items-center px-4">
                      <p className="text-xs text-slate-400 text-center">
                        Optional. The interview assesses your voice only.
                      </p>
                    </div>
                  )}
                </div>
              </div>

              <div>
                <div className="flex items-center justify-between mb-2">
                  <span className="label mb-0">Microphone</span>
                  <span className="badge">Required</span>
                </div>
                <div className="rounded-xl border border-line bg-canvas p-4">
                  <MicMeter analyser={analyserRef} active={false} bars={22} />
                  <p className="hint mt-3">Levels appear here once the interview starts.</p>
                </div>
                <ul className="mt-4 space-y-2">
                  {[
                    'Use headphones to avoid echo.',
                    'Pause when you finish an answer.',
                    'Your camera never leaves the device.',
                  ].map((t) => (
                    <li key={t} className="flex gap-2 text-xs text-muted leading-relaxed">
                      <svg className="w-3.5 h-3.5 text-brand-500 shrink-0 mt-0.5" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true">
                        <path fillRule="evenodd" d="M16.7 5.3a1 1 0 010 1.4l-7.5 7.5a1 1 0 01-1.4 0L3.3 9.7a1 1 0 011.4-1.4l3.3 3.29 6.8-6.79a1 1 0 011.4 0z" clipRule="evenodd" />
                      </svg>
                      {t}
                    </li>
                  ))}
                </ul>
              </div>
            </div>

            {!sttSupported && (
              <div className="mx-7 mb-5 rounded-xl border border-red-300/60 dark:border-red-500/30 bg-red-50 dark:bg-red-500/10 px-4 py-3">
                <p className="text-sm font-medium text-red-800 dark:text-red-300">This browser cannot run the interview.</p>
                <p className="text-sm text-red-700 dark:text-red-400 mt-1 leading-relaxed">
                  The interview is spoken and this browser has no speech recognition. Please use Chrome, Edge or Safari.
                </p>
              </div>
            )}

            {connectionError && (
              <div className="mx-7 mb-5 rounded-xl border border-red-300/60 dark:border-red-500/30 bg-red-50 dark:bg-red-500/10 px-4 py-3">
                <p className="text-sm text-red-800 dark:text-red-300 break-words">{connectionError}</p>
              </div>
            )}

            <div className="flex items-center gap-2 px-7 py-5 border-t border-line bg-canvas/50">
              <button onClick={() => void beginSession()} disabled={isConnecting || !sttSupported} className="btn btn-primary btn-lg">
                {isConnecting ? 'Connecting…' : `Begin interview`}
              </button>
              <button onClick={onAbort} className="btn btn-ghost">Back</button>
              <span className="hint ml-auto hidden sm:block">{INTERVIEWER_NAME} will speak first</span>
            </div>
          </div>
        </div>
      </div>
    );
  }

  // ------------------------------------------------------------------ live room

  return (
    <div className="h-screen flex flex-col bg-canvas overflow-hidden">
      {/* Command bar */}
      <header className="shrink-0 border-b border-line bg-surface/90 backdrop-blur-xl">
        <div className="max-w-[100rem] mx-auto px-5 h-16 flex items-center gap-4">
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2">
              <h1 className="text-sm font-semibold text-ink truncate">{config.topic}</h1>
              <span className="badge hidden md:inline-flex">{config.difficulty}</span>
            </div>
            <p className="text-xs text-muted truncate mt-0.5">
              {config.candidate.fullName} · {config.experienceLevel}
            </p>
          </div>

          <div className={`hidden sm:flex items-center gap-2 px-2.5 py-1.5 rounded-lg border border-line bg-canvas ${status.text}`} aria-live="polite">
            <span className={`pulse-dot ${status.tone}`} />
            <span className="text-xs font-semibold">{status.label}</span>
          </div>

          <div className="hidden lg:flex items-center gap-5 px-5 border-x border-line h-16">
            <div className="text-center">
              <div className="text-sm font-semibold text-ink tabular">{answersGiven}</div>
              <div className="text-2xs text-subtle uppercase tracking-wider">Answers</div>
            </div>
            <div className="text-center">
              <div className="text-sm font-semibold text-ink tabular">
                {averageScore || '—'}
                {averageScore > 0 && <span className="text-subtle font-normal">/100</span>}
              </div>
              <div className="text-2xs text-subtle uppercase tracking-wider">Score</div>
            </div>
          </div>

          <TimerRing remainingMs={timeLeft} totalMs={INTERVIEW_DURATION_MS} label={formatTime(timeLeft)} />

          <ThemeToggle />
          <button onClick={() => setShowEndConfirm(true)} className="btn btn-danger btn-sm">
            End
          </button>
        </div>
        <div className="h-0.5 bg-ink/8">
          <div
            className={`h-full transition-all duration-1000 ease-linear ${lowTime ? 'bg-red-500' : 'bg-brand-500'}`}
            style={{ width: `${elapsedPct}%` }}
          />
        </div>
      </header>

      <main className="flex-1 min-h-0 max-w-[100rem] w-full mx-auto px-5 py-5 grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_19rem] gap-5">
        {/* ------------------------------------------------- conversation column */}
        <div className="flex flex-col gap-5 min-h-0">
          {/* Interviewer stage */}
          <section className="card card-lit overflow-hidden shrink-0">
            <div className="flex flex-col sm:flex-row">
              <div className="relative w-full sm:w-56 h-56 shrink-0 bg-gradient-to-b from-canvas to-ink/5 dark:from-raised dark:to-black/30">
                <Interviewer ref={avatarRef} state={avatarState} audioLevel={userAudioLevel} name={INTERVIEWER_NAME} />
              </div>

              <div className="flex-1 p-6 flex flex-col justify-center gap-2.5 border-t sm:border-t-0 sm:border-l border-line min-w-0">
                <div className="flex items-center gap-2">
                  <span className="text-2xs uppercase tracking-wider font-semibold text-subtle">
                    {isThinking ? `${INTERVIEWER_NAME} is considering your answer` : `${INTERVIEWER_NAME} asks`}
                  </span>
                  {isInterviewerSpeaking && (
                    <span className="badge badge-brand">
                      <span className="pulse-dot bg-brand-500" />
                      speaking
                    </span>
                  )}
                </div>
                {isThinking && !latestQuestion ? (
                  <div className="space-y-2">
                    <div className="skeleton h-4 w-4/5 rounded" />
                    <div className="skeleton h-4 w-3/5 rounded" />
                  </div>
                ) : (
                  <p className="text-[1.0625rem] text-ink leading-relaxed">
                    {latestQuestion || 'The interview will begin shortly.'}
                  </p>
                )}
              </div>
            </div>
          </section>

          {/* Transcript */}
          <section className="card card-lit flex flex-col min-h-0 flex-1 overflow-hidden">
            <div className="shrink-0 px-5 py-3 border-b border-line flex items-center justify-between">
              <h2 className="text-sm font-semibold text-ink">Transcript</h2>
              <span className="text-xs text-subtle tabular">{history.length} turns</span>
            </div>

            <div className="flex-1 overflow-y-auto scrollable px-5 py-4 space-y-4 min-h-[8rem]">
              {history.length === 0 && !currentTranscription.interviewer && (
                <div className="h-full grid place-items-center py-8">
                  <p className="text-sm text-subtle">Waiting for the first question…</p>
                </div>
              )}

              {history.map((entry, idx) => {
                const mine = entry.role === 'user';
                return (
                  <div key={idx} className="flex gap-3 animate-fade-in">
                    <span
                      className={`shrink-0 w-7 h-7 rounded-full grid place-items-center text-2xs font-bold ${
                        mine ? 'bg-brand-600 text-white' : 'bg-ink/8 dark:bg-white/10 text-muted'
                      }`}
                      aria-hidden="true"
                    >
                      {mine ? 'You' : INTERVIEWER_NAME.slice(0, 1)}
                    </span>
                    <div className="min-w-0 flex-1">
                      <span className="text-2xs uppercase tracking-wider font-semibold text-subtle">
                        {mine ? 'You' : INTERVIEWER_NAME}
                      </span>
                      <p className="text-sm text-ink leading-relaxed mt-0.5">{entry.text}</p>
                    </div>
                  </div>
                );
              })}

              {(currentTranscription.user || currentTranscription.interviewer) && (
                <div className="flex gap-3 opacity-60">
                  <span className="shrink-0 w-7 h-7 rounded-full grid place-items-center bg-ink/5 dark:bg-white/5" aria-hidden="true">
                    <span className="w-1.5 h-1.5 rounded-full bg-subtle animate-pulse" />
                  </span>
                  <p className="text-sm text-muted italic leading-relaxed flex-1 pt-1">
                    {currentTranscription.user || currentTranscription.interviewer}
                  </p>
                </div>
              )}
              <div ref={transcriptionEndRef} />
            </div>

            {/* Turn control. Voice only: a turn submits after a pause, or now. */}
            <div className="shrink-0 border-t border-line p-4">
              {showInactivityPrompt && (
                <p className="text-xs text-amber-800 dark:text-amber-300 bg-amber-50 dark:bg-amber-500/10 border border-amber-300/60 dark:border-amber-500/30 rounded-lg px-3 py-2 mb-3 animate-fade-in">
                  Still there? Answer out loud whenever you are ready.
                </p>
              )}
              <div className="flex items-center gap-4">
                <div className="flex-1 min-w-0">
                  <MicMeter analyser={analyserRef} active={isListening} />
                  <p className="hint mt-1.5 truncate">
                    {isInterviewerSpeaking
                      ? 'Listening pauses while the interviewer speaks.'
                      : isThinking
                        ? 'Preparing the next question…'
                        : isListening
                          ? 'Speak your answer — it submits after a short pause.'
                          : 'Microphone closed.'}
                  </p>
                </div>
                <button
                  onClick={submitPendingAnswer}
                  disabled={isThinking || isInterviewerSpeaking}
                  className="btn btn-primary shrink-0"
                  title="Submit what you have said without waiting for the pause"
                >
                  Done speaking
                </button>
              </div>
            </div>
          </section>
        </div>

        {/* ------------------------------------------------------------- side rail */}
        <aside className="hidden lg:flex flex-col gap-4 min-h-0 overflow-y-auto scrollable pr-1">
          {/* Candidate camera */}
          <div className="card card-lit overflow-hidden shrink-0">
            <div className="px-4 py-2.5 border-b border-line flex items-center justify-between">
              <span className="text-xs font-semibold text-ink">You</span>
              <span className={`badge ${cameraReady ? 'badge-good' : ''}`}>{cameraReady ? 'Camera on' : 'No camera'}</span>
            </div>
            <div className="relative bg-slate-900 aspect-video">
              <video ref={attachVideo} autoPlay muted playsInline className="w-full h-full object-cover scale-x-[-1]" />
              {!cameraReady && (
                <div className="absolute inset-0 grid place-items-center gap-1.5">
                  <svg className="w-6 h-6 text-slate-600" fill="none" viewBox="0 0 24 24" stroke="currentColor" aria-hidden="true">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.6} d="M15 10l4.553-2.276A1 1 0 0121 8.618v6.764a1 1 0 01-1.447.894L15 14M5 18h8a2 2 0 002-2V8a2 2 0 00-2-2H5a2 2 0 00-2 2v8a2 2 0 002 2zM3 3l18 18" />
                  </svg>
                </div>
              )}
            </div>
          </div>

          {/* Running score */}
          <div className="card card-lit p-4 shrink-0">
            <div className="flex items-baseline justify-between">
              <span className="text-xs font-semibold text-ink">Running score</span>
              <span className="text-2xs text-subtle uppercase tracking-wider">provisional</span>
            </div>
            <div className="flex items-end gap-2 mt-1.5">
              <span className="text-3xl font-semibold text-ink tabular leading-none">{averageScore || '—'}</span>
              {averageScore > 0 && <span className="text-sm text-subtle mb-0.5">/100</span>}
            </div>
            <div className="h-1.5 rounded-full bg-ink/8 dark:bg-white/10 overflow-hidden mt-3">
              <div
                className={`h-full rounded-full transition-all duration-700 ease-out-expo ${
                  averageScore >= 70 ? 'bg-emerald-500' : averageScore >= 45 ? 'bg-amber-500' : 'bg-red-500'
                }`}
                style={{ width: `${averageScore}%` }}
              />
            </div>
            <p className="hint mt-2.5 leading-relaxed">Updated after each answer. The final report is scored separately.</p>
          </div>

          {/* Focus area coverage */}
          {coverage.length > 0 && (
            <div className="card card-lit p-4 shrink-0">
              <div className="flex items-baseline justify-between mb-3">
                <span className="text-xs font-semibold text-ink">Coverage</span>
                <span className="text-2xs text-subtle tabular">
                  {coveredCount}/{coverage.length}
                </span>
              </div>
              <ul className="space-y-2">
                {coverage.map(({ topic, covered }) => (
                  <li key={topic} className="flex items-start gap-2">
                    <span
                      className={`shrink-0 w-3.5 h-3.5 rounded-full grid place-items-center mt-0.5 ${
                        covered ? 'bg-emerald-500' : 'border border-line bg-canvas'
                      }`}
                      aria-hidden="true"
                    >
                      {covered && (
                        <svg className="w-2.5 h-2.5 text-white" viewBox="0 0 20 20" fill="currentColor">
                          <path fillRule="evenodd" d="M16.7 5.3a1 1 0 010 1.4l-7.5 7.5a1 1 0 01-1.4 0L3.3 9.7a1 1 0 011.4-1.4l3.3 3.29 6.8-6.79a1 1 0 011.4 0z" clipRule="evenodd" />
                        </svg>
                      )}
                    </span>
                    <span className={`text-xs leading-snug ${covered ? 'text-ink' : 'text-muted'}`}>{topic}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {/* Session meta */}
          <div className="card card-lit p-4 shrink-0">
            <h2 className="text-xs font-semibold text-ink mb-3">Session</h2>
            <dl className="space-y-2 text-xs">
              {[
                { k: 'Voice output', v: ttsSupported ? 'Available' : 'Unavailable' },
                { k: 'Voice input', v: sttSupported ? 'Available' : 'Unsupported' },
                { k: 'Report to', v: config.candidate.email },
              ].map((row) => (
                <div key={row.k} className="flex items-baseline justify-between gap-2">
                  <dt className="text-subtle shrink-0">{row.k}</dt>
                  <dd className="text-ink truncate" title={row.v}>{row.v}</dd>
                </div>
              ))}
            </dl>
          </div>
        </aside>
      </main>

      {/* End confirmation */}
      {showEndConfirm && (
        <div
          className="fixed inset-0 z-50 bg-slate-950/50 backdrop-blur-sm grid place-items-center px-6 animate-fade-in"
          role="dialog"
          aria-modal="true"
          aria-labelledby="end-title"
        >
          <div className="card card-raised card-lit max-w-sm w-full p-6 animate-scale-in">
            <h2 id="end-title" className="text-base font-semibold text-ink">End the interview early?</h2>
            <p className="text-sm text-muted mt-2 leading-relaxed">
              Your {answersGiven} answer{answersGiven === 1 ? '' : 's'} so far will still be assessed and a report will be
              generated.
            </p>
            <div className="flex gap-2 mt-5">
              <button onClick={endInterview} className="btn btn-primary flex-1">End and get report</button>
              <button onClick={() => setShowEndConfirm(false)} className="btn btn-secondary flex-1">Continue</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default InterviewRoom;
