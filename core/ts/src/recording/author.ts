import type {
  AuthorAction,
  AuthorContent,
  AuthorMark,
  AuthorSignal,
  AuthorSignals,
  Clock,
  Disposer
} from './types';

export interface AuthorOptions {
  signals: AuthorSignals;
  clock: Clock;
  /** An AI edit to look for in a cell, by what it wrote, and its mark (the typing grouper finds and splits it). */
  expect: (cellId: string, content: AuthorContent, mark: AuthorMark) => void;
  /** An action the person or the AI took on a cell (an added one has no cell for the AI): handed on to be recorded, never matched here. */
  note?: (
    action: AuthorAction,
    cellId: string | undefined,
    mark: AuthorMark,
    atMs: number
  ) => void;
  /** Half width of the match window around a change; default 250 ms. */
  windowMs?: number;
  /** How long a signal is kept for late matching; default 60 s. */
  keepMs?: number;
}

/** Whether an edit that turned `before` into `after` wrote `content`. */
export function wrote(
  content: AuthorContent,
  before: string,
  after: string
): boolean {
  if ('code' in content) {
    return after === content.code;
  }
  const text = content.inserted;
  if (text === '' || after.length - before.length !== text.length) {
    return false;
  }
  // the insert lies after the common prefix ends and before the common suffix starts
  let prefix = 0;
  while (prefix < before.length && before[prefix] === after[prefix]) {
    prefix++;
  }
  let suffix = 0;
  while (
    suffix < before.length &&
    before[before.length - 1 - suffix] === after[after.length - 1 - suffix]
  ) {
    suffix++;
  }
  for (let at = before.length - suffix; at <= prefix; at++) {
    if (after.startsWith(text, at)) {
      return true;
    }
  }
  return false;
}

/**
 * Authorship marking, behind an interface. A person signal marks by time: a
 * step seen from `from` to `to` has `authorHint: unknown` and no confidence
 * unless a person signal for its cell lies within `[from - window, to +
 * window]`; then it carries the strongest such signal's confidence (known
 * beats guess). An AI signal marks by content only: one that says what the AI
 * wrote is handed to the typing grouper, which makes the edit that wrote it
 * an `ai` step of its own, with the signal's confidence; an AI signal with no content or no cell
 * marks nothing. Signals never split typing otherwise.
 */
export class AuthorMarker {
  private signals: AuthorSignal[] = [];
  private readonly windowMs: number;
  private readonly keepMs: number;
  private readonly dispose: Disposer;

  constructor(private readonly o: AuthorOptions) {
    this.windowMs = o.windowMs ?? 250;
    this.keepMs = o.keepMs ?? 60000;
    this.dispose = o.signals.onSignal(s => this.receive(s));
  }

  close(): void {
    this.dispose();
  }

  /** The mark for a change seen from `fromMs` to `toMs` in a cell (both equal for a point change). */
  mark(cellId: string | undefined, fromMs: number, toMs: number): AuthorMark {
    let best: AuthorSignal | undefined;
    for (const s of this.signals) {
      if (
        s.cellId !== undefined &&
        cellId !== undefined &&
        s.cellId !== cellId
      ) {
        continue;
      }
      if (s.atMs < fromMs - this.windowMs || s.atMs > toMs + this.windowMs) {
        continue;
      }
      if (
        best === undefined ||
        (best.confidence === 'guess' && s.confidence === 'known')
      ) {
        best = s;
      }
    }
    return best === undefined
      ? { hint: 'unknown' }
      : { hint: best.kind, confidence: best.confidence };
  }

  private receive(s: AuthorSignal): void {
    if (s.action !== undefined) {
      this.o.note?.(
        s.action,
        s.cellId,
        { hint: s.kind, confidence: s.confidence },
        s.atMs
      );
      if (s.kind === 'person') {
        return;
      }
    }
    if (s.kind === 'ai') {
      if (s.content !== undefined && s.cellId !== undefined) {
        this.o.expect(s.cellId, s.content, {
          hint: 'ai',
          confidence: s.confidence
        });
      }
      return;
    }
    const now = this.o.clock.nowMs();
    this.signals = this.signals.filter(x => now - x.atMs <= this.keepMs);
    this.signals.push(s);
  }
}
