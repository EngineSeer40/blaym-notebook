/**
 * Quick frame or full frame. While the playhead is moving (a drag, key
 * steps) the ghost book draws a quick frame from each newest answer: code and
 * structure, outputs as sized placeholders, code typing in toward the new
 * version. The view is settled when the pointer is released or nothing has
 * moved for `SETTLE_MS`; then the full frame is drawn. The viewer never applies
 * events itself: a quick frame is only the newest answer drawn lightly.
 */
import type { OutputItem } from 'blaym-notebook-types';

/** No move for this long and the view is settled. */
export const SETTLE_MS = 180;
/** Typing pace in characters a second (owner answer 3). */
export const TYPE_PACE = 120;
/** Typing that is further behind than this skips ahead. */
export const SKIP_LAG_MS = 400;
/** A drag crossing fewer points a second than this shows the typing; faster, code snaps. */
export const SLOW_DRAG_POINTS_PER_S = 3;

export interface Frames {
  /** The playhead moved: the view is moving until `SETTLE_MS` passes without another call. */
  moving(slow?: boolean): void;
  /** True while the last move was a slow drag: code types toward its target instead of snapping. */
  isSlow(): boolean;
  /** The pointer was released: settled at once. */
  release(): void;
  isMoving(): boolean;
  /** Calls `fn(moving)` when the state changes. Returns the unsubscribe function. */
  subscribe(fn: (moving: boolean) => void): () => void;
}

export interface FramesOptions {
  /** For the harness: stays moving, so a quick frame can be shot. */
  hold?: boolean;
  setTimeout?: (fn: () => void, ms: number) => () => void;
}

export function createFrames(options: FramesOptions = {}): Frames {
  const later =
    options.setTimeout ??
    ((fn: () => void, ms: number) => {
      const handle = window.setTimeout(fn, ms);
      return () => window.clearTimeout(handle);
    });
  const subscribers = new Set<(moving: boolean) => void>();
  let moving = !!options.hold;
  let slow = false;
  let cancel: (() => void) | undefined;

  const set = (next: boolean) => {
    if (next !== moving) {
      moving = next;
      for (const fn of Array.from(subscribers)) {
        fn(moving);
      }
    }
  };
  return {
    moving(isSlow = false) {
      slow = isSlow;
      cancel?.();
      cancel = undefined;
      set(true);
      if (!options.hold) {
        cancel = later(() => {
          cancel = undefined;
          set(false);
        }, SETTLE_MS);
      }
    },
    release() {
      cancel?.();
      cancel = undefined;
      if (!options.hold) {
        set(false);
      }
    },
    isMoving: () => moving,
    isSlow: () => moving && slow,
    subscribe(fn) {
      subscribers.add(fn);
      return () => {
        subscribers.delete(fn);
      };
    }
  };
}

const isHigh = (c: string | undefined): boolean =>
  c !== undefined && c >= '\ud800' && c <= '\udbff';
const isLow = (c: string | undefined): boolean =>
  c !== undefined && c >= '\udc00' && c <= '\udfff';

/** The common start and end of two texts, so only the middles differ. */
function middles(from: string, to: string) {
  const max = Math.min(from.length, to.length);
  let p = 0;
  while (p < max && from[p] === to[p]) {
    p++;
  }
  if (p > 0 && isHigh(from[p - 1])) {
    p--; // never split a surrogate pair
  }
  let s = 0;
  while (s < max - p && from[from.length - 1 - s] === to[to.length - 1 - s]) {
    s++;
  }
  if (s > 0 && isLow(from[from.length - s])) {
    s--;
  }
  return { p, s, del: from.length - p - s, add: to.slice(p, to.length - s) };
}

/** Characters left to delete and type to get from `shown` to `target`. */
export function pendingChars(shown: string, target: string): number {
  const m = middles(shown, target);
  return m.del + m.add.length;
}

/** `text` without a trailing lone high surrogate (half a character). */
const whole = (text: string): string =>
  isHigh(text[text.length - 1]) ? text.slice(0, -1) : text;

/**
 * The text after spending `n` characters of typing from `shown` toward
 * `target`: the common start and end stay, the old middle is deleted from its
 * end, then the new middle is typed (`probes/s6-bar/pane.js:98-100`).
 */
export function typeStep(shown: string, target: string, n: number): string {
  const { p, s, del, add } = middles(shown, target);
  const tail = shown.slice(shown.length - s);
  if (n <= del) {
    return whole(shown.slice(0, shown.length - s - n)) + tail;
  }
  return shown.slice(0, p) + whole(add.slice(0, n - del)) + tail;
}

/** What a placeholder stands for, by the kinds of data the output holds. */
export function placeholderKind(item: OutputItem): 'chart' | 'table' | 'other' {
  const mimes = item.mimeTypes;
  return mimes.some(m => m.startsWith('image/') || /plotly|chart/.test(m))
    ? 'chart'
    : mimes.includes('text/html')
      ? 'table'
      : 'other';
}

const DEFAULT_HEIGHT = { chart: 240, table: 120, other: 56 };

/** The height last drawn for an output, by content hash; the kind's default until one is known. */
export interface SizeMemory {
  remember(contentHash: string, height: number): void;
  heightOf(contentHash: string, kind?: 'chart' | 'table' | 'other'): number;
  /** The height last drawn, or undefined when none has been. */
  known(contentHash: string): number | undefined;
}

export function createSizeMemory(): SizeMemory {
  const seen = new Map<string, number>();
  return {
    remember(contentHash, height) {
      if (height > 0) {
        seen.set(contentHash, height);
      }
    },
    heightOf: (contentHash, kind = 'other') =>
      seen.get(contentHash) ?? DEFAULT_HEIGHT[kind],
    known: contentHash => seen.get(contentHash)
  };
}
