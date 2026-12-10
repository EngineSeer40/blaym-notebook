/**
 * The ghost book: the shown `RebuiltState` as read-only cells, in the style of
 * the landing-page mock-up. A code cell is a rounded card: a muted `In [n]:`
 * column, the code as text, the author chip
 * and the run status; its outputs sit under a top border with `Out [n]:`.
 * Everything from history goes in as text. Nothing here runs recorded code.
 * Output rendering goes through one hook (`renderOutput`), so rich output can
 * replace the text preview later without touching the cell.
 */
import type { RebuiltState } from 'blaym-notebook-types';
import { authors } from '../authors';
import { promptTick } from '../turns';
import { diff } from '../diff';
import type { ContextEntry } from '../context';
import type { CellNamer } from '../cellname';
import { baseTick } from '../diffbase';
import type { IFocusItem } from '../focus';
import type { BaseCache } from '../diffbase';
import type { HostLive } from '../host';
import { SKIP_LAG_MS, TYPE_PACE, pendingChars, typeStep } from '../frames';
import type { Frames } from '../frames';
import type { Session } from '../session';
import { formatTime } from '../versions';
import type { OutputRenderer, GhostDiff } from './types';
import { edgeNotes } from './notes';

export type { OutputRenderer } from './types';
export { renderOutputText } from './card';
export { keepPlace, renderGhostBook } from './book';
import { scrollParent, setGhostLoading, renderGhostBook } from './book';

const CHANGE_KINDS = new Set([
  'edit',
  'insert',
  'delete',
  'move',
  'type',
  'outside'
]);

export interface Ghost {
  /** The timeline index, for the time in the header. */
  setEntries(entries: readonly ContextEntry[]): void;
  /** Draws again, for example after the side panel's view changed. */
  refresh(): void;
  /** Draws again and scrolls to the selected point's cell, even if it was already followed. */
  show(): void;
}

/** Keeps `target` showing the session's shown state, following the focus. */
export function createGhost(
  target: HTMLElement,
  session: Session,
  live?: HostLive,
  renderOutput?: OutputRenderer,
  diffs?: { cache: BaseCache; active(): boolean },
  quick?: {
    frames: Frames;
    output: OutputRenderer;
    pace?: number;
    lagMs?: number;
  },
  cellName?: CellNamer,
  /** Where "prompt ↗" goes; without it the book moves to the prompt's moment. */
  openPrompt?: (turnId: string) => void,
  /** The shell's slot for the "back to now" button. */
  nowSlot?: HTMLElement
): Ghost {
  let entries: readonly ContextEntry[] = [];
  // The code on show per cell, and the cells typing toward a newer version.
  const shown = new Map<string, string>();
  const typing = new Map<string, { target: string; budget: number }>();
  let typingFrame = 0;
  let lastFrame = 0;

  const timeAt = (tick: number): number | undefined => {
    let found: ContextEntry | undefined;
    for (const e of entries) {
      if (e.tick > tick) {
        break;
      }
      found = e;
    }
    return found?.timeMs;
  };

  /** While moving: the code on show per cell. A slow drag types changed code toward the newest answer; otherwise it snaps. */
  function movingCode(state: RebuiltState): Map<string, string> {
    const slow = !!quick?.frames.isSlow();
    const skipAt =
      ((quick?.pace ?? TYPE_PACE) * (quick?.lagMs ?? SKIP_LAG_MS)) / 1000;
    const code = new Map<string, string>();
    const ids = new Set<string>();
    for (const cell of state.notebook.cells) {
      ids.add(cell.cellId);
      const before = shown.get(cell.cellId);
      if (
        !slow ||
        before === undefined ||
        before === cell.code ||
        pendingChars(before, cell.code) > skipAt
      ) {
        typing.delete(cell.cellId);
        code.set(cell.cellId, cell.code);
      } else {
        const run = typing.get(cell.cellId) ?? { target: cell.code, budget: 0 };
        run.target = cell.code;
        typing.set(cell.cellId, run);
        code.set(cell.cellId, before);
      }
    }
    for (const id of Array.from(typing.keys())) {
      if (!ids.has(id)) {
        typing.delete(id);
      }
    }
    shown.clear();
    for (const [id, text] of code) {
      shown.set(id, text);
    }
    return code;
  }

  function scheduleTyping(): void {
    if (typing.size === 0 || typingFrame) {
      return;
    }
    typingFrame = window.requestAnimationFrame(now => {
      typingFrame = 0;
      const dt = Math.min(100, now - (lastFrame || now));
      lastFrame = now;
      for (const [id, run] of typing) {
        run.budget += ((quick?.pace ?? TYPE_PACE) * dt) / 1000;
        const n = Math.floor(run.budget);
        if (n < 1) {
          continue;
        }
        run.budget -= n;
        const text = typeStep(shown.get(id) ?? run.target, run.target, n);
        shown.set(id, text);
        if (text === run.target) {
          typing.delete(id);
        }
        const pre = target.querySelector(
          `[data-cell-id="${CSS.escape(id)}"] .bv-gcell-code`
        );
        if (pre) {
          pre.textContent = text;
        }
      }
      if (typing.size === 0) {
        lastFrame = 0;
      }
      scheduleTyping();
    });
  }

  /**
   * The base to diff the shown state against: only while the changes view is
   * up, a row is selected and the shown moment is that row's last. `tick` is
   * undefined when nothing came before (the base is an empty notebook).
   */
  function wantedBase(view: ReturnType<Session['view']>) {
    const selected = session.focus.get().selected;
    if (
      !diffs?.active() ||
      !selected ||
      view.shown?.tick !== selected.lastTick
    ) {
      return undefined;
    }
    return { tick: baseTick(entries, selected.firstTick) };
  }

  /** The selection the ghost book last scrolled to, so a redraw does not repeat it. */
  let followed: unknown = session.focus.get().selected;

  /** The point kinds that stand for a cell run with its outputs (`TimelineKind` in `timelines.ts`). */
  const RUN_KINDS = new Set([
    'run_ok',
    'run_error',
    'run_interrupted',
    'chart',
    'table',
    'text_output'
  ]);

  /** Scrolls the selected point's cell (a run's output row) into its scroll container and marks what it changed. */
  function follow(selected: IFocusItem): void {
    const entry = entries.find(
      e =>
        e.cellId !== null &&
        e.tick >= selected.firstTick &&
        e.tick <= selected.lastTick
    );
    const card = entry?.cellId
      ? target.querySelector<HTMLElement>(
          `[data-cell-id="${CSS.escape(entry.cellId)}"]`
        )
      : null;
    if (!card) {
      return;
    }
    const box = scrollParent(card, target);
    const full = box.getBoundingClientRect();
    // The sticky header covers the top of the region.
    const headHeight =
      target.querySelector<HTMLElement>('.bv-book-head')?.offsetHeight ?? 0;
    const cr = {
      top: full.top + headHeight,
      bottom: full.bottom,
      height: full.height - headHeight
    };
    const outRow = RUN_KINDS.has(selected.kind)
      ? card.querySelector<HTMLElement>('.bv-gcell-out')
      : null;
    const r = (outRow ?? card).getBoundingClientRect();
    if (outRow || r.top < cr.top || r.bottom > cr.bottom) {
      const top =
        outRow || r.top < cr.top || r.height > cr.height
          ? box.scrollTop + r.top - cr.top - 8
          : box.scrollTop + r.bottom - cr.bottom + 8;
      const far = Math.abs(r.top - cr.top) > cr.height;
      box.scrollTo({ top, behavior: far ? 'auto' : 'smooth' });
    }
    // An Edit marks the lines it changed (when the marks are drawn); every other kind the whole cell.
    const lines =
      selected.kind === 'edit'
        ? Array.from(card.querySelectorAll('.bv-line-add, .bv-line-del'))
        : [];
    const marked = lines.length ? lines : [card];
    for (const m of marked) {
      m.classList.remove('bv-followed');
      void (m as HTMLElement).offsetWidth;
      m.classList.add('bv-followed');
    }
    window.setTimeout(
      () => marked.forEach(m => m.classList.remove('bv-followed')),
      650
    );
  }

  // What the last draw was made from; the subscriber redraws only when it changes.
  let drawn: unknown[] = [];

  function draw(): void {
    const view = session.view();
    const result = view.shown?.result;
    const ok = result && result.status === 'ok' ? result.state : undefined;
    const tick = ok?.position.lastEventTick ?? view.shown?.tick;
    drawn = [view.shown, view.mode, view.branchId, session.switching()];
    let header = 'notebook';
    if (tick !== undefined) {
      const ms = view.mode === 'lookingBack' ? timeAt(tick) : undefined;
      header =
        view.mode === 'lookingBack'
          ? `notebook at ${ms === undefined ? '…' : formatTime(ms)} · looking back`
          : 'notebook now';
    }
    const moving = !!quick?.frames.isMoving() && !!ok;
    let code: Map<string, string> | undefined;
    let marks: GhostDiff | undefined;
    if (moving && ok) {
      code = movingCode(ok);
    } else {
      typing.clear();
      shown.clear();
      for (const cell of ok?.notebook.cells ?? []) {
        shown.set(cell.cellId, cell.code);
      }
      const wanted = wantedBase(view);
      if (diffs && ok && wanted) {
        const base =
          wanted.tick === undefined
            ? { ...ok, notebook: { ...ok.notebook, cells: [] } }
            : diffs.cache.peek(view.branchId, wanted.tick);
        if (base) {
          marks = { result: diff(base, ok) };
        } else if (wanted.tick !== undefined) {
          // The marks arrive when the base has loaded; the cells are not redrawn without them.
          void diffs.cache.load(view.branchId, wanted.tick).then(loaded => {
            if (loaded) {
              draw();
            }
          });
        }
      }
    }
    const shownAt = tick ?? 0;
    const selected = session.focus.get().selected;
    const range =
      selected && selected.firstTick <= shownAt
        ? { firstTick: selected.firstTick, lastTick: shownAt }
        : { firstTick: shownAt, lastTick: shownAt };
    let latestChange: number | undefined;
    for (const e of entries) {
      if (e.tick > shownAt) {
        break;
      }
      if (CHANGE_KINDS.has(e.kind)) {
        latestChange = e.tick;
      }
    }
    renderGhostBook(target, {
      authors: authors(entries, shownAt),
      banners: ok ? edgeNotes(ok, range, latestChange, timeAt) : undefined,
      diff: marks,
      tick,
      state: ok,
      unavailable:
        result && result.status !== 'ok'
          ? 'No notebook state could be built for this moment.'
          : undefined,
      header,
      onPrompt: turnId => {
        if (openPrompt) {
          openPrompt(turnId);
          return;
        }
        const at = promptTick(entries, turnId);
        if (at !== undefined) {
          session.focus.goto(view.branchId, at);
        }
      },
      nowSlot,
      onBackToNow:
        view.mode === 'lookingBack'
          ? () => {
              session.focus.select(null);
              session.backToNow();
            }
          : undefined,
      loading: view.freshness === 'loading',
      focusedCell: session.focus.get().focusedCell,
      onFocus: cellId => session.focus.focusCell(cellId),
      onShow: live ? cellId => live.scrollToCell(cellId) : undefined,
      renderOutput: moving ? quick?.output : renderOutput,
      cellName,
      quick: code && { code }
    });
    if (moving) {
      scheduleTyping();
    } else if (
      selected &&
      selected !== followed &&
      ok &&
      view.shown?.tick === selected.lastTick &&
      !(wantedBase(view) && !marks)
    ) {
      followed = selected;
      follow(selected);
    }
  }

  let drawnFocus = session.focus.get().focusedCell;
  let drawnSelected = session.focus.get().selected;
  session.subscribe(view => {
    const next = [view.shown, view.mode, view.branchId, session.switching()];
    if (next.some((v, i) => v !== drawn[i])) {
      draw();
    } else {
      // The request itself: keep the cells, only show that an answer is awaited.
      setGhostLoading(target, view.freshness === 'loading');
    }
  });
  // Hover and selection changes do not touch the cells; only the focused cell does.
  session.focus.subscribe(f => {
    if (f.focusedCell !== drawnFocus || f.selected !== drawnSelected) {
      drawnFocus = f.focusedCell;
      drawnSelected = f.selected;
      draw();
    }
  });
  // Settled: the full frame replaces the quick one once its marks are ready.
  quick?.frames.subscribe(moving => {
    if (moving) {
      return;
    }
    const view = session.view();
    const ok =
      view.shown?.result.status === 'ok' ? view.shown.result.state : undefined;
    const wanted = wantedBase(view);
    if (
      diffs &&
      ok &&
      wanted?.tick !== undefined &&
      !diffs.cache.peek(view.branchId, wanted.tick)
    ) {
      void diffs.cache.load(view.branchId, wanted.tick).then(draw);
    } else {
      draw();
    }
  });
  draw();
  return {
    setEntries(next) {
      const same =
        next.length === entries.length &&
        next[next.length - 1]?.tick === entries[entries.length - 1]?.tick;
      entries = next;
      if (!same) {
        draw();
      }
    },
    refresh: draw,
    show() {
      followed = undefined;
      draw();
    }
  };
}
