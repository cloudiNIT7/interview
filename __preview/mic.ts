/*
 * Dev-only harness: exercises the recognizer lifecycle against a fake
 * SpeechRecognition that reproduces Chrome's real behaviour over a long
 * session — auto-ending after silence, firing `no-speech`, dropping out with
 * `network` errors, and throwing InvalidStateError on overlapping start().
 *
 * Reports whether the microphone is still live after many turns.
 * Excluded from the app build.
 */
import { createRecognizer, type Recognizer } from '../services/speech';

type Handler = ((e: any) => void) | null;

/** Mimics Chrome's SpeechRecognition, including its failure modes. */
class FlakyRecognition {
  static instances: FlakyRecognition[] = [];

  continuous = false;
  interimResults = false;
  lang = 'en-US';
  maxAlternatives = 1;

  onstart: Handler = null;
  onresult: Handler = null;
  onerror: Handler = null;
  onend: Handler = null;
  onspeechstart: Handler = null;

  private engineRunning = false;
  private autoEndTimer: number | null = null;

  /** Set true to make the engine drop out the way Chrome's service does. */
  static dropoutMode = false;
  /** Counts how many times start() was rejected with InvalidStateError. */
  static invalidStateThrows = 0;

  constructor() {
    FlakyRecognition.instances.push(this);
  }

  start() {
    if (this.engineRunning) {
      FlakyRecognition.invalidStateThrows += 1;
      throw new DOMException('already started', 'InvalidStateError');
    }
    this.engineRunning = true;

    // Chrome dispatches onstart asynchronously.
    setTimeout(() => {
      if (!this.engineRunning) return;
      this.onstart?.({});
    }, 10);

    // Chrome ends the session on its own after a stretch of silence.
    this.autoEndTimer = window.setTimeout(() => {
      if (!this.engineRunning) return;
      this.onerror?.({ error: 'no-speech' });
      this.forceEnd();
    }, 700);
  }

  stop() {
    if (!this.engineRunning) return;
    this.forceEnd();
  }

  abort() {
    if (!this.engineRunning) {
      return;
    }
    this.engineRunning = false;
    if (this.autoEndTimer !== null) clearTimeout(this.autoEndTimer);
    setTimeout(() => this.onend?.({}), 5);
  }

  /** Simulates the speech service dropping the session mid-interview. */
  dropout() {
    if (!this.engineRunning) return;
    this.onerror?.({ error: 'network' });
    this.forceEnd();
  }

  private forceEnd() {
    this.engineRunning = false;
    if (this.autoEndTimer !== null) clearTimeout(this.autoEndTimer);
    setTimeout(() => this.onend?.({}), 5);
  }

  get running() {
    return this.engineRunning;
  }
}

(window as any).SpeechRecognition = FlakyRecognition;
(window as any).webkitSpeechRecognition = FlakyRecognition;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

(window as any).runMicTest = async () => {
  const log: string[] = [];
  let listening = false;
  let fatal: string | null = null;

  const rec: Recognizer = createRecognizer({
    onStateChange: (v) => {
      listening = v;
    },
    onError: (msg, isFatal) => {
      if (isFatal) fatal = msg;
    },
  });

  const engine = () => FlakyRecognition.instances[0];

  /*
   * Restarting a Web Speech session always leaves a short gap, so sampling the
   * instantaneous flag is meaningless. What matters is whether the microphone
   * ever goes dead and STAYS dead. This sampler tracks the longest continuous
   * outage while listening is wanted.
   */
  let wanted = false;
  let outageStart = 0;
  let longestOutage = 0;
  const sampler = window.setInterval(() => {
    if (!wanted) {
      outageStart = 0;
      return;
    }
    if (listening) {
      outageStart = 0;
    } else {
      const now = performance.now();
      if (outageStart === 0) outageStart = now;
      longestOutage = Math.max(longestOutage, now - outageStart);
    }
  }, 25);

  // ---- Turn 1: the very start of the interview -------------------------
  wanted = true;
  rec.start();
  await sleep(300);
  const startOk = listening;
  log.push(`turn 1 (start of interview): listening=${listening}`);

  // ---- Many turns, each stopping then immediately restarting -----------
  // This is the real pattern: stopListening() then startListening() as soon as
  // the model's answer finishes, often before onend has fired.
  for (let turn = 2; turn <= 12; turn++) {
    wanted = false;
    rec.stop();
    await sleep(8); // restart almost immediately, as a fast Groq turn does
    wanted = true;
    rec.start();
    await sleep(120);

    // Every third turn, let the engine sit long enough to auto-end on silence.
    if (turn % 3 === 0) await sleep(750);
    // Every fourth turn, simulate the speech service dropping out.
    if (turn % 4 === 0) engine()?.dropout();

    await sleep(1200);
  }
  log.push(`turns 2-12 (mid-interview): listening=${listening}`);

  // ---- A long quiet stretch, as when the candidate is thinking ---------
  await sleep(3000);
  const liveAtEndOfSession = listening;
  log.push(`after 3s idle stretch: listening=${liveAtEndOfSession}`);

  const outageDuringSession = longestOutage;

  wanted = false;
  rec.destroy();
  await sleep(150);
  const listeningAfterDestroy = listening;
  window.clearInterval(sampler);

  const outageOk = outageDuringSession < 1200;
  const pass = startOk && liveAtEndOfSession && outageOk && !listeningAfterDestroy;

  return [
    ...log,
    `after destroy: listening=${listeningAfterDestroy} (expect false)`,
    '',
    `longest continuous outage while wanted: ${Math.round(outageDuringSession)}ms (must stay under 1200ms)`,
    `InvalidStateError throws recovered from: ${FlakyRecognition.invalidStateThrows}`,
    `fatal error raised: ${fatal ?? 'none'}`,
    '',
    `RESULT: ${pass ? 'PASS - mic stayed live for the whole session' : 'FAIL'}`,
  ].join('\n');
};
