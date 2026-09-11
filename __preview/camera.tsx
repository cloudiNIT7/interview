/*
 * Dev-only harness: mounts the real InterviewRoom, stubs the network and the
 * speech APIs, then exposes the state of both <video> tiles on `window` so a
 * headless browser can assert the camera actually attaches.
 *
 * Excluded from the app build.
 */
import React from 'react';
import ReactDOM from 'react-dom/client';
import InterviewRoom from '../components/InterviewRoom';
import { ExperienceLevel, type InterviewConfig } from '../types';

// ---- stub SpeechRecognition so the voice-only gate lets us through ---------
class FakeRecognition {
  continuous = false;
  interimResults = false;
  lang = 'en-US';
  maxAlternatives = 1;
  onstart: any = null;
  onresult: any = null;
  onerror: any = null;
  onend: any = null;
  onspeechstart: any = null;
  private live = false;

  constructor() {
    (window as any).__recognizer = this;
  }
  start() {
    if (this.live) throw new DOMException('already started', 'InvalidStateError');
    this.live = true;
    setTimeout(() => this.live && this.onstart?.({}), 5);
  }
  stop() {
    if (!this.live) return;
    this.live = false;
    setTimeout(() => this.onend?.({}), 5);
  }
  abort() {
    this.stop();
  }
  /** Test hook: deliver a finalised phrase as if the candidate had spoken. */
  emit(text: string) {
    if (!this.live) return 'recognizer not live';
    this.onresult?.({ resultIndex: 0, results: [Object.assign([{ transcript: text }], { isFinal: true })] });
    return 'emitted';
  }
  get running() {
    return this.live;
  }
}
(window as any).webkitSpeechRecognition = FakeRecognition;
(window as any).SpeechRecognition = FakeRecognition;

// ---- stub speech synthesis so a turn completes without real audio ---------
// `window.speechSynthesis` is a getter-only accessor, so it must be redefined
// rather than assigned.
Object.defineProperty(window, 'speechSynthesis', {
  configurable: true,
  value: {
    getVoices: () => [],
    addEventListener: () => {},
    speak: (u: any) => {
      setTimeout(() => u.onstart?.({}), 5);
      setTimeout(() => {
        u.onend?.({});
        u.dispatchEvent?.(new Event('end'));
      }, 60);
    },
    cancel: () => {},
  },
});
(window as any).SpeechSynthesisUtterance = class {
  text: string;
  onstart: any = null;
  onend: any = null;
  onerror: any = null;
  onboundary: any = null;
  voice: any = null;
  lang = 'en-US';
  rate = 1;
  pitch = 1;
  volume = 1;
  private listeners: Record<string, ((e: Event) => void)[]> = {};
  constructor(text: string) {
    this.text = text;
  }
  addEventListener(type: string, fn: (e: Event) => void) {
    (this.listeners[type] ||= []).push(fn);
  }
  dispatchEvent(e: Event) {
    (this.listeners[e.type] || []).forEach((fn) => fn(e));
    return true;
  }
};

// ---- stub the API so no real inference is needed --------------------------
const realFetch = window.fetch.bind(window);
window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = String(typeof input === 'string' ? input : input instanceof URL ? input : input.url);

  if (url.includes('/api/chat')) {
    const words = ['Good', 'morning.', 'Describe', 'how', 'you', 'would', 'secure', 'an', 'EKS', 'cluster.'];
    // Test hook: fail partway through the stream, AFTER enough text has arrived
    // for a sentence to be queued for speech. That is the path that used to
    // leave `isInterviewerSpeaking` stuck true and freeze the interview.
    const failMidStream = (window as any).__failNextChat === true;
    (window as any).__failNextChat = false;

    const stream = new ReadableStream({
      start(controller) {
        const enc = new TextEncoder();
        const emit = (w: string) =>
          controller.enqueue(enc.encode(`data: ${JSON.stringify({ choices: [{ delta: { content: w + ' ' } }] })}\n\n`));

        if (failMidStream) {
          // Enough text for the sentence chunker to fire, then break the stream.
          'Good morning to you Priya, this sentence is deliberately long enough to be spoken.'
            .split(' ')
            .forEach(emit);
          controller.error(new Error('simulated network drop mid-stream'));
          return;
        }

        words.forEach(emit);
        controller.enqueue(enc.encode('data: [DONE]\n\n'));
        controller.close();
      },
    });
    return new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } });
  }

  if (url.includes('/api/json')) {
    return new Response(JSON.stringify({ data: { score: 72, reasoning: 'stub' } }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  }

  return realFetch(input as any, init);
}) as typeof window.fetch;

const config: InterviewConfig = {
  topic: 'AWS + DevOps Engineer',
  durationMinutes: 21,
  subTopics: ['Governance & Security', 'Advanced IaC'],
  experienceLevel: ExperienceLevel.EXPERIENCED,
  difficulty: 'Hard',
  candidate: { fullName: 'Priya Raman', email: 'priya@example.com' },
};

// ---- expose probe helpers for the driver ---------------------------------
(window as any).probeVideos = () =>
  Array.from(document.querySelectorAll('video')).map((v) => ({
    srcObject: v.srcObject ? 'set' : 'NULL',
    videoWidth: v.videoWidth,
    videoHeight: v.videoHeight,
    readyState: v.readyState,
    paused: v.paused,
  }));

(window as any).clickBegin = () => {
  const btn = Array.from(document.querySelectorAll('button')).find((b) =>
    /begin interview/i.test(b.textContent || ''),
  ) as HTMLButtonElement | undefined;
  if (!btn) return 'begin button not found';
  if (btn.disabled) return 'begin button is DISABLED';
  btn.click();
  return 'clicked';
};

/** Reports the room's user-visible turn state, for stuck-state detection. */
(window as any).probeRoomState = () => {
  const header = document.querySelector('header')?.textContent ?? '';
  const status = /Interviewer is speaking/.test(header)
    ? 'speaking'
    : /thinking/i.test(header)
      ? 'thinking'
      : /Listening/.test(header)
        ? 'listening'
        : /Paused/.test(header)
          ? 'paused'
          : 'unknown';
  const done = Array.from(document.querySelectorAll('button')).find((b) =>
    /done speaking/i.test(b.textContent || ''),
  ) as HTMLButtonElement | undefined;
  return {
    status,
    doneDisabled: done ? done.disabled : null,
    recognizerLive: (window as any).__recognizer?.running ?? false,
    turns: document.body.innerText.match(/(\d+) turns/)?.[1] ?? '?',
  };
};

/** Delivers a spoken answer through the stubbed recognizer. */
(window as any).speak = (text: string) => (window as any).__recognizer?.emit(text) ?? 'no recognizer';

ReactDOM.createRoot(document.getElementById('root')!).render(
  <InterviewRoom config={config} onFinish={() => {}} onAbort={() => {}} />,
);
