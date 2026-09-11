/*
 * Dev-only harness: mounts the real Interviewer component in every conversational
 * state and drives real lip-sync events, so the character can be screenshotted
 * and inspected. Excluded from the app build.
 */
import React, { useEffect, useRef } from 'react';
import ReactDOM from 'react-dom/client';
import Interviewer, { type InterviewerHandle, type InterviewerState } from '../components/Interviewer';

const SENTENCE = 'Welcome Priya. Please describe how you would isolate a noisy neighbour in EKS.';

/**
 * Feeds boundary events from a requestAnimationFrame loop on the same
 * performance.now() clock the component uses. Wall-clock timers desynchronise
 * under Chrome's virtual time, which made lip sync appear frozen.
 */
function useFakeSpeech(state: InterviewerState, startWord: number) {
  const ref = useRef<InterviewerHandle>(null);

  useEffect(() => {
    if (state !== 'speaking') return;
    const handle = ref.current;
    if (!handle) return;

    const words: { index: number; length: number }[] = [];
    const re = /\S+/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(SENTENCE))) words.push({ index: m.index, length: m[0].length });

    handle.chunkStarted(SENTENCE);

    const WORD_MS = 420;
    let i = startWord % words.length;
    let lastAt = performance.now();
    handle.wordBoundary(words[i].index, words[i].length, SENTENCE);

    let raf = 0;
    const tick = (now: number) => {
      if (now - lastAt >= WORD_MS) {
        i = (i + 1) % words.length;
        lastAt = now;
        handle.wordBoundary(words[i].index, words[i].length, SENTENCE);
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [state, startWord]);

  return ref;
}

const Cell: React.FC<{ label: string; state: InterviewerState; startWord?: number; level?: number }> = ({
  label,
  state,
  startWord = 0,
  level = 0,
}) => {
  const ref = useFakeSpeech(state, startWord);
  return (
    <div className="cell">
      <div className="frame">
        <Interviewer ref={ref} state={state} audioLevel={level} />
      </div>
      <div className="cap">{label}</div>
    </div>
  );
};

const App = () => (
  <div className="rowwrap">
    <Cell label="idle" state="idle" />
    <Cell label="listening (loud)" state="listening" level={90} />
    <Cell label="thinking" state="thinking" />
    <Cell label="speaking w1" state="speaking" startWord={0} />
    <Cell label="speaking w2" state="speaking" startWord={1} />
    <Cell label="speaking w3" state="speaking" startWord={2} />
    <Cell label="speaking w4" state="speaking" startWord={5} />
  </div>
);

ReactDOM.createRoot(document.getElementById('root')!).render(<App />);
