import type { AuthorContent, AuthorMark, Clock, EventDraft } from './types';
import type { Scheduler, Cancel } from '../shared/schedule';
import { wrote } from './author';

export interface TypingOptions {
  scheduler: Scheduler;
  clock: Clock;
  /** A finished step. `author` comes from `mark`. */
  emit: (draft: EventDraft, author: AuthorMark) => void;
  /** Marks a step seen from `fromMs` to `toMs` (the author marker); default: unknown. */
  mark?: (cellId: string, fromMs: number, toMs: number) => AuthorMark;
  pauseMs?: number;
  maxMs?: number;
}

interface Edit {
  code: string;
  at: number;
}

/** An AI edit looked for by what it wrote, with the mark it gets when found. */
interface Expected {
  content: AuthorContent;
  mark: AuthorMark;
  /** When it was set (by the clock). */
  at: number;
}

/** How long an expectation waits for its edit. */
const EXPECT_TTL_MS = 10_000;

interface Open {
  /** Every edit of the step, oldest first, each with the cell's code after it. */
  edits: Edit[];
  firstAt: number;
  expected: Expected[];
  pause?: Cancel;
  max?: Cancel;
}

/**
 * Groups per-keystroke edits into steps: a step ends after `pauseMs`
 * (800) of quiet, after `maxMs` (5 s) of continuous typing, and at once at
 * `beforeRun`, `flushCell` (structure change, save of that cell), `flushAll`
 * (save, hide, takeover, shutdown). An AI edit given by `expect` (what it
 * wrote) is looked for among the open step's edits, then among the cell's
 * edits until that step closes (or, when no step is open, until the cell's
 * next step closes); the edit that wrote it becomes a step of its own with the
 * AI's mark, the edits before it are ended as their own step and the edits
 * after it stay open. An expectation not met by then, or not met within 10 s of being set, is dropped. A step is one
 * `cell_source_changed` draft with the cell's whole new code; the builder gives
 * it its revision. A step whose code equals the last recorded code
 * (typed, then undone) is not emitted.
 */
export class TypingGrouper {
  private open = new Map<string, Open>();
  private recorded = new Map<string, string>();
  /** AI edits expected in cells with no open step, for the cell's next step. */
  private waiting = new Map<string, Expected[]>();
  private readonly pauseMs: number;
  private readonly maxMs: number;

  constructor(private readonly o: TypingOptions) {
    this.pauseMs = o.pauseMs ?? 800;
    this.maxMs = o.maxMs ?? 5000;
  }

  /** The code the history holds for a cell (after an insert, snapshot or flushed step). */
  baseline(cellId: string, code: string): void {
    this.recorded.set(cellId, code);
  }

  /** Drop every step in progress and take `cells` as the recorded code (a branch switch). */
  reset(cells: Array<{ id: string; code: string }>): void {
    this.open.forEach(s => this.cancelTimers(s));
    this.open.clear();
    this.recorded.clear();
    this.waiting.clear();
    cells.forEach(c => this.recorded.set(c.id, c.code));
  }

  forget(cellId: string): void {
    this.cancelTimers(this.open.get(cellId));
    this.open.delete(cellId);
    this.recorded.delete(cellId);
    this.waiting.delete(cellId);
  }

  /** The cell's code is now `code` (latest wins inside a step). */
  edit(cellId: string, code: string): void {
    const now = this.o.clock.nowMs();
    let s = this.open.get(cellId);
    if (s === undefined) {
      s = { edits: [], firstAt: now, expected: this.live(this.waiting.get(cellId)) };
      this.waiting.delete(cellId);
      this.open.set(cellId, s);
      s.max = this.o.scheduler.setTimeout(
        () => this.flushCell(cellId),
        this.maxMs
      );
    }
    s.edits.push({ code, at: now });
    if (s.pause) {
      s.pause();
    }
    s.pause = this.o.scheduler.setTimeout(
      () => this.flushCell(cellId),
      this.pauseMs
    );
    const step = s;
    const i = step.edits.length - 1;
    step.expected = this.live(step.expected);
    const hit = step.expected.findIndex(x =>
      this.wroteEdit(cellId, step, i, x)
    );
    if (hit >= 0) {
      this.splitAt(cellId, i, step.expected.splice(hit, 1)[0].mark);
    }
  }

  /** An AI edit that wrote `content` in a cell, landed already or still to come. */
  expect(cellId: string, content: AuthorContent, mark: AuthorMark): void {
    const x = { content, mark, at: this.o.clock.nowMs() };
    const s = this.open.get(cellId);
    if (s === undefined) {
      // code the cell already holds brings no edit to wait for
      if (!('code' in content && this.recorded.get(cellId) === content.code)) {
        this.waiting.set(cellId, [...this.live(this.waiting.get(cellId)), x]);
      }
      return;
    }
    for (let i = s.edits.length - 1; i >= 0; i--) {
      if (this.wroteEdit(cellId, s, i, x)) {
        this.splitAt(cellId, i, mark);
        return;
      }
    }
    s.expected = this.live(s.expected);
    s.expected.push(x);
  }

  /** The expectations not yet older than their lifetime. */
  private live(list: Expected[] | undefined): Expected[] {
    const now = this.o.clock.nowMs();
    return (list ?? []).filter(x => now - x.at < EXPECT_TTL_MS);
  }

  /** The run's code is about to be sent: the version that runs is always kept. */
  beforeRun(cellId: string): void {
    this.flushCell(cellId);
  }

  flushCell(cellId: string): void {
    const s = this.open.get(cellId);
    if (s === undefined) {
      return;
    }
    this.cancelTimers(s);
    this.open.delete(cellId);
    const last = s.edits[s.edits.length - 1];
    this.emitStep(cellId, last.code, s.firstAt, last.at);
  }

  flushAll(): void {
    Array.from(this.open.keys()).forEach(id => this.flushCell(id));
  }

  hasOpen(cellId?: string): boolean {
    return cellId === undefined ? this.open.size > 0 : this.open.has(cellId);
  }

  /** Whether the open step's edit `i` wrote the expected content. */
  private wroteEdit(cellId: string, s: Open, i: number, x: Expected): boolean {
    const before =
      i > 0 ? s.edits[i - 1].code : (this.recorded.get(cellId) ?? '');
    return wrote(x.content, before, s.edits[i].code);
  }

  /** End the edits before edit `i` as a step, edit `i` as a step marked `mark`; later edits stay open. */
  private splitAt(cellId: string, i: number, mark: AuthorMark): void {
    const s = this.open.get(cellId)!;
    const edit = s.edits[i];
    if (i > 0) {
      const prev = s.edits[i - 1];
      this.emitStep(cellId, prev.code, s.firstAt, prev.at);
    }
    this.emitStep(cellId, edit.code, edit.at, edit.at, mark);
    s.edits = s.edits.slice(i + 1);
    if (s.edits.length === 0) {
      // the cell's next edits continue this step: its other expectations wait for them
      this.cancelTimers(s);
      this.open.delete(cellId);
      if (s.expected.length > 0) {
        this.waiting.set(cellId, s.expected);
      }
    } else {
      s.firstAt = s.edits[0].at;
    }
  }

  private emitStep(
    cellId: string,
    code: string,
    fromMs: number,
    toMs: number,
    mark?: AuthorMark
  ): void {
    if (this.recorded.get(cellId) === code) {
      return;
    }
    this.recorded.set(cellId, code);
    const author =
      mark ??
      (this.o.mark
        ? this.o.mark(cellId, fromMs, toMs)
        : ({ hint: 'unknown' } as AuthorMark));
    this.o.emit(
      {
        type: 'cell_source_changed',
        payload: { cellId, code },
        cellId,
        atMs: toMs
      },
      author
    );
  }

  private cancelTimers(s?: Open): void {
    if (s) {
      if (s.pause) {
        s.pause();
      }
      if (s.max) {
        s.max();
      }
    }
  }
}
