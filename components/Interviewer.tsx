import React, { useEffect, useImperativeHandle, useRef, forwardRef } from 'react';
import gsap from 'gsap';
import { INTERVIEWER_NAME } from '../constants';
import {
  MOUTH_SHAPES,
  MS_PER_CHARACTER,
  blendShapes,
  scheduleWord,
  visemeSequence,
  type MouthShape,
  type Viseme,
  type VisemeStep,
} from '../services/visemes';

/*
 * Animated cartoon interviewer.
 *
 * Character design and GSAP motion approach based on the supplied avatar, with
 * the hair rebuilt as connected masses and the static smile replaced by a
 * parametric mouth driven by real speech timing.
 *
 * COORDINATE PLAN (viewBox 0 0 360 360)
 *   58   top of hair volume
 *   74   hairline / fringe crown
 *   120  fringe lower edge at centre  (must stay ABOVE the brows)
 *   140  brow line
 *   170  eye centre line
 *   196  nose base
 *   220  mouth centre
 *   244  chin / shoulder line
 *   202  neck top ) overlapping so the head never floats
 *   254  neck base)
 */
const HEAD_CX = 180;
const EYE_L_CX = 146;
const EYE_R_CX = 214;
const EYE_CY = 170;
const MOUTH_CY = 220;

export type InterviewerState = 'idle' | 'listening' | 'thinking' | 'speaking';

export interface InterviewerHandle {
  chunkStarted(text: string): void;
  wordBoundary(charIndex: number, charLength: number, text: string): void;
  chunkEnded(): void;
}

interface InterviewerProps {
  state: InterviewerState;
  /** Candidate microphone level (0-255), used for attentive nods. */
  audioLevel?: number;
  name?: string;
  className?: string;
}

/** Outer lip outline. `lift` raises the corners into a smile. */
function lipPath(s: MouthShape, lift: number): string {
  const halfWidth = 21 + s.wide * 15 - s.round * 11;
  const opening = s.open * 23;
  const cornerY = -lift * 3.4;
  const upperPeak = -(4.4 + s.press * 1.8 + s.round * 2);
  const lowerDrop = opening + 5.4 + s.round * 1.8;

  return [
    `M ${-halfWidth} ${cornerY}`,
    `C ${-halfWidth * 0.55} ${upperPeak - 2.2 + cornerY}, ${-halfWidth * 0.18} ${upperPeak * 0.45}, 0 ${upperPeak * 0.7}`,
    `C ${halfWidth * 0.18} ${upperPeak * 0.45}, ${halfWidth * 0.55} ${upperPeak - 2.2 + cornerY}, ${halfWidth} ${cornerY}`,
    `C ${halfWidth * 0.62} ${lowerDrop}, ${-halfWidth * 0.62} ${lowerDrop}, ${-halfWidth} ${cornerY}`,
    'Z',
  ].join(' ');
}

/** Dark inner mouth, only rendered once the lips part. */
function cavityPath(s: MouthShape): string {
  const halfWidth = (21 + s.wide * 15 - s.round * 11) * 0.82;
  const opening = s.open * 21 - 1.4;
  if (opening < 0.8) return '';
  return [
    `M ${-halfWidth} 0`,
    `Q 0 ${-2.6} ${halfWidth} 0`,
    `Q 0 ${opening + 3.2} ${-halfWidth} 0`,
    'Z',
  ].join(' ');
}

const Interviewer = forwardRef<InterviewerHandle, InterviewerProps>(
  ({ state, audioLevel = 0, name = INTERVIEWER_NAME, className = '' }, ref) => {
    const rootRef = useRef<SVGGElement>(null);
    const headRef = useRef<SVGGElement>(null);
    const lockLRef = useRef<SVGPathElement>(null);
    const lockRRef = useRef<SVGPathElement>(null);
    const eyeLRef = useRef<SVGGElement>(null);
    const eyeRRef = useRef<SVGGElement>(null);
    const irisLRef = useRef<SVGGElement>(null);
    const irisRRef = useRef<SVGGElement>(null);
    const browsRef = useRef<SVGGElement>(null);
    const lipRef = useRef<SVGPathElement>(null);
    const cavityRef = useRef<SVGPathElement>(null);
    const teethRef = useRef<SVGRectElement>(null);

    // Animation state kept outside React; the mouth updates every frame and
    // re-rendering the interview screen at 60fps would be wasteful.
    const stateRef = useRef<InterviewerState>(state);
    const levelRef = useRef(0);
    const queueRef = useRef<VisemeStep[]>([]);
    const shapeRef = useRef<MouthShape>({ ...MOUTH_SHAPES.rest });
    const liftRef = useRef(1);
    const lastBoundaryRef = useRef<{ at: number; charIndex: number } | null>(null);
    const chunkStartedAtRef = useRef(0);
    const chunkTextRef = useRef('');
    const gotBoundaryRef = useRef(false);

    useEffect(() => {
      stateRef.current = state;
      if (state !== 'speaking') queueRef.current = [];
    }, [state]);

    useEffect(() => {
      levelRef.current = audioLevel;
    }, [audioLevel]);

    useImperativeHandle(ref, () => ({
      chunkStarted(text: string) {
        chunkTextRef.current = text;
        chunkStartedAtRef.current = performance.now();
        lastBoundaryRef.current = null;
        gotBoundaryRef.current = false;
        queueRef.current = [];
      },
      wordBoundary(charIndex: number, charLength: number, text: string) {
        gotBoundaryRef.current = true;
        const now = performance.now();

        // charLength is not supplied by every engine; derive it from the text.
        let length = charLength;
        if (!length || length <= 0) {
          const match = text.slice(charIndex).match(/^\S+/);
          length = match ? match[0].length : 1;
        }
        const word = text.slice(charIndex, charIndex + length);

        // Infer the engine's real speaking rate from the gap between boundaries
        // so the mouth tracks the audio instead of drifting.
        const previous = lastBoundaryRef.current;
        let duration = word.length * MS_PER_CHARACTER;
        if (previous) {
          const observed = now - previous.at;
          if (observed > 40 && observed < 1600) {
            const previousLength = Math.max(1, charIndex - previous.charIndex);
            duration = observed * (word.length / previousLength);
          }
        }
        duration = Math.min(1400, Math.max(90, duration));

        queueRef.current = scheduleWord(word, now, duration);
        lastBoundaryRef.current = { at: now, charIndex };
      },
      chunkEnded() {
        queueRef.current = [];
        chunkTextRef.current = '';
      },
    }));

    // ---------------------------------------------------- GSAP idle behaviour
    useEffect(() => {
      const reduceMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;

      gsap.set(rootRef.current, { transformOrigin: '180px 340px' });
      gsap.set(headRef.current, { transformOrigin: '180px 254px' });
      gsap.set(lockLRef.current, { transformOrigin: '112px 120px' });
      gsap.set(lockRRef.current, { transformOrigin: '248px 120px' });
      gsap.set([eyeLRef.current, eyeRRef.current], { transformOrigin: 'center' });

      if (reduceMotion) return;

      const ctx = gsap.context(() => {
        // Entrance.
        gsap
          .timeline({ defaults: { ease: 'back.out(1.6)' } })
          .from(rootRef.current, { y: 40, opacity: 0, scale: 0.92, duration: 0.7 })
          .from(lockLRef.current, { rotation: -10, duration: 0.6, ease: 'power2.out' }, 0.1)
          .from(lockRRef.current, { rotation: 10, duration: 0.6, ease: 'power2.out' }, 0.1);

        // Breathing bob.
        gsap.to(rootRef.current, {
          y: -7,
          duration: 2.4,
          ease: 'sine.inOut',
          repeat: -1,
          yoyo: true,
          delay: 0.7,
        });

        // Head tilt, on a different period so the motion never looks looped.
        gsap.to(headRef.current, {
          rotation: 1.8,
          duration: 3.2,
          ease: 'sine.inOut',
          repeat: -1,
          yoyo: true,
          delay: 0.7,
        });

        // Hair follows the head with lag and slight counter-rotation.
        gsap.to(lockLRef.current, {
          rotation: -3,
          duration: 3.2,
          ease: 'sine.inOut',
          repeat: -1,
          yoyo: true,
          delay: 0.95,
        });
        gsap.to(lockRRef.current, {
          rotation: 3,
          duration: 3.2,
          ease: 'sine.inOut',
          repeat: -1,
          yoyo: true,
          delay: 0.95,
        });

        // Blink on an irregular cadence, with occasional double blinks.
        const blink = () => {
          const targets = [eyeLRef.current, eyeRRef.current];
          const tl = gsap.timeline({
            onComplete: () => gsap.delayedCall(gsap.utils.random(2, 5.5), blink),
          });
          tl.to(targets, { scaleY: 0.06, duration: 0.07, ease: 'power1.in' })
            .to(targets, { scaleY: 1, duration: 0.11, ease: 'power1.out' });
          if (Math.random() < 0.22) {
            tl.to(targets, { scaleY: 0.06, duration: 0.06, ease: 'power1.in' }, '+=0.05')
              .to(targets, { scaleY: 1, duration: 0.1, ease: 'power1.out' });
          }
        };
        gsap.delayedCall(1.6, blink);

        // Gaze: mostly eye contact, with saccades. Looks away when thinking.
        const look = () => {
          const thinking = stateRef.current === 'thinking';
          const x = thinking ? gsap.utils.random(-4.5, -2) : gsap.utils.random(-1.6, 1.6);
          const y = thinking ? -3 : gsap.utils.random(-1, 1);
          gsap.to([irisLRef.current, irisRRef.current], {
            x,
            y,
            duration: 0.14,
            ease: 'power2.out',
            onComplete: () => gsap.delayedCall(thinking ? gsap.utils.random(0.7, 1.4) : gsap.utils.random(0.9, 3), look),
          });
        };
        gsap.delayedCall(1, look);
      });

      return () => ctx.revert();
    }, []);

    // ------------------------------------------- state-driven expression shifts
    useEffect(() => {
      const reduceMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
      if (reduceMotion) return;

      // Brows: a small inner rise plus lean reads as concentration; a large rise
      // reads as surprise, so keep it subtle.
      gsap.to(browsRef.current, {
        y: state === 'thinking' ? 2 : state === 'speaking' ? -2 : state === 'listening' ? -1 : 0,
        duration: 0.4,
        ease: 'power2.out',
      });

      // Lean in slightly while listening, tilt while thinking.
      gsap.to(headRef.current, {
        x: state === 'listening' ? 2 : 0,
        duration: 0.5,
        ease: 'power2.out',
      });

      // Acknowledging nod when the floor is handed to the candidate.
      if (state === 'listening') {
        gsap.fromTo(
          headRef.current,
          { y: 0 },
          { y: 5, duration: 0.28, ease: 'sine.inOut', yoyo: true, repeat: 1 },
        );
      }
    }, [state]);

    // -------------------------------------------------- lip sync (GSAP ticker)
    useEffect(() => {
      const reduceMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
      let errorLogged = false;

      const draw = () => {
        const now = performance.now();
        const speaking = stateRef.current === 'speaking';
        const thinking = stateRef.current === 'thinking';

        let desired: Viseme = 'rest';
        if (speaking) {
          const queue = queueRef.current;
          while (queue.length > 0 && queue[0].until <= now) queue.shift();

          if (queue.length > 0) {
            desired = queue[0].viseme;
          } else if (!gotBoundaryRef.current && chunkTextRef.current) {
            // Fallback for engines that never fire boundary events (Safari):
            // step the chunk's visemes on a fixed clock so it never freezes.
            const sequence = visemeSequence(chunkTextRef.current);
            if (sequence.length > 0) {
              // The ticker clock can read slightly before a performance.now()
              // captured during event handling, so floor this at zero: a
              // negative index yields undefined and throws in blendShapes.
              const elapsed = Math.max(0, now - chunkStartedAtRef.current);
              const index = Math.floor(elapsed / (MS_PER_CHARACTER * 1.7)) % sequence.length;
              desired = sequence[index] ?? 'rest';
            }
          }
        }

        const blendRate = reduceMotion ? 1 : speaking ? 0.45 : 0.14;
        shapeRef.current = blendShapes(shapeRef.current, MOUTH_SHAPES[desired] ?? MOUTH_SHAPES.rest, blendRate);
        const shape = shapeRef.current;

        // Resting smile, flattened while actually talking.
        const targetLift = speaking ? 0.2 : thinking ? 0.4 : 1;
        liftRef.current += (targetLift - liftRef.current) * 0.06;

        lipRef.current?.setAttribute('d', lipPath(shape, liftRef.current));

        if (cavityRef.current) {
          const d = cavityPath(shape);
          cavityRef.current.setAttribute('d', d);
          cavityRef.current.setAttribute('opacity', d ? '1' : '0');
        }
        if (teethRef.current) {
          const teethHeight = shape.teeth * Math.min(6, shape.open * 16);
          const halfWidth = (21 + shape.wide * 15 - shape.round * 11) * 0.7;
          teethRef.current.setAttribute('x', String(-halfWidth));
          teethRef.current.setAttribute('width', String(halfWidth * 2));
          teethRef.current.setAttribute('height', String(Math.max(0, teethHeight)));
          teethRef.current.setAttribute('opacity', teethHeight > 0.5 ? '0.96' : '0');
        }
      };

      /** Guarded so one bad frame cannot permanently stop the animation. */
      const tick = () => {
        try {
          draw();
        } catch (err) {
          if (!errorLogged) {
            errorLogged = true;
            console.error('Interviewer lip sync frame failed; continuing.', err);
          }
        }
      };

      gsap.ticker.add(tick);
      return () => gsap.ticker.remove(tick);
    }, []);

    const statusLabel =
      state === 'speaking'
        ? 'Speaking'
        : state === 'thinking'
          ? 'Considering your answer'
          : state === 'listening'
            ? 'Listening'
            : 'Ready';

    return (
      <div className={`relative w-full h-full ${className}`}>
        {/* Decorative: the interviewer's state is announced as text below. */}
        <svg
          viewBox="0 0 360 360"
          className="w-full h-full"
          aria-hidden="true"
          focusable="false"
          preserveAspectRatio="xMidYMax meet"
        >
          <defs>
            <radialGradient id="iv-skin" cx="38%" cy="32%" r="75%">
              <stop offset="0%" stopColor="#fbdcc0" />
              <stop offset="55%" stopColor="#f4c9a3" />
              <stop offset="100%" stopColor="#e3ab80" />
            </radialGradient>
            <radialGradient id="iv-skin-soft" cx="38%" cy="30%" r="80%">
              <stop offset="0%" stopColor="#fbdcc0" />
              <stop offset="60%" stopColor="#f4c9a3" />
              <stop offset="100%" stopColor="#e6b087" />
            </radialGradient>
            <linearGradient id="iv-hair" x1="15%" y1="0%" x2="90%" y2="100%">
              <stop offset="0%" stopColor="#4a3a31" />
              <stop offset="40%" stopColor="#2a1d16" />
              <stop offset="100%" stopColor="#170d09" />
            </linearGradient>
            <linearGradient id="iv-hair-front" x1="20%" y1="0%" x2="85%" y2="100%">
              <stop offset="0%" stopColor="#54423a" />
              <stop offset="45%" stopColor="#31221a" />
              <stop offset="100%" stopColor="#1b100b" />
            </linearGradient>
            <linearGradient id="iv-blazer" x1="30%" y1="0%" x2="70%" y2="100%">
              <stop offset="0%" stopColor="#41536e" />
              <stop offset="100%" stopColor="#26344a" />
            </linearGradient>
            <radialGradient id="iv-cheek" cx="50%" cy="50%" r="50%">
              <stop offset="0%" stopColor="#ef9d82" stopOpacity="0.5" />
              <stop offset="100%" stopColor="#ef9d82" stopOpacity="0" />
            </radialGradient>
            <linearGradient id="iv-lip" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#dc8577" />
              <stop offset="55%" stopColor="#cc6c63" />
              <stop offset="100%" stopColor="#b1544f" />
            </linearGradient>
            <radialGradient id="iv-backdrop" cx="50%" cy="34%" r="72%">
              <stop offset="0%" stopColor="#ffffff" />
              <stop offset="72%" stopColor="#eef2f8" />
              <stop offset="100%" stopColor="#dee6f1" />
            </radialGradient>
            <filter id="iv-soft" x="-20%" y="-20%" width="140%" height="140%">
              <feGaussianBlur stdDeviation="1.1" />
            </filter>
            <filter id="iv-softer" x="-30%" y="-30%" width="160%" height="160%">
              <feGaussianBlur stdDeviation="3" />
            </filter>
            <clipPath id="iv-eye-l">
              <ellipse cx={EYE_L_CX} cy={EYE_CY} rx="15" ry="16" />
            </clipPath>
            <clipPath id="iv-eye-r">
              <ellipse cx={EYE_R_CX} cy={EYE_CY} rx="15" ry="16" />
            </clipPath>
            <clipPath id="iv-mouth">
              <rect x="-56" y="-34" width="112" height="76" />
            </clipPath>
          </defs>

          <rect x="0" y="0" width="360" height="360" fill="url(#iv-backdrop)" />

          <g ref={rootRef}>
            {/* ---------------- hair: back mass, behind everything ----------------
                One solid silhouette rather than separate strands. The face and
                neck are drawn on top of it, so there can be no gap at the
                temples where the background used to show through. */}
            <ellipse cx="180" cy="166" rx="104" ry="107" fill="url(#iv-hair)" />
            <path
              ref={lockLRef}
              d="M76 150 C64 206 66 262 78 306 C84 328 104 340 122 334 C132 330 132 318 124 310 C106 288 98 250 100 208 C101 184 104 166 110 150 Z"
              fill="url(#iv-hair)"
            />
            <path
              ref={lockRRef}
              d="M284 150 C296 206 294 262 282 306 C276 328 256 340 238 334 C228 330 228 318 236 310 C254 288 262 250 260 208 C259 184 256 166 250 150 Z"
              fill="url(#iv-hair)"
            />

            {/* ---------------- torso, drawn before the head so the neck tucks in */}
            <g>
              <path d="M40 360 C40 288 92 250 180 250 C268 250 320 288 320 360 Z" fill="url(#iv-blazer)" />
              {/* blouse */}
              <path d="M150 252 C160 272 200 272 210 252 L218 360 H142 Z" fill="#f8fafc" />
              {/* lapels meeting in a V */}
              <path d="M150 252 L180 306 L162 360 H118 Z" fill="#4d6180" />
              <path d="M210 252 L180 306 L198 360 H242 Z" fill="#4d6180" />
              <path d="M150 252 L180 306 L210 252" stroke="#5f7595" strokeWidth="2" fill="none" />
            </g>

            {/* ---------------- head ---------------- */}
            <g ref={headRef}>
              {/* neck spans 202-256 against a shoulder line at 250, so they overlap */}
              <rect x="156" y="202" width="48" height="54" rx="18" fill="url(#iv-skin-soft)" />
              <path d="M156 214 C166 232 194 232 204 214 L204 224 C194 240 166 240 156 224 Z" fill="#c98f66" opacity="0.35" />

              {/* face */}
              <ellipse cx="180" cy="164" rx="83" ry="80" fill="url(#iv-skin)" />

              {/* ears */}
              <ellipse cx="99" cy="172" rx="11" ry="15" fill="url(#iv-skin)" />
              <ellipse cx="261" cy="172" rx="11" ry="15" fill="url(#iv-skin)" />
              <ellipse cx="100" cy="173" rx="4.5" ry="7" fill="#d9a476" opacity="0.55" />
              <ellipse cx="260" cy="173" rx="4.5" ry="7" fill="#d9a476" opacity="0.55" />

              {/* soft shading and highlight */}
              <ellipse cx="180" cy="208" rx="60" ry="32" fill="#d9a476" opacity="0.14" filter="url(#iv-softer)" />
              <ellipse cx="150" cy="132" rx="38" ry="24" fill="#fff3e3" opacity="0.32" filter="url(#iv-softer)" />

              {/* blush */}
              <ellipse cx="131" cy="200" rx="16" ry="9" fill="url(#iv-cheek)" />
              <ellipse cx="229" cy="200" rx="16" ry="9" fill="url(#iv-cheek)" />

              {/* eyebrows */}
              <g ref={browsRef}>
                <path
                  d="M118 144 C129 135 150 134 162 142"
                  stroke="#3a2c26"
                  strokeWidth="4.2"
                  strokeLinecap="round"
                  fill="none"
                  filter="url(#iv-soft)"
                />
                <path
                  d="M198 142 C210 134 231 135 242 144"
                  stroke="#3a2c26"
                  strokeWidth="4.2"
                  strokeLinecap="round"
                  fill="none"
                  filter="url(#iv-soft)"
                />
              </g>

              {/* eyes: the group scales vertically to blink, the iris translates
                  for gaze, and the iris is clipped so it cannot leave the eye */}
              <g ref={eyeLRef}>
                <ellipse cx={EYE_L_CX} cy={EYE_CY} rx="15" ry="16" fill="#fffdfa" />
                <g clipPath="url(#iv-eye-l)">
                  <g ref={irisLRef}>
                    <ellipse cx="147" cy="174" rx="11.5" ry="13" fill="#4a2c18" />
                    <ellipse cx="147" cy="174" rx="6.5" ry="8" fill="#1c110a" />
                    <circle cx="151" cy="168" r="3.2" fill="#fff" />
                  </g>
                </g>
                <path d="M131 161 C138 151 158 151 163 160" stroke="#3a2c26" strokeWidth="3" strokeLinecap="round" fill="none" />
              </g>
              <g ref={eyeRRef}>
                <ellipse cx={EYE_R_CX} cy={EYE_CY} rx="15" ry="16" fill="#fffdfa" />
                <g clipPath="url(#iv-eye-r)">
                  <g ref={irisRRef}>
                    <ellipse cx="213" cy="174" rx="11.5" ry="13" fill="#4a2c18" />
                    <ellipse cx="213" cy="174" rx="6.5" ry="8" fill="#1c110a" />
                    <circle cx="217" cy="168" r="3.2" fill="#fff" />
                  </g>
                </g>
                <path d="M197 160 C202 151 222 151 229 161" stroke="#3a2c26" strokeWidth="3" strokeLinecap="round" fill="none" />
              </g>

              {/* nose */}
              <path
                d="M178 186 C176 194 176 200 182 202"
                stroke="#d9a476"
                strokeWidth="3"
                strokeLinecap="round"
                fill="none"
                opacity="0.5"
                filter="url(#iv-soft)"
              />

              {/* mouth: parametric, rebuilt every frame */}
              <g transform={`translate(${HEAD_CX} ${MOUTH_CY})`} clipPath="url(#iv-mouth)">
                <path ref={cavityRef} d="" fill="#682b33" />
                <rect ref={teethRef} x="-14" y="-1.6" width="28" height="0" rx="1.4" fill="#fffdf9" opacity="0" />
                <path ref={lipRef} d={lipPath(MOUTH_SHAPES.rest, 1)} fill="url(#iv-lip)" />
                <path d="M-11 -4c6-2.4 16-2.4 22 0" stroke="#fff" strokeWidth="1.4" opacity="0.22" fill="none" strokeLinecap="round" />
              </g>

              {/* chin crease */}
              <path d="M168 236 C174 240 186 240 192 236" stroke="#cd956d" strokeWidth="1.5" fill="none" opacity="0.45" strokeLinecap="round" />
            </g>

            {/* ---------------- hair: front fringe, over the forehead ----------------
                The lower edge sits at y=118 in the centre, safely above the brow
                line at y=140, so brow animation stays visible. */}
            <path
              d="M97 178 C92 116 130 68 180 68 C231 68 269 112 263 172
                 C254 142 240 128 214 121 C196 117 176 119 158 125
                 C133 133 111 152 97 178 Z"
              fill="url(#iv-hair-front)"
            />
            {/* side-swept parting highlight */}
            <path d="M180 68 C150 76 128 100 116 132 C130 104 152 82 180 68 Z" fill="#6a5348" opacity="0.4" />
            {/* strand detail */}
            <path d="M146 88 C130 106 120 126 118 146" stroke="#6d574c" strokeWidth="2" opacity="0.3" fill="none" />
            <path d="M206 82 C221 98 231 116 233 132" stroke="#6d574c" strokeWidth="2" opacity="0.26" fill="none" />
            {/* wisps softening the hairline against the temples */}
            <path d="M97 178 C99 196 101 210 106 222 C100 206 97 192 97 178 Z" fill="url(#iv-hair)" />
            <path d="M263 172 C261 192 259 208 254 222 C260 204 263 188 263 172 Z" fill="url(#iv-hair)" />
          </g>
        </svg>

        {/* Name plate. Conversational state is also shown in the room header. */}
        <div className="absolute bottom-2.5 left-2.5 pointer-events-none">
          <div className="flex items-center gap-1.5 bg-white/90 backdrop-blur-sm border border-slate-200 rounded-md px-2 py-1 shadow-sm">
            <span
              className={`w-1.5 h-1.5 rounded-full ${
                state === 'speaking'
                  ? 'bg-indigo-600'
                  : state === 'thinking'
                    ? 'bg-amber-500'
                    : state === 'listening'
                      ? 'bg-emerald-600'
                      : 'bg-slate-300'
              }`}
            />
            <span className="text-[11px] font-semibold text-slate-900">{name}</span>
            <span className="text-[10px] text-slate-500">· {statusLabel}</span>
          </div>
        </div>
      </div>
    );
  },
);

Interviewer.displayName = 'Interviewer';

export default Interviewer;
