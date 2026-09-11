/**
 * Grapheme-to-viseme model for avatar lip sync.
 *
 * A true phoneme model needs a pronunciation dictionary; that is overkill here
 * because the mouth is small on screen and moves fast. Mapping graphemes (with a
 * few digraph special cases) to a compact viseme set reads as convincing speech
 * while staying dependency-free and cheap enough to run per animation frame.
 *
 * Viseme set is the classic Preston Blair / Disney grouping, which collapses
 * phonemes that look identical on the lips into one shape.
 */

export type Viseme =
  | 'rest' // mouth closed, relaxed
  | 'AI' // "father", "cat" - wide open
  | 'E' // "bed", "see" - spread, slightly open
  | 'O' // "go", "or" - rounded, medium open
  | 'U' // "boot", "would" - small tight round
  | 'MBP' // m, b, p - lips pressed shut
  | 'FV' // f, v - lower lip to upper teeth
  | 'L' // l, th - tongue visible, open
  | 'STD' // s, t, d, n, k, g - narrow with teeth
  | 'WQ'; // w, r, q - protruded round

/**
 * Parametric mouth pose. The renderer interpolates between poses rather than
 * swapping discrete sprites, which is what makes the motion look continuous.
 */
export interface MouthShape {
  /** Vertical opening, 0 (shut) to 1 (wide). */
  open: number;
  /** Horizontal spread, 0 (narrow) to 1 (wide smile shape). */
  wide: number;
  /** Lip rounding and protrusion, 0 to 1. */
  round: number;
  /** Upper-teeth visibility, 0 to 1. */
  teeth: number;
  /** Lip compression, 0 to 1. Used for m/b/p. */
  press: number;
}

export const MOUTH_SHAPES: Record<Viseme, MouthShape> = {
  rest: { open: 0.06, wide: 0.30, round: 0.10, teeth: 0.00, press: 0.15 },
  AI:   { open: 0.92, wide: 0.62, round: 0.05, teeth: 0.35, press: 0.00 },
  E:    { open: 0.42, wide: 0.88, round: 0.00, teeth: 0.55, press: 0.00 },
  O:    { open: 0.62, wide: 0.18, round: 0.85, teeth: 0.10, press: 0.00 },
  U:    { open: 0.30, wide: 0.08, round: 1.00, teeth: 0.00, press: 0.05 },
  MBP:  { open: 0.00, wide: 0.34, round: 0.10, teeth: 0.00, press: 1.00 },
  FV:   { open: 0.16, wide: 0.58, round: 0.05, teeth: 0.90, press: 0.55 },
  L:    { open: 0.52, wide: 0.54, round: 0.05, teeth: 0.45, press: 0.00 },
  STD:  { open: 0.22, wide: 0.66, round: 0.05, teeth: 0.75, press: 0.10 },
  WQ:   { open: 0.34, wide: 0.14, round: 0.92, teeth: 0.00, press: 0.10 },
};

/** Single-character fallback mapping. */
function visemeForChar(ch: string): Viseme | null {
  switch (ch) {
    case 'a':
      return 'AI';
    case 'e':
    case 'i':
    case 'y':
      return 'E';
    case 'o':
      return 'O';
    case 'u':
      return 'U';
    case 'm':
    case 'b':
    case 'p':
      return 'MBP';
    case 'f':
    case 'v':
      return 'FV';
    case 'l':
      return 'L';
    case 'w':
    case 'r':
    case 'q':
      return 'WQ';
    case 's':
    case 't':
    case 'd':
    case 'n':
    case 'k':
    case 'g':
    case 'c':
    case 'z':
    case 'j':
    case 'x':
    case 'h':
      return 'STD';
    default:
      return null;
  }
}

/**
 * Converts a word into an ordered viseme sequence.
 *
 * Consecutive duplicates are collapsed so "little" does not stall on a doubled
 * consonant, and common digraphs are handled explicitly because their visual
 * shape differs from their letters ("sh" is rounded, "th" shows tongue).
 */
export function visemeSequence(word: string): Viseme[] {
  const text = word.toLowerCase().replace(/[^a-z]/g, '');
  if (!text) return [];

  const out: Viseme[] = [];
  let i = 0;

  while (i < text.length) {
    const pair = text.slice(i, i + 2);
    let viseme: Viseme | null = null;
    let consumed = 1;

    switch (pair) {
      case 'th':
        viseme = 'L';
        consumed = 2;
        break;
      case 'sh':
      case 'ch':
      case 'zh':
        viseme = 'WQ';
        consumed = 2;
        break;
      case 'ph':
        viseme = 'FV';
        consumed = 2;
        break;
      case 'ck':
      case 'gh':
        viseme = 'STD';
        consumed = 2;
        break;
      case 'oo':
      case 'ou':
      case 'ow':
        viseme = 'U';
        consumed = 2;
        break;
      case 'ee':
      case 'ea':
      case 'ie':
        viseme = 'E';
        consumed = 2;
        break;
      case 'oa':
      case 'oe':
        viseme = 'O';
        consumed = 2;
        break;
      case 'ai':
      case 'ay':
        viseme = 'AI';
        consumed = 2;
        break;
      default:
        viseme = visemeForChar(text[i]);
        consumed = 1;
    }

    if (viseme && out[out.length - 1] !== viseme) out.push(viseme);
    i += consumed;
  }

  return out;
}

/** A viseme scheduled to be held until `until` (ms, performance.now clock). */
export interface VisemeStep {
  viseme: Viseme;
  until: number;
}

/**
 * Spreads a word's visemes across its estimated spoken duration.
 *
 * `startAt` and `durationMs` come from real speech-boundary events, so the mouth
 * stays locked to the audio instead of drifting.
 */
export function scheduleWord(word: string, startAt: number, durationMs: number): VisemeStep[] {
  const sequence = visemeSequence(word);
  if (sequence.length === 0) return [];

  // Leave a short closing gap so lips settle between words.
  const speakingMs = Math.max(60, durationMs * 0.88);
  const per = speakingMs / sequence.length;

  const steps: VisemeStep[] = sequence.map((viseme, index) => ({
    viseme,
    until: startAt + per * (index + 1),
  }));

  steps.push({ viseme: 'rest', until: startAt + durationMs });
  return steps;
}

/** Average speaking rate used when no boundary events are available. */
export const MS_PER_CHARACTER = 62;

/** Linear interpolation between two mouth poses. */
export function blendShapes(from: MouthShape, to: MouthShape, t: number): MouthShape {
  const k = t < 0 ? 0 : t > 1 ? 1 : t;
  return {
    open: from.open + (to.open - from.open) * k,
    wide: from.wide + (to.wide - from.wide) * k,
    round: from.round + (to.round - from.round) * k,
    teeth: from.teeth + (to.teeth - from.teeth) * k,
    press: from.press + (to.press - from.press) * k,
  };
}
