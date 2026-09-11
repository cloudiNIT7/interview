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
 * Rendering approach: a single lit SVG rather than flat fills. A key light from
 * the upper left drives every highlight and shadow (hair casting onto the
 * forehead, chin onto the neck, brow onto the socket), which is what stops a
 * vector face reading as a sticker.
 *
 * COORDINATE PLAN (viewBox 0 0 360 360)
 *   58   top of hair volume
 *   74   hairline / fringe crown
 *   120  fringe lower edge at centre  (must stay ABOVE the brows)
 *   140  brow line
 *   170  eye centre line
 *   196  nose base
 *   220  mouth centre
 *   244  chin
 *   202  neck top ) deliberately overlapping so the head never floats
 *   256  neck base)
 *   250  shoulder line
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

/** Upper-lip shadow cast into the mouth opening, sold as depth. */
function upperShadePath(s: MouthShape): string {
  const halfWidth = (21 + s.wide * 15 - s.round * 11) * 0.78;
  const opening = s.open * 21 - 1.4;
  if (opening < 2.4) return '';
  const depth = Math.min(4.2, opening * 0.34);
  return `M ${-halfWidth} 0 Q 0 ${-2.2} ${halfWidth} 0 Q 0 ${depth} ${-halfWidth} 0 Z`;
}

const Interviewer = forwardRef<InterviewerHandle, InterviewerProps>(
  ({ state, audioLevel = 0, name = INTERVIEWER_NAME, className = '' }, ref) => {
    const rootRef = useRef<SVGGElement>(null);
    const headRef = useRef<SVGGElement>(null);
    const featuresRef = useRef<SVGGElement>(null);
    const lockLRef = useRef<SVGPathElement>(null);
    const lockRRef = useRef<SVGPathElement>(null);
    const eyeLRef = useRef<SVGGElement>(null);
    const eyeRRef = useRef<SVGGElement>(null);
    const irisLRef = useRef<SVGGElement>(null);
    const irisRRef = useRef<SVGGElement>(null);
    const browsRef = useRef<SVGGElement>(null);
    const cheeksRef = useRef<SVGGElement>(null);
    const lipRef = useRef<SVGPathElement>(null);
    const cavityRef = useRef<SVGPathElement>(null);
    const upperShadeRef = useRef<SVGPathElement>(null);
    const teethRef = useRef<SVGRectElement>(null);

    // Animation state kept outside React: the mouth updates every frame and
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
        gsap
          .timeline({ defaults: { ease: 'back.out(1.6)' } })
          .from(rootRef.current, { y: 40, opacity: 0, scale: 0.92, duration: 0.7 })
          .from(lockLRef.current, { rotation: -10, duration: 0.6, ease: 'power2.out' }, 0.1)
          .from(lockRRef.current, { rotation: 10, duration: 0.6, ease: 'power2.out' }, 0.1);

        // Breathing bob.
        gsap.to(rootRef.current, { y: -7, duration: 2.4, ease: 'sine.inOut', repeat: -1, yoyo: true, delay: 0.7 });

        // Head tilt on a different period so the motion never looks looped.
        gsap.to(headRef.current, { rotation: 1.8, duration: 3.2, ease: 'sine.inOut', repeat: -1, yoyo: true, delay: 0.7 });

        /*
         * Faked head yaw. Shifting the inner features further than the head
         * itself reads as a slight turn, which is far cheaper than a 3D model
         * and enough to stop the pose looking locked to camera.
         */
        gsap.to(featuresRef.current, { x: 3.4, duration: 5.6, ease: 'sine.inOut', repeat: -1, yoyo: true, delay: 1.1 });

        // Hair follows the head with lag and slight counter-rotation.
        gsap.to(lockLRef.current, { rotation: -3, duration: 3.2, ease: 'sine.inOut', repeat: -1, yoyo: true, delay: 0.95 });
        gsap.to(lockRRef.current, { rotation: 3, duration: 3.2, ease: 'sine.inOut', repeat: -1, yoyo: true, delay: 0.95 });

        // Blink on an irregular cadence, with occasional double blinks.
        const blink = () => {
          const targets = [eyeLRef.current, eyeRRef.current];
          const tl = gsap.timeline({ onComplete: () => gsap.delayedCall(gsap.utils.random(2, 5.5), blink) });
          tl.to(targets, { scaleY: 0.06, duration: 0.07, ease: 'power1.in' })
            .to(targets, { scaleY: 1, duration: 0.11, ease: 'power1.out' });
          if (Math.random() < 0.22) {
            tl.to(targets, { scaleY: 0.06, duration: 0.06, ease: 'power1.in' }, '+=0.05')
              .to(targets, { scaleY: 1, duration: 0.1, ease: 'power1.out' });
          }
        };
        gsap.delayedCall(1.6, blink);

        // Gaze: mostly eye contact with saccades; looks away when thinking.
        const look = () => {
          const thinking = stateRef.current === 'thinking';
          const x = thinking ? gsap.utils.random(-4.5, -2) : gsap.utils.random(-1.6, 1.6);
          const y = thinking ? -3 : gsap.utils.random(-1, 1);
          gsap.to([irisLRef.current, irisRRef.current], {
            x,
            y,
            duration: 0.14,
            ease: 'power2.out',
            onComplete: () =>
              gsap.delayedCall(thinking ? gsap.utils.random(0.7, 1.4) : gsap.utils.random(0.9, 3), look),
          });
        };
        gsap.delayedCall(1, look);
      });

      return () => ctx.revert();
    }, []);

    // ------------------------------------------ state-driven expression shifts
    useEffect(() => {
      const reduceMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
      if (reduceMotion) return;

      // A small inner-brow rise plus lean reads as concentration; a large rise
      // reads as surprise, so keep it subtle.
      gsap.to(browsRef.current, {
        y: state === 'thinking' ? 2 : state === 'speaking' ? -2 : state === 'listening' ? -1 : 0,
        duration: 0.4,
        ease: 'power2.out',
      });

      // Cheeks lift with a genuine smile and relax while talking.
      gsap.to(cheeksRef.current, {
        opacity: state === 'speaking' ? 0.55 : state === 'thinking' ? 0.4 : 1,
        y: state === 'idle' || state === 'listening' ? -1.2 : 0,
        duration: 0.5,
        ease: 'power2.out',
      });

      gsap.to(headRef.current, { x: state === 'listening' ? 2 : 0, duration: 0.5, ease: 'power2.out' });

      // Acknowledging nod when the floor passes to the candidate.
      if (state === 'listening') {
        gsap.fromTo(headRef.current, { y: 0 }, { y: 5, duration: 0.28, ease: 'sine.inOut', yoyo: true, repeat: 1 });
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
        if (upperShadeRef.current) {
          const d = upperShadePath(shape);
          upperShadeRef.current.setAttribute('d', d);
          upperShadeRef.current.setAttribute('opacity', d ? '0.55' : '0');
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
            {/* --- skin: warm core, cooler falloff at the silhouette --- */}
            <radialGradient id="iv-skin" cx="38%" cy="30%" r="78%">
              <stop offset="0%" stopColor="#fde3c8" />
              <stop offset="42%" stopColor="#f7cda6" />
              <stop offset="78%" stopColor="#eab789" />
              <stop offset="100%" stopColor="#d99a69" />
            </radialGradient>
            <radialGradient id="iv-skin-neck" cx="50%" cy="10%" r="90%">
              <stop offset="0%" stopColor="#e2ac7f" />
              <stop offset="100%" stopColor="#c88b60" />
            </radialGradient>

            {/* --- hair: base plus two highlight bands for sheen --- */}
            <linearGradient id="iv-hair" x1="12%" y1="0%" x2="88%" y2="100%">
              <stop offset="0%" stopColor="#54423a" />
              <stop offset="34%" stopColor="#31221a" />
              <stop offset="72%" stopColor="#20140d" />
              <stop offset="100%" stopColor="#150c07" />
            </linearGradient>
            <linearGradient id="iv-hair-front" x1="18%" y1="0%" x2="82%" y2="100%">
              <stop offset="0%" stopColor="#5f4a40" />
              <stop offset="40%" stopColor="#38271e" />
              <stop offset="100%" stopColor="#1d120c" />
            </linearGradient>
            <linearGradient id="iv-hair-sheen" x1="0%" y1="0%" x2="100%" y2="60%">
              <stop offset="0%" stopColor="#b08c72" stopOpacity="0" />
              <stop offset="45%" stopColor="#b08c72" stopOpacity="0.5" />
              <stop offset="100%" stopColor="#b08c72" stopOpacity="0" />
            </linearGradient>
            {/* Cool rim light separating hair from the backdrop. */}
            <linearGradient id="iv-rim" x1="100%" y1="0%" x2="0%" y2="60%">
              <stop offset="0%" stopColor="#e6effb" stopOpacity="0.85" />
              <stop offset="42%" stopColor="#e6effb" stopOpacity="0" />
            </linearGradient>

            {/* --- eyes --- */}
            <radialGradient id="iv-iris" cx="42%" cy="34%" r="70%">
              <stop offset="0%" stopColor="#8a6a45" />
              <stop offset="55%" stopColor="#5a3c22" />
              <stop offset="100%" stopColor="#33200f" />
            </radialGradient>
            <radialGradient id="iv-sclera" cx="46%" cy="34%" r="72%">
              <stop offset="0%" stopColor="#ffffff" />
              <stop offset="72%" stopColor="#f7f6f4" />
              <stop offset="100%" stopColor="#e3ddd6" />
            </radialGradient>

            {/* --- lips: vermilion with a gloss band --- */}
            <linearGradient id="iv-lip" x1="0%" y1="0%" x2="0%" y2="100%">
              <stop offset="0%" stopColor="#c9736b" />
              <stop offset="38%" stopColor="#bd625d" />
              <stop offset="62%" stopColor="#ae5153" />
              <stop offset="100%" stopColor="#98424a" />
            </linearGradient>

            {/* --- attire --- */}
            <linearGradient id="iv-blazer" x1="20%" y1="0%" x2="80%" y2="100%">
              <stop offset="0%" stopColor="#46597a" />
              <stop offset="55%" stopColor="#2f3f5b" />
              <stop offset="100%" stopColor="#1f2b41" />
            </linearGradient>
            <linearGradient id="iv-lapel" x1="0%" y1="0%" x2="100%" y2="100%">
              <stop offset="0%" stopColor="#55698d" />
              <stop offset="100%" stopColor="#33425f" />
            </linearGradient>
            <linearGradient id="iv-shirt" x1="30%" y1="0%" x2="70%" y2="100%">
              <stop offset="0%" stopColor="#ffffff" />
              <stop offset="100%" stopColor="#dfe6ef" />
            </linearGradient>

            <radialGradient id="iv-cheek" cx="50%" cy="50%" r="50%">
              <stop offset="0%" stopColor="#e98d78" stopOpacity="0.45" />
              <stop offset="100%" stopColor="#e98d78" stopOpacity="0" />
            </radialGradient>

            {/* --- backdrop: soft studio light with a vignette --- */}
            <radialGradient id="iv-backdrop" cx="50%" cy="28%" r="78%">
              <stop offset="0%" stopColor="#ffffff" />
              <stop offset="58%" stopColor="#eef2f8" />
              <stop offset="100%" stopColor="#d8e1ee" />
            </radialGradient>

            <filter id="iv-soft" x="-25%" y="-25%" width="150%" height="150%">
              <feGaussianBlur stdDeviation="1.2" />
            </filter>
            <filter id="iv-softer" x="-40%" y="-40%" width="180%" height="180%">
              <feGaussianBlur stdDeviation="3.4" />
            </filter>
            <filter id="iv-blob" x="-60%" y="-60%" width="220%" height="220%">
              <feGaussianBlur stdDeviation="9" />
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
            {/* Confines forehead shading to the face silhouette. */}
            <clipPath id="iv-face">
              <ellipse cx="180" cy="164" rx="83" ry="80" />
            </clipPath>
          </defs>

          <rect x="0" y="0" width="360" height="360" fill="url(#iv-backdrop)" />
          {/* Out-of-focus background shapes: suggests a room without detail. */}
          <g opacity="0.5" filter="url(#iv-blob)" aria-hidden="true">
            <circle cx="62" cy="88" r="30" fill="#c3d2e8" />
            <circle cx="308" cy="130" r="38" fill="#cbd8ea" />
            <rect x="248" y="18" width="86" height="52" rx="12" fill="#d3dded" />
          </g>

          <g ref={rootRef}>
            {/* ---------------- hair: back mass, behind everything ----------------
                One solid silhouette rather than separate strands, so no gap can
                open at the temples where the background used to show through. */}
            <ellipse cx="180" cy="166" rx="104" ry="107" fill="url(#iv-hair)" />
            <path
              ref={lockLRef}
              d="M84 138 C70 200 68 262 78 306 C84 328 104 340 122 334 C132 330 132 318 124 310 C106 288 98 250 100 208 C101 184 104 166 110 150 Z"
              fill="url(#iv-hair)"
            />
            <path
              ref={lockRRef}
              d="M276 138 C290 200 292 262 282 306 C276 328 256 340 238 334 C228 330 228 318 236 310 C254 288 262 250 260 208 C259 184 256 166 250 150 Z"
              fill="url(#iv-hair)"
            />
            {/* Rim light: a thin stroke on the silhouette edge. Filling the
                ellipse instead washes the whole right side of the hair grey. */}
            <ellipse cx="180" cy="166" rx="103" ry="106" fill="none" stroke="url(#iv-rim)" strokeWidth="3.5" opacity="0.75" />

            {/* ---------------- torso, drawn before the head so the neck tucks in */}
            <g>
              <path d="M40 360 C40 288 92 250 180 250 C268 250 320 288 320 360 Z" fill="url(#iv-blazer)" />
              {/* Shoulder sheen */}
              <path d="M40 360 C46 300 84 262 140 254 C104 276 78 314 74 360 Z" fill="#5a6f95" opacity="0.28" filter="url(#iv-soft)" />
              {/* Shirt */}
              <path d="M150 252 C160 272 200 272 210 252 L218 360 H142 Z" fill="url(#iv-shirt)" />
              {/* Collar */}
              <path d="M150 252 L168 268 L156 280 L142 262 Z" fill="#f4f7fb" />
              <path d="M210 252 L192 268 L204 280 L218 262 Z" fill="#e8eef6" />
              {/* Lapels meeting in a V */}
              <path d="M150 252 L180 306 L162 360 H118 Z" fill="url(#iv-lapel)" />
              <path d="M210 252 L180 306 L198 360 H242 Z" fill="url(#iv-lapel)" />
              <path d="M150 252 L180 306 L210 252" stroke="#6b81a8" strokeWidth="1.6" fill="none" opacity="0.7" />
              {/* Blazer shadow under the jaw */}
              <path d="M140 254 C160 276 200 276 220 254 C204 286 156 286 140 254 Z" fill="#0b1220" opacity="0.22" filter="url(#iv-soft)" />
            </g>

            {/* ---------------- head ---------------- */}
            <g ref={headRef}>
              {/* neck spans 202-256 against a shoulder line at 250, so they overlap */}
              <rect x="156" y="202" width="48" height="54" rx="18" fill="url(#iv-skin-neck)" />
              {/* chin shadow cast onto the neck by the key light */}
              <path d="M154 208 C166 232 194 232 206 208 L206 222 C194 242 166 242 154 222 Z" fill="#a86f46" opacity="0.4" filter="url(#iv-soft)" />

              {/* face */}
              <ellipse cx="180" cy="164" rx="83" ry="80" fill="url(#iv-skin)" />

              {/* ears */}
              <ellipse cx="99" cy="172" rx="11" ry="15" fill="url(#iv-skin)" />
              <ellipse cx="261" cy="172" rx="11" ry="15" fill="url(#iv-skin)" />
              <path d="M97 166 C103 170 103 178 99 182" stroke="#c98f66" strokeWidth="1.6" fill="none" strokeLinecap="round" opacity="0.8" />
              <path d="M263 166 C257 170 257 178 261 182" stroke="#c98f66" strokeWidth="1.6" fill="none" strokeLinecap="round" opacity="0.8" />

              <g clipPath="url(#iv-face)">
                {/* forehead shadow cast by the fringe */}
                <ellipse cx="180" cy="112" rx="86" ry="30" fill="#b97c4e" opacity="0.3" filter="url(#iv-softer)" />
                {/* jaw and temple falloff */}
                <ellipse cx="180" cy="216" rx="62" ry="34" fill="#c1834f" opacity="0.18" filter="url(#iv-softer)" />
                <ellipse cx="112" cy="176" rx="22" ry="46" fill="#bb7c4c" opacity="0.16" filter="url(#iv-softer)" />
                <ellipse cx="248" cy="176" rx="22" ry="46" fill="#bb7c4c" opacity="0.2" filter="url(#iv-softer)" />
                {/* key-light bloom, upper left */}
                <ellipse cx="146" cy="130" rx="42" ry="28" fill="#fff6e8" opacity="0.4" filter="url(#iv-softer)" />
              </g>

              {/* features shift slightly further than the head, faking yaw */}
              <g ref={featuresRef}>
                {/* cheekbone warmth */}
                <g ref={cheeksRef}>
                  <ellipse cx="131" cy="198" rx="17" ry="10" fill="url(#iv-cheek)" />
                  <ellipse cx="229" cy="198" rx="17" ry="10" fill="url(#iv-cheek)" />
                </g>

                {/* eyes */}
                <g>
                  {/* socket depth */}
                  <ellipse cx={EYE_L_CX} cy={EYE_CY - 3} rx="19" ry="15" fill="#c98f66" opacity="0.22" filter="url(#iv-soft)" />
                  <ellipse cx={EYE_R_CX} cy={EYE_CY - 3} rx="19" ry="15" fill="#c98f66" opacity="0.22" filter="url(#iv-soft)" />

                  <g ref={eyeLRef}>
                    <ellipse cx={EYE_L_CX} cy={EYE_CY} rx="15" ry="16" fill="url(#iv-sclera)" />
                    <g clipPath="url(#iv-eye-l)">
                      <g ref={irisLRef}>
                        <ellipse cx="147" cy="174" rx="11.5" ry="13" fill="url(#iv-iris)" />
                        {/* limbal ring sharpens the iris edge */}
                        <ellipse cx="147" cy="174" rx="11.5" ry="13" fill="none" stroke="#241505" strokeWidth="1.6" opacity="0.65" />
                        <ellipse cx="147" cy="174" rx="5.6" ry="6.6" fill="#150c04" />
                        {/* specular highlight and a soft bounce light opposite it */}
                        <circle cx="151.5" cy="167.5" r="3.4" fill="#fff" opacity="0.96" />
                        <circle cx="142" cy="180" r="1.9" fill="#fff" opacity="0.32" />
                      </g>
                      {/* upper-lid shadow across the eyeball */}
                      <ellipse cx={EYE_L_CX} cy={EYE_CY - 13} rx="16" ry="8" fill="#8a5a33" opacity="0.3" filter="url(#iv-soft)" />
                    </g>
                    {/* lash line, thicker at the outer corner */}
                    <path d="M131 161 C138 151 158 151 163 160" stroke="#2a1b12" strokeWidth="3.4" strokeLinecap="round" fill="none" />
                    <path d="M130.5 161.5 L126 158" stroke="#2a1b12" strokeWidth="2.2" strokeLinecap="round" />
                    {/* lower lash hint and crease */}
                    <path d="M134 182 C140 187 154 187 160 182" stroke="#a4693c" strokeWidth="1.1" fill="none" opacity="0.55" strokeLinecap="round" />
                    <path d="M132 154 C139 147 158 147 165 155" stroke="#c08a5e" strokeWidth="1.3" fill="none" opacity="0.5" strokeLinecap="round" />
                  </g>

                  <g ref={eyeRRef}>
                    <ellipse cx={EYE_R_CX} cy={EYE_CY} rx="15" ry="16" fill="url(#iv-sclera)" />
                    <g clipPath="url(#iv-eye-r)">
                      <g ref={irisRRef}>
                        <ellipse cx="213" cy="174" rx="11.5" ry="13" fill="url(#iv-iris)" />
                        <ellipse cx="213" cy="174" rx="11.5" ry="13" fill="none" stroke="#241505" strokeWidth="1.6" opacity="0.65" />
                        <ellipse cx="213" cy="174" rx="5.6" ry="6.6" fill="#150c04" />
                        <circle cx="217.5" cy="167.5" r="3.4" fill="#fff" opacity="0.96" />
                        <circle cx="208" cy="180" r="1.9" fill="#fff" opacity="0.32" />
                      </g>
                      <ellipse cx={EYE_R_CX} cy={EYE_CY - 13} rx="16" ry="8" fill="#8a5a33" opacity="0.3" filter="url(#iv-soft)" />
                    </g>
                    <path d="M197 160 C202 151 222 151 229 161" stroke="#2a1b12" strokeWidth="3.4" strokeLinecap="round" fill="none" />
                    <path d="M229.5 161.5 L234 158" stroke="#2a1b12" strokeWidth="2.2" strokeLinecap="round" />
                    <path d="M200 182 C206 187 220 187 226 182" stroke="#a4693c" strokeWidth="1.1" fill="none" opacity="0.55" strokeLinecap="round" />
                    <path d="M195 155 C202 147 221 147 228 154" stroke="#c08a5e" strokeWidth="1.3" fill="none" opacity="0.5" strokeLinecap="round" />
                  </g>
                </g>

                {/* eyebrows: tapered, with a soft shadow beneath */}
                <g ref={browsRef}>
                  <path d="M118 145 C129 135 151 133 163 141" stroke="#2f1f14" strokeWidth="5" strokeLinecap="round" fill="none" />
                  <path d="M118 145 C129 135 151 133 163 141" stroke="#4b3323" strokeWidth="2" strokeLinecap="round" fill="none" opacity="0.6" />
                  <path d="M242 145 C231 135 209 133 197 141" stroke="#2f1f14" strokeWidth="5" strokeLinecap="round" fill="none" />
                  <path d="M242 145 C231 135 209 133 197 141" stroke="#4b3323" strokeWidth="2" strokeLinecap="round" fill="none" opacity="0.6" />
                </g>

                {/* nose: bridge shading, tip highlight, nostrils */}
                <path d="M174 150 C171 168 170 184 174 194" stroke="#c98f66" strokeWidth="2.4" fill="none" opacity="0.3" strokeLinecap="round" filter="url(#iv-soft)" />
                <path d="M186 152 C189 170 190 184 186 194" stroke="#fff2e0" strokeWidth="2.2" fill="none" opacity="0.5" strokeLinecap="round" filter="url(#iv-soft)" />
                <path d="M172 196 C176 202 184 202 188 196" stroke="#c1834f" strokeWidth="2" fill="none" strokeLinecap="round" opacity="0.75" />
                <ellipse cx="172" cy="197" rx="2.6" ry="1.7" fill="#a76d42" opacity="0.75" />
                <ellipse cx="188" cy="197" rx="2.6" ry="1.7" fill="#a76d42" opacity="0.75" />
                <ellipse cx="180" cy="190" rx="6" ry="4" fill="#fff3e2" opacity="0.35" filter="url(#iv-soft)" />

                {/* philtrum */}
                <path d="M177 202 L177 210 M183 202 L183 210" stroke="#c98f66" strokeWidth="1.2" opacity="0.35" strokeLinecap="round" />

                {/* mouth: parametric, rebuilt every frame */}
                <g transform={`translate(${HEAD_CX} ${MOUTH_CY})`} clipPath="url(#iv-mouth)">
                  <path ref={cavityRef} d="" fill="#5c222c" />
                  <rect ref={teethRef} x="-14" y="-1.6" width="28" height="0" rx="1.4" fill="#fffdf9" opacity="0" />
                  <path ref={upperShadeRef} d="" fill="#3d1218" opacity="0" />
                  <path ref={lipRef} d={lipPath(MOUTH_SHAPES.rest, 1)} fill="url(#iv-lip)" />
                  {/* gloss on the lower lip and a defined vermilion border */}
                  <path d="M-11 4.5 C-4 8 4 8 11 4.5" stroke="#fff" strokeWidth="1.6" opacity="0.26" fill="none" strokeLinecap="round" />
                  <path d="M-11 -4 C-5 -6.4 5 -6.4 11 -4" stroke="#fff" strokeWidth="1.2" opacity="0.2" fill="none" strokeLinecap="round" />
                </g>

                {/* chin crease and jaw definition */}
                <path d="M168 236 C174 240 186 240 192 236" stroke="#c1834f" strokeWidth="1.6" fill="none" opacity="0.4" strokeLinecap="round" />
                <ellipse cx="180" cy="230" rx="12" ry="6" fill="#fff3e2" opacity="0.22" filter="url(#iv-soft)" />
              </g>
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
            {/* sheen band across the crown */}
            <path d="M112 120 C126 90 150 74 180 70 C150 82 130 100 118 132 Z" fill="url(#iv-hair-sheen)" />
            {/* individual strands catching the light */}
            <path d="M146 88 C130 106 120 126 118 146" stroke="#7d6252" strokeWidth="2.2" opacity="0.4" fill="none" strokeLinecap="round" />
            <path d="M160 80 C142 100 130 122 126 144" stroke="#6d5445" strokeWidth="1.6" opacity="0.3" fill="none" strokeLinecap="round" />
            <path d="M206 82 C221 98 231 116 233 132" stroke="#6d574c" strokeWidth="2" opacity="0.3" fill="none" strokeLinecap="round" />
            <path d="M218 90 C230 104 238 120 240 138" stroke="#5d483d" strokeWidth="1.4" opacity="0.24" fill="none" strokeLinecap="round" />
            {/* wisps softening the hairline against the temples */}
            <path d="M97 178 C99 196 101 210 106 222 C100 206 97 192 97 178 Z" fill="url(#iv-hair)" />
            <path d="M263 172 C261 192 259 208 254 222 C260 204 263 188 263 172 Z" fill="url(#iv-hair)" />
          </g>
        </svg>

        {/* Name plate. Conversational state is also shown in the room header. */}
        <div className="absolute bottom-2.5 left-2.5 pointer-events-none">
          <div className="flex items-center gap-1.5 bg-surface/90 backdrop-blur-sm border border-line rounded-md px-2 py-1 shadow-xs">
            <span
              className={`w-1.5 h-1.5 rounded-full ${
                state === 'speaking'
                  ? 'bg-brand-500'
                  : state === 'thinking'
                    ? 'bg-amber-500'
                    : state === 'listening'
                      ? 'bg-emerald-500'
                      : 'bg-subtle'
              }`}
            />
            <span className="text-[11px] font-semibold text-ink">{name}</span>
            <span className="text-[10px] text-muted">· {statusLabel}</span>
          </div>
        </div>
      </div>
    );
  },
);

Interviewer.displayName = 'Interviewer';

export default Interviewer;
