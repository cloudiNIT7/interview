/**
 * Thin wrappers over the browser Web Speech API.
 *
 * These replace the Gemini Live bidirectional audio stream:
 *  - SpeechRecognition  -> candidate speech to text (free, on-device/vendor)
 *  - SpeechSynthesis    -> interviewer voice
 *
 * Support note: SpeechRecognition ships in Chrome, Edge and Safari. Firefox
 * does not implement it; callers should fall back to typed input.
 */

type SpeechRecognitionCtor = new () => any;

function getRecognitionCtor(): SpeechRecognitionCtor | null {
  if (typeof window === 'undefined') return null;
  const w = window as any;
  return w.SpeechRecognition || w.webkitSpeechRecognition || null;
}

export function isSpeechRecognitionSupported(): boolean {
  return getRecognitionCtor() !== null;
}

export function isSpeechSynthesisSupported(): boolean {
  return typeof window !== 'undefined' && 'speechSynthesis' in window;
}

export interface RecognizerHandlers {
  /** Fired continuously with the in-progress phrase. */
  onInterim?: (text: string) => void;
  /** Fired when a phrase is finalised. */
  onFinal?: (text: string) => void;
  /** Any detectable voice activity (used to reset inactivity timers). */
  onActivity?: () => void;
  /** `fatal` means recognition cannot recover (e.g. permission denied). */
  onError?: (message: string, fatal: boolean) => void;
  /**
   * Fired when the engine actually starts or stops. The UI must follow this
   * rather than assume `start()` worked, otherwise it can claim to be
   * listening while the microphone is shut.
   */
  onStateChange?: (listening: boolean) => void;
}

export interface Recognizer {
  start(): void;
  /** Stops listening but keeps the instance reusable. */
  stop(): void;
  destroy(): void;
  /** True only when the engine has actually started. */
  readonly listening: boolean;
  /** True when listening is wanted, whether or not the engine has started yet. */
  readonly wanted: boolean;
}

/** How often to check that a wanted recognition session is actually running. */
const WATCHDOG_INTERVAL_MS = 1500;
/**
 * A session that has been "running" this long without any event is treated as
 * hung. Chrome's speech service can stall after a network blip: `onstart` has
 * fired, but no results, errors or `onend` ever arrive, so the mic looks open
 * while nothing is being heard.
 */
const HUNG_SESSION_MS = 20000;

/**
 * Continuous recognizer that transparently restarts itself.
 *
 * Chrome ends sessions on its own after a stretch of silence, and its speech
 * service can also drop out mid-session during a long interview. A watchdog
 * therefore re-checks that a wanted session is actually running, which recovers
 * from a lost `onend`, a swallowed restart timer, or a stalled engine.
 */
export function createRecognizer(handlers: RecognizerHandlers, lang = 'en-US'): Recognizer {
  const Ctor = getRecognitionCtor();
  if (!Ctor) {
    return {
      start() {
        handlers.onError?.('Speech recognition is not supported in this browser.', true);
      },
      stop() {},
      destroy() {},
      get listening() {
        return false;
      },
      get wanted() {
        return false;
      },
    };
  }

  const recognition = new Ctor();
  recognition.continuous = true;
  recognition.interimResults = true;
  recognition.lang = lang;
  recognition.maxAlternatives = 1;

  let desired = false;
  /** The engine has fired `onstart` and not yet fired `onend`. */
  let running = false;
  /** `start()` has been called but `onstart` has not arrived yet. */
  let starting = false;
  let restartTimer: number | null = null;
  let watchdogTimer: number | null = null;
  let destroyed = false;
  let consecutiveFailures = 0;
  /** Last time the engine reported anything, for hung-session detection. */
  let lastEventAt = 0;
  /** Result indices already delivered as final in this engine session. */
  let emittedFinals = new Set<number>();
  /** Last final delivered in this engine session, for duplicate suppression. */
  let lastFinal = '';
  /** In-progress phrase that the engine has not finalised yet. */
  let pendingInterim = '';

  const notify = () => handlers.onStateChange?.(running);

  const clearRestart = () => {
    if (restartTimer !== null) {
      clearTimeout(restartTimer);
      restartTimer = null;
    }
  };

  const tryStart = () => {
    if (destroyed || !desired || running || starting) return;
    starting = true;
    try {
      recognition.start();
    } catch {
      // InvalidStateError: the engine still believes it is running. Force it
      // into a known state and retry with a small backoff.
      starting = false;
      try {
        recognition.abort();
      } catch {
        /* already stopped */
      }
      consecutiveFailures += 1;
      scheduleRestart(Math.min(2000, 200 * consecutiveFailures));
    }
  };

  const scheduleRestart = (delay: number) => {
    clearRestart();
    restartTimer = window.setTimeout(() => {
      restartTimer = null;
      tryStart();
    }, delay);
  };

  const deliverFinal = (raw: string) => {
    let text = raw.trim();
    if (!text || text === lastFinal) return;
    // Android Chrome repeats the whole utterance so far in each new final
    // ("I worked", "I worked on React"); keep only the new words.
    if (lastFinal && text.toLowerCase().startsWith(lastFinal.toLowerCase())) {
      text = text.slice(lastFinal.length).trim();
      lastFinal = raw.trim();
      if (!text) return;
    } else {
      lastFinal = text;
    }
    handlers.onFinal?.(text);
  };

  /** A phrase the engine never finalised is still the candidate's words. */
  const flushInterim = () => {
    const text = pendingInterim;
    pendingInterim = '';
    if (text && desired && !destroyed) deliverFinal(text);
  };

  // Self-healing: if listening is wanted but nothing is running, restart it.
  watchdogTimer = window.setInterval(() => {
    if (destroyed || !desired) return;
    if (!running && !starting && restartTimer === null) {
      tryStart();
    } else if (running && Date.now() - lastEventAt > HUNG_SESSION_MS) {
      // Hung session: abort so `onend` fires and the normal restart runs.
      lastEventAt = Date.now();
      try {
        recognition.abort();
      } catch {
        /* already stopped */
      }
    }
  }, WATCHDOG_INTERVAL_MS);

  recognition.onstart = () => {
    starting = false;
    running = true;
    consecutiveFailures = 0;
    lastEventAt = Date.now();
    emittedFinals = new Set();
    lastFinal = '';
    pendingInterim = '';
    notify();
  };

  recognition.onresult = (event: any) => {
    lastEventAt = Date.now();
    // Results that arrive after listening was switched off belong to a turn
    // that has already been submitted (or to the interviewer's own voice).
    if (!desired) return;

    let interim = '';
    for (let i = event.resultIndex; i < event.results.length; i++) {
      const result = event.results[i];
      const transcript: string = result[0]?.transcript ?? '';
      if (!transcript) continue;

      handlers.onActivity?.();

      if (result.isFinal) {
        if (emittedFinals.has(i)) continue;
        emittedFinals.add(i);
        deliverFinal(transcript);
      } else {
        interim += transcript;
      }
    }
    pendingInterim = interim.trim();
    if (pendingInterim) handlers.onInterim?.(pendingInterim);
  };

  recognition.onspeechstart = () => {
    lastEventAt = Date.now();
    handlers.onActivity?.();
  };
  recognition.onaudiostart = () => {
    lastEventAt = Date.now();
  };

  recognition.onerror = (event: any) => {
    lastEventAt = Date.now();
    const code = event?.error ?? 'unknown';
    // `no-speech` and `aborted` are routine during pauses and TTS turns.
    if (code === 'no-speech' || code === 'aborted') return;

    const fatal = code === 'not-allowed' || code === 'service-not-allowed';
    const message = fatal
      ? 'Microphone access was blocked. Allow mic permission to continue.'
      : `Speech recognition issue: ${code}`;
    handlers.onError?.(message, fatal);
    if (fatal) {
      desired = false;
      notify();
    }
  };

  recognition.onend = () => {
    flushInterim();
    starting = false;
    running = false;
    notify();
    // Restart promptly: this gap is dead air where the candidate's speech is
    // not captured, so keep it short.
    if (desired && !destroyed) scheduleRestart(90);
  };

  return {
    start() {
      desired = true;
      clearRestart();
      tryStart();
    },
    stop() {
      desired = false;
      pendingInterim = '';
      clearRestart();
      // Reflect the stop immediately rather than waiting for `onend`, which
      // never fires if the engine was not actually running.
      starting = false;
      if (running) {
        running = false;
        notify();
      }
      // abort() rather than stop(): stop() lets the engine deliver a last
      // result after the turn has been handed to the interviewer, which then
      // reappears as a duplicate answer.
      try {
        recognition.abort();
      } catch {
        /* not running */
      }
    },
    destroy() {
      destroyed = true;
      desired = false;
      starting = false;
      clearRestart();
      if (watchdogTimer !== null) {
        clearInterval(watchdogTimer);
        watchdogTimer = null;
      }
      if (running) {
        running = false;
        notify();
      }
      recognition.onstart = null;
      recognition.onresult = null;
      recognition.onerror = null;
      recognition.onend = null;
      recognition.onspeechstart = null;
      recognition.onaudiostart = null;
      try {
        recognition.abort();
      } catch {
        /* already stopped */
      }
    },
    get listening() {
      return running;
    },
    get wanted() {
      return desired;
    },
  };
}

export interface Speaker {
  /** Speaks `text`, resolving once playback finishes (or is cancelled). */
  speak(text: string): Promise<void>;
  cancel(): void;
  /** Call from a user gesture so mobile browsers unlock audio output. */
  unlock(): void;
  readonly speaking: boolean;
}

/**
 * Playback events used to drive avatar lip sync. `onBoundary` comes from the
 * native `SpeechSynthesisUtterance.onboundary` event, so mouth movement is tied
 * to real speech timing rather than a guess.
 *
 * Chrome and Edge fire boundary events reliably; Safari is inconsistent, so
 * consumers must degrade gracefully when they never arrive.
 */
export interface SpeakerEvents {
  /** A chunk of speech has started. `text` is the exact chunk being spoken. */
  onChunkStart?: (text: string) => void;
  /** A word boundary was reached inside the current chunk. */
  onBoundary?: (charIndex: number, charLength: number, text: string) => void;
  /** The current chunk finished (or was cancelled). */
  onChunkEnd?: () => void;
}

/** Chrome truncates very long utterances, so text is chunked at ~180 chars. */
function chunkForSpeech(text: string, limit = 180): string[] {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (!clean) return [];
  if (clean.length <= limit) return [clean];

  const sentences = clean.match(/[^.!?]+[.!?]*\s*/g) ?? [clean];
  const chunks: string[] = [];
  let current = '';

  for (const sentence of sentences) {
    if (current.length + sentence.length <= limit) {
      current += sentence;
      continue;
    }
    if (current.trim()) chunks.push(current.trim());

    if (sentence.length <= limit) {
      current = sentence;
    } else {
      // Hard-split an over-long sentence on word boundaries.
      let rest = sentence.trim();
      while (rest.length > limit) {
        let cut = rest.lastIndexOf(' ', limit);
        if (cut <= 0) cut = limit;
        chunks.push(rest.slice(0, cut).trim());
        rest = rest.slice(cut).trim();
      }
      current = rest;
    }
  }

  if (current.trim()) chunks.push(current.trim());
  return chunks;
}

/**
 * Chooses a voice for the interviewer. Female voices are preferred so the audio
 * matches the on-screen avatar; the list is ordered by subjective quality across
 * Chrome, Edge, Safari and Windows.
 */
function pickVoice(voices: SpeechSynthesisVoice[]): SpeechSynthesisVoice | null {
  if (voices.length === 0) return null;
  const english = voices.filter((v) => v.lang?.toLowerCase().startsWith('en'));
  const pool = english.length > 0 ? english : voices;

  const preferred = [
    'Google UK English Female',
    'Microsoft Aria Online (Natural) - English (United States)',
    'Microsoft Jenny Online (Natural) - English (United States)',
    'Microsoft Sonia Online (Natural) - English (United Kingdom)',
    'Samantha',
    'Karen',
    'Tessa',
    'Moira',
    'Fiona',
    'Google US English',
  ];

  for (const name of preferred) {
    const match = pool.find((v) => v.name === name);
    if (match) return match;
  }

  // Fall back to anything that self-identifies as female, then a natural voice.
  const female = pool.find((v) => /female|aria|jenny|sonia|samantha|karen|tessa|moira|fiona|zira|susan/i.test(v.name));
  if (female) return female;

  const natural = pool.find((v) => /natural|neural|premium|enhanced/i.test(v.name));
  return natural ?? pool[0];
}

export function createSpeaker(events: SpeakerEvents = {}): Speaker {
  if (!isSpeechSynthesisSupported()) {
    return {
      async speak() {},
      cancel() {},
      unlock() {},
      get speaking() {
        return false;
      },
    };
  }

  const synth = window.speechSynthesis;
  let voice: SpeechSynthesisVoice | null = null;
  let active = false;
  /** Bumped by cancel(), so speech queued before it never plays. */
  let generation = 0;
  /**
   * Chrome garbage-collects an utterance nothing references, and its `onend`
   * is then never fired, which used to stall the interview for up to 20s per
   * chunk. Holding the live utterances here keeps their events alive.
   */
  const live = new Set<SpeechSynthesisUtterance>();

  const loadVoice = () => {
    voice = pickVoice(synth.getVoices());
  };
  loadVoice();
  // Voices populate asynchronously in Chrome.
  synth.addEventListener?.('voiceschanged', loadVoice);

  const speakChunk = (chunk: string) =>
    new Promise<void>((resolve) => {
      const utterance = new SpeechSynthesisUtterance(chunk);
      if (!voice) loadVoice();
      if (voice) {
        utterance.voice = voice;
        utterance.lang = voice.lang;
      }
      utterance.rate = 1.02;
      utterance.pitch = 1;
      utterance.volume = 1;

      let settled = false;
      let started = false;
      let quietPolls = 0;
      const startedAt = Date.now();
      // ~70ms per character is well beyond real speech at this rate.
      const hardLimit = 4000 + chunk.length * 70;

      const finish = () => {
        if (settled) return;
        settled = true;
        window.clearInterval(poll);
        live.delete(utterance);
        events.onChunkEnd?.();
        resolve();
      };

      utterance.onstart = () => {
        started = true;
        events.onChunkStart?.(chunk);
      };
      utterance.onboundary = (e: SpeechSynthesisEvent) => {
        started = true;
        events.onBoundary?.(e.charIndex ?? 0, (e as any).charLength ?? 0, chunk);
      };
      utterance.onend = finish;
      utterance.onerror = finish;

      // Safety net for an engine that drops or forgets the utterance. Rather
      // than one long fixed timeout, watch the engine itself:
      //  - Chrome pauses itself on long speech or a backgrounded tab; resume().
      //  - Never started within a few seconds: skip this chunk.
      //  - Started, and the engine has gone quiet: `onend` was lost, move on.
      const poll = window.setInterval(() => {
        const elapsed = Date.now() - startedAt;
        if (synth.paused) synth.resume();
        if (!started && synth.speaking) started = true;

        if (!started) {
          if (elapsed > 4000) {
            synth.cancel();
            finish();
          }
          return;
        }
        quietPolls = synth.speaking || synth.pending ? 0 : quietPolls + 1;
        if (quietPolls >= 2 || elapsed > hardLimit) {
          if (synth.speaking && !synth.pending) synth.cancel();
          finish();
        }
      }, 250);

      live.add(utterance);
      // A paused engine queues silently forever; make sure it is running.
      if (synth.paused) synth.resume();
      synth.speak(utterance);
    });

  return {
    async speak(text: string) {
      const chunks = chunkForSpeech(text);
      if (chunks.length === 0) return;

      const gen = generation;
      active = true;
      try {
        for (const chunk of chunks) {
          if (gen !== generation) break;
          await speakChunk(chunk);
        }
      } finally {
        if (gen === generation) active = false;
      }
    },
    cancel() {
      generation += 1;
      active = false;
      try {
        synth.cancel();
      } catch {
        /* noop */
      }
    },
    unlock() {
      try {
        // A near-silent utterance satisfies the user-gesture requirement.
        const u = new SpeechSynthesisUtterance(' ');
        u.volume = 0;
        synth.speak(u);
        loadVoice();
      } catch {
        /* noop */
      }
    },
    get speaking() {
      return active;
    },
  };
}
