import React, { useState, useEffect, useRef, useCallback } from 'react';
import { InterviewConfig, TranscriptionEntry } from '../types';
import { SYSTEM_INSTRUCTION, INTERVIEW_DURATION_MS, INTERVIEWER_NAME } from '../constants';
import Interviewer, { type InterviewerHandle, type InterviewerState } from './Interviewer';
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
      setTimeLeft(remaining);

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

      if (idle && idleMs > IDLE_NUDGE_MS && now - nudgeSentAtRef.current > IDLE_NUDGE_MS) {
        nudgeSentAtRef.current = now;
        lastActivityTimeRef.current = now;
        void runAssistantTurn({ kind: 'nudge' });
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
    speakChainRef.current = speakChainRef.current.then(() => speaker.speak(text)).catch(() => {});
  }, []);

  const startListening = useCallback(() => {
    if (!sessionActiveRef.current || !recognizerRef.current) return;
    pendingUserRef.current = '';
    lastActivityTimeRef.current = Date.now();
    micWantedRef.current = true;
    recognizerRef.current.start();
    // `isListening` is not set here: it follows the engine's onStateChange so
    // the UI cannot claim to be listening while the microphone is actually shut.
  }, []);

  const stopListening = useCallback(() => {
    micWantedRef.current = false;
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
      const minutesLeft = Math.max(0, Math.round(timeLeft / 60000));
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
    [config.topic, config.experienceLevel, config.difficulty, config.subTopics, config.candidate.fullName, timeLeft],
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

  // ------------------------------------------------------------ turn submission

  const submitPendingAnswer = useCallback(() => {
    const text = pendingUserRef.current.trim();
    pendingUserRef.current = '';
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
      const tick = () => {
        if (!analyserRef.current) return;
        analyserRef.current.getByteFrequencyData(data);
        const level = data.reduce((a, b) => a + b, 0) / data.length;
        setUserAudioLevel(level);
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
      onInterim: (text) => {
        lastActivityTimeRef.current = Date.now();
        setCurrentTranscription({ user: `${pendingUserRef.current} ${text}`.trim(), interviewer: '' });
        // Keep pushing the deadline out while the candidate is mid-sentence.
        if (pendingUserRef.current.trim()) scheduleSubmit(TURN_SILENCE_MS + 1200);
      },
      onFinal: (text) => {
        lastActivityTimeRef.current = Date.now();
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
    ? { label: 'Interviewer is thinking', dot: 'bg-amber-500' }
    : isInterviewerSpeaking
      ? { label: 'Interviewer is speaking', dot: 'bg-indigo-600' }
      : isListening
        ? { label: 'Listening', dot: 'bg-emerald-600' }
        : { label: 'Paused', dot: 'bg-slate-300' };

  const elapsedPct = ((INTERVIEW_DURATION_MS - timeLeft) / INTERVIEW_DURATION_MS) * 100;
  const lowTime = timeLeft < 180000;

  const avatarState: InterviewerState = isInterviewerSpeaking
    ? 'speaking'
    : isThinking
      ? 'thinking'
      : isListening
        ? 'listening'
        : 'idle';

  // ------------------------------------------------------------------ preflight

  if (isPreflight || connectionError) {
    return (
      <div className="min-h-screen w-full bg-slate-50 flex items-center justify-center px-6 py-10">
        <div className="card card-raised max-w-lg w-full p-8">
          <h1 className="text-lg font-semibold text-slate-900">Before we begin</h1>
          <p className="text-sm text-slate-600 mt-2 leading-relaxed">
            This is a {Math.round(INTERVIEW_DURATION_MS / 60000)}-minute spoken interview for the{' '}
            <span className="font-medium text-slate-900">{config.topic}</span> track at{' '}
            <span className="font-medium text-slate-900">{config.experienceLevel}</span> level.
          </p>

          {/* Camera check: lets the candidate confirm framing and that the
              browser actually granted access before the session starts. */}
          <div className="mt-5">
            <div className="flex items-center justify-between mb-2">
              <span className="text-xs font-medium text-slate-700">Camera check</span>
              <span className={`text-xs ${cameraReady ? 'text-emerald-700' : 'text-slate-500'}`}>
                {cameraReady ? 'Camera connected' : 'No camera detected'}
              </span>
            </div>
            <div className="relative bg-slate-900 rounded-lg overflow-hidden aspect-video max-w-xs">
              <video
                ref={attachVideo}
                autoPlay
                muted
                playsInline
                className="w-full h-full object-cover scale-x-[-1]"
              />
              {!cameraReady && (
                <div className="absolute inset-0 flex items-center justify-center px-4">
                  <p className="text-xs text-slate-400 text-center">
                    Camera unavailable. The interview will still run — only your voice is assessed.
                  </p>
                </div>
              )}
            </div>
          </div>

          <ul className="mt-5 space-y-2.5">
            {[
              'Use headphones so the interviewer\'s voice is not picked up by your microphone.',
              'Speak naturally and pause when you have finished your answer.',
              'Your camera preview stays on your device and is never uploaded.',
            ].map((item) => (
              <li key={item} className="flex gap-2.5 text-sm text-slate-700 leading-relaxed">
                <svg className="w-4 h-4 text-slate-400 mt-0.5 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" aria-hidden="true">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7" />
                </svg>
                {item}
              </li>
            ))}
          </ul>

          {!sttSupported && (
            <div className="mt-5 rounded-lg border border-red-200 bg-red-50 px-4 py-3">
              <p className="text-sm text-red-900 font-medium">This browser cannot be used for the interview.</p>
              <p className="text-sm text-red-800 mt-1 leading-relaxed">
                The interview is spoken, and this browser does not support speech recognition. Please reopen this page
                in Chrome, Edge, or Safari.
              </p>
            </div>
          )}

          {connectionError && (
            <div className="mt-5 rounded-lg border border-red-200 bg-red-50 px-4 py-3">
              <p className="text-sm text-red-900">{connectionError}</p>
            </div>
          )}

          <div className="flex items-center gap-3 mt-6">
            <button
              onClick={() => void beginSession()}
              disabled={isConnecting || !sttSupported}
              className="btn btn-primary px-5 py-2.5"
            >
              {isConnecting ? 'Connecting…' : 'Begin interview'}
            </button>
            <button onClick={onAbort} className="btn btn-quiet">
              Back
            </button>
          </div>
        </div>
      </div>
    );
  }

  // ------------------------------------------------------------------ live room

  return (
    <div className="min-h-screen w-full bg-slate-50 flex flex-col">
      {/* Top bar: identity, status, timer */}
      <header className="bg-white border-b border-slate-200 shrink-0">
        <div className="max-w-6xl mx-auto px-6 h-14 flex items-center justify-between gap-4">
          <div className="min-w-0">
            <p className="text-sm font-semibold text-slate-900 truncate">{config.topic}</p>
            <p className="text-xs text-slate-500 truncate">
              {config.candidate.fullName} &middot; {config.experienceLevel}
            </p>
          </div>

          <div className="flex items-center gap-4 shrink-0">
            <div className="hidden sm:flex items-center gap-2" aria-live="polite">
              <span className={`w-2 h-2 rounded-full ${status.dot}`} aria-hidden="true" />
              <span className="text-xs text-slate-600">{status.label}</span>
            </div>
            <div className="text-right">
              <div className={`text-sm font-semibold tabular ${lowTime ? 'text-red-700' : 'text-slate-900'}`}>
                {formatTime(timeLeft)}
              </div>
              <div className="text-[10px] text-slate-500">remaining</div>
            </div>
            <button onClick={() => setShowEndConfirm(true)} className="btn btn-danger text-xs">
              End
            </button>
          </div>
        </div>
        <div className="h-0.5 bg-slate-100">
          <div
            className={`h-full transition-all duration-500 ${lowTime ? 'bg-red-600' : 'bg-indigo-600'}`}
            style={{ width: `${elapsedPct}%` }}
          />
        </div>
      </header>

      <main className="flex-1 max-w-6xl w-full mx-auto px-6 py-6 grid grid-cols-1 lg:grid-cols-3 gap-6 min-h-0">
        <div className="lg:col-span-2 flex flex-col gap-6 min-h-0">
          {/* Interviewer stage: portrait beside the current question. The avatar
              column is square to match the SVG's 360x360 viewBox so the whole
              figure is visible without cropping. */}
          <section className="card overflow-hidden shrink-0">
            <div className="flex flex-col sm:flex-row">
              <div className="relative w-full sm:w-64 h-64 shrink-0 bg-gradient-to-b from-slate-50 to-slate-200">
                <Interviewer ref={avatarRef} state={avatarState} audioLevel={userAudioLevel} name={INTERVIEWER_NAME} />
              </div>

              <div className="flex-1 p-6 flex flex-col justify-center gap-2 border-t sm:border-t-0 sm:border-l border-slate-200 min-w-0">
                <span className="text-xs font-medium text-slate-500">
                  {isThinking ? `${INTERVIEWER_NAME} is considering your answer` : `${INTERVIEWER_NAME} asks`}
                </span>
                <p className="text-base text-slate-800 leading-relaxed">
                  {currentTranscription.interviewer ||
                    (isThinking
                      ? '…'
                      : [...history].reverse().find((h) => h.role === 'interviewer')?.text ||
                        'The interview will begin shortly.')}
                </p>
              </div>
            </div>
          </section>

          {/* Conversation */}
          <section className="card flex flex-col min-h-0 flex-1 overflow-hidden">
            <div className="px-5 py-3 border-b border-slate-200 flex items-center justify-between">
              <h2 className="text-sm font-semibold text-slate-900">Conversation</h2>
              <span className="text-xs text-slate-500">{history.length} turns</span>
            </div>

            <div className="flex-1 overflow-y-auto scrollable px-5 py-4 space-y-4 min-h-[10rem]">
              {history.length === 0 && !currentTranscription.interviewer && (
                <p className="text-sm text-slate-500 text-center py-8">Waiting for the first question…</p>
              )}

              {history.map((entry, idx) => (
                <div key={idx} className="flex gap-3">
                  <span
                    className={`text-xs font-medium w-24 shrink-0 pt-0.5 ${
                      entry.role === 'user' ? 'text-indigo-700' : 'text-slate-500'
                    }`}
                  >
                    {entry.role === 'user' ? 'You' : INTERVIEWER_NAME}
                  </span>
                  <p className="text-sm text-slate-800 leading-relaxed flex-1">{entry.text}</p>
                </div>
              ))}

              {(currentTranscription.user || currentTranscription.interviewer) && (
                <div className="flex gap-3">
                  <span className="text-xs font-medium w-24 shrink-0 pt-0.5 text-slate-400">
                    {currentTranscription.user ? 'You' : INTERVIEWER_NAME}
                  </span>
                  <p className="text-sm text-slate-500 leading-relaxed flex-1 italic">
                    {currentTranscription.user || currentTranscription.interviewer}
                  </p>
                </div>
              )}
              <div ref={transcriptionEndRef} />
            </div>

            {/* Turn control. The interview is voice-only: a turn is submitted
                automatically after a pause, or immediately via this button. */}
            <div className="border-t border-slate-200 px-5 py-3">
              {showInactivityPrompt && (
                <p className="text-xs text-amber-700 bg-amber-50 border border-amber-200 rounded-md px-3 py-2 mb-3">
                  Still there? Answer out loud when you are ready.
                </p>
              )}
              <div className="flex items-center justify-between gap-4">
                <p className="text-xs text-slate-500 leading-relaxed">
                  {isInterviewerSpeaking
                    ? 'Listen to the question — your microphone reopens automatically.'
                    : isThinking
                      ? 'Preparing the next question…'
                      : isListening
                        ? 'Speak your answer. Your turn is submitted after a short pause.'
                        : 'Microphone is closed.'}
                </p>
                <button
                  onClick={submitPendingAnswer}
                  disabled={isThinking || isInterviewerSpeaking}
                  className="btn btn-primary shrink-0"
                  title="Submit what you have said so far without waiting for the pause"
                >
                  Done speaking
                </button>
              </div>
            </div>
          </section>
        </div>

        {/* Side panel */}
        <aside className="space-y-4 min-w-0">
          {/* Candidate camera */}
          <div className="card overflow-hidden">
            <div className="px-4 py-2.5 border-b border-slate-200 flex items-center justify-between">
              <span className="text-xs font-semibold text-slate-900">You</span>
              <span className="text-[10px] text-slate-500">{cameraReady ? 'Camera on' : 'Camera off'}</span>
            </div>
            <div className="relative bg-slate-900 aspect-video">
              <video
                ref={attachVideo}
                autoPlay
                muted
                playsInline
                className="w-full h-full object-cover scale-x-[-1]"
              />
              {!cameraReady && (
                <div className="absolute inset-0 flex flex-col items-center justify-center gap-1.5">
                  <svg className="w-6 h-6 text-slate-600" fill="none" viewBox="0 0 24 24" stroke="currentColor" aria-hidden="true">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.6} d="M15 10l4.553-2.276A1 1 0 0121 8.618v6.764a1 1 0 01-1.447.894L15 14M5 18h8a2 2 0 002-2V8a2 2 0 00-2-2H5a2 2 0 00-2 2v8a2 2 0 002 2zM3 3l18 18" />
                  </svg>
                  <span className="text-[10px] text-slate-500">No camera</span>
                </div>
              )}
            </div>

            {/* Microphone input level */}
            <div className="px-4 py-3 border-t border-slate-200">
              <div className="flex items-center justify-between mb-1.5">
                <span className="text-xs text-slate-600">Microphone</span>
                <span className="text-xs text-slate-400">
                  {isListening ? 'Open' : isInterviewerSpeaking ? 'Muted while speaking' : 'Closed'}
                </span>
              </div>
              <div className="h-1.5 bg-slate-100 rounded-full overflow-hidden" aria-hidden="true">
                <div
                  className="h-full bg-emerald-500 rounded-full transition-all duration-100"
                  style={{ width: `${Math.min(100, userAudioLevel * 2)}%` }}
                />
              </div>
            </div>
          </div>

          {/* Running score */}
          <div className="card p-4">
            <div className="flex items-baseline justify-between">
              <span className="text-xs text-slate-600">Running score</span>
              <span className="text-xs text-slate-400">provisional</span>
            </div>
            <div className="flex items-baseline gap-1 mt-1">
              <span className="text-2xl font-semibold text-slate-900 tabular">{averageScore || '—'}</span>
              {averageScore > 0 && <span className="text-sm text-slate-400">/100</span>}
            </div>
            <p className="text-xs text-slate-500 mt-2 leading-relaxed">
              Updated after each answer. The final report is scored separately.
            </p>
          </div>

          {/* Session details */}
          <div className="card p-4">
            <h2 className="text-xs font-semibold text-slate-900 mb-3">Session</h2>
            <dl className="space-y-2 text-xs">
              <div className="flex justify-between gap-2">
                <dt className="text-slate-500">Voice output</dt>
                <dd className="text-slate-700">{ttsSupported ? 'Available' : 'Unavailable'}</dd>
              </div>
              <div className="flex justify-between gap-2">
                <dt className="text-slate-500">Voice input</dt>
                <dd className="text-slate-700">{sttSupported ? 'Available' : 'Unsupported'}</dd>
              </div>
              <div className="flex justify-between gap-2">
                <dt className="text-slate-500">Report sent to</dt>
                <dd className="text-slate-700 truncate max-w-[9rem]" title={config.candidate.email}>
                  {config.candidate.email}
                </dd>
              </div>
            </dl>

            {config.subTopics.length > 0 && (
              <div className="mt-4 pt-3 border-t border-slate-200">
                <p className="text-xs text-slate-500 mb-2">Focus areas</p>
                <div className="flex flex-wrap gap-1.5">
                  {config.subTopics.slice(0, 6).map((t) => (
                    <span key={t} className="badge text-[11px]">
                      {t}
                    </span>
                  ))}
                </div>
              </div>
            )}
          </div>
        </aside>
      </main>

      {/* End confirmation */}
      {showEndConfirm && (
        <div
          className="fixed inset-0 z-50 bg-slate-900/40 flex items-center justify-center px-6"
          role="dialog"
          aria-modal="true"
          aria-labelledby="end-title"
        >
          <div className="card card-raised max-w-sm w-full p-6">
            <h2 id="end-title" className="text-base font-semibold text-slate-900">
              End the interview early?
            </h2>
            <p className="text-sm text-slate-600 mt-2 leading-relaxed">
              Your answers so far will still be assessed and a report will be generated.
            </p>
            <div className="flex gap-2 mt-5">
              <button onClick={endInterview} className="btn btn-primary flex-1">
                End and get report
              </button>
              <button onClick={() => setShowEndConfirm(false)} className="btn btn-secondary flex-1">
                Continue
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default InterviewRoom;
