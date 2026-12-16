/**
 * The version list: the items of `modes.ts`, newest at the top, one line each
 * (time, kind, cell, author, result, and the change bar). Click or Up/Down
 * selects an item and goes to its last tick (looking back). Only the selected row is open, with the detail the
 * owner of the list draws under its line. Only the visible rows are in the page
 * (a simple windowing at a fixed line height; the open row adds its measured
 * height). Reads the entries and the focus state; changes nothing but through
 * the session.
 */
import type { ContextEntry } from './context';
import { nearestEvent, promptEvents } from './turns';
import type { PromptEvent } from './turns';
import type { Session } from './session';
import { isVisibleChange, versions as versionItems } from './modes';
import type { VersionItem, VersionMode } from './modes';
import type { CellNamer } from './cellname';
import { TEST_IDS } from './testids';
import { el } from './dom';

export const ROW_HEIGHT = 30;
const OVERSCAN = 4;
const FALLBACK_HEIGHT = 600;

export interface VersionList {
  setEntries(entries: readonly ContextEntry[]): void;
  /** Draws again, for when the list has just become visible. */
  refresh(): void;
  /** Sets the grouping (the shell's shared choice). */
  setMode(mode: VersionMode): void;
}

/** What the "changes" view adds to the shared list: another title and a part at the end of each row. */
export interface VersionListOptions {
  title?: string;
  decorate?: (item: VersionItem) => Element | null;
  /** The result at the end of a point's line (counts, ok, error), when known. */
  result?: (item: VersionItem) => string | null;
  /** What opens under the selected row; the same element should come back for the same selection. */
  detail?: (item: VersionItem, ctx: RowContext) => HTMLElement | null;
  /** How a row names its cell; the default shows the id. */
  cellName?: CellNamer;
}

/** What the row's owner can ask of the list while drawing a detail. */
export interface RowContext {
  /** Draws the list again, for when the detail has changed size. */
  redraw(): void;
  /** Selects a point inside the open row (a session's point). */
  choose(item: VersionItem): void;
}

const KIND_WORD: Record<string, string> = {
  edit: 'Edit',
  insert: 'Add',
  delete: 'Remove',
  move: 'Move',
  type: 'Type',
  run_ok: 'Run',
  run_error: 'Run',
  run_interrupted: 'Run',
  kernel_restart: 'Restart',
  branch_point: 'Branch',
  outside: 'Outside',
  gap: 'Gap',
  session: 'Session',
  chat_prompt: 'Prompt',
  chat_reply: 'Reply'
};

/** The kind word of a point's line. */
export function kindWord(kind: string): string {
  return KIND_WORD[kind] ?? kind.charAt(0).toUpperCase() + kind.slice(1);
}

const AUTHOR_TEXT: Record<string, string> = {
  person: 'user',
  ai: 'AI',
  outside: 'outside',
  unknown: 'unknown'
};

export function formatTime(ms: number): string {
  return new Date(ms).toISOString().slice(5, 19).replace('T', ' ');
}

/** HH:MM, as a line shows it. */
export function clockTime(ms: number): string {
  return new Date(ms).toISOString().slice(11, 16);
}

const QUIET_UNKNOWN = /^(run_|chat_|kernel_|snapshot$|branch_|gap$)/;

/** The author chip; absent for an unknown author on run, chat, snapshot and kernel rows. */
function authorChip(item: VersionItem): HTMLElement | null {
  if (item.author === 'blaym') {
    // Blaym's own service events (gaps, branch points, crash closes) need no chip.
    return null;
  }
  if (item.author === 'unknown' && QUIET_UNKNOWN.test(item.kind)) {
    return null;
  }
  const tone =
    item.author === 'person' ? 'you' : item.author === 'ai' ? 'ai' : 'plain';
  const text = AUTHOR_TEXT[item.author] ?? item.author;
  return el(
    'span',
    `bv-chip bv-chip-${tone}`,
    item.confidence === 'guess' ? `${text} · guess` : text
  );
}

/** The one line of a point: time, kind, cell, author, result, then `extra` (the change bar). */
export function pointLine(
  item: VersionItem,
  cellName: CellNamer | undefined,
  result: string | null,
  extra: Element | null
): HTMLElement {
  const line = el('div', 'bv-version-line');
  if (item.kind === 'session') {
    // A session has no one time, author or cell: its span and its counts.
    const cut = item.summary.lastIndexOf(' · ');
    line.append(
      el('span', 'bv-vl-kind', 'Session'),
      el(
        'span',
        'bv-vl-cell',
        cut > 0 ? item.summary.slice('session · '.length, cut) : item.summary
      ),
      el('span', 'bv-vl-result', cut > 0 ? item.summary.slice(cut + 3) : '')
    );
    line.title = item.summary;
  } else {
    const id = item.cells[0];
    const full = id && cellName ? cellName(id, item.cellIndex) : '';
    // The line holds the place ("cell 6"); the first line of code is in the tooltip.
    const name = full.split(' \u00b7 ')[0];
    const chip = authorChip(item);
    line.title = full;
    line.append(
      el('span', 'bv-vl-time', clockTime(item.timeMs)),
      el('span', 'bv-vl-kind', kindWord(item.kind)),
      el('span', 'bv-vl-cell', name)
    );
    if (chip) {
      line.append(chip);
    }
    // Always drawn: a fixed-width column keeps rows lined up whatever the result says.
    line.append(el('span', 'bv-vl-result bv-vl-result-col', result ?? ''));
  }
  if (extra) {
    line.append(extra);
  }
  return line;
}

export function createVersions(
  target: HTMLElement,
  session: Session,
  initialMode: VersionMode = 'grouped',
  options: VersionListOptions = {}
): VersionList {
  let entries: readonly ContextEntry[] = [];
  let mode: VersionMode = initialMode;
  let newestFirst: VersionItem[] = [];
  // The selection the list last scrolled to, so scrolling by hand is not undone.
  let scrolledTo: number | null = null;
  // The same for the shade of a Prompts selection.
  let shadeScrolledTo: number | null = null;
  // The prompt events of the entries, worked out once per list of entries.
  let eventsFrom: readonly ContextEntry[] | null = null;
  let events: PromptEvent[] = [];

  target.replaceChildren();
  const head = el('div', 'bv-versions-head');
  const title = el('div', 'bv-label', options.title ?? 'versions');
  const top = el('div', 'bv-versions-top');
  top.append(title);
  head.append(top);
  const list = el('div', 'bv-version-list');
  list.tabIndex = 0;
  list.setAttribute('role', 'listbox');
  list.setAttribute('aria-label', 'versions');
  const inner = el('div', 'bv-version-inner');
  list.append(inner);
  const empty = el('p', 'bv-muted bv-version-empty', 'No history yet.');
  target.append(head, list);

  /** The Prompts tab's selected event, whose code rows are shaded here (none is opened). */
  const eventsOf = (): PromptEvent[] => {
    if (eventsFrom !== entries) {
      eventsFrom = entries;
      events = promptEvents(entries, []);
    }
    return events;
  };
  const shadedEvent = (): PromptEvent | undefined => {
    const sel = session.focus.get().selected;
    if (sel?.kind !== 'turn') {
      return undefined;
    }
    const near = nearestEvent(eventsOf(), sel);
    return near?.exact ? near.event : undefined;
  };

  const selectedIndex = (): number => {
    const sel = session.focus.get().selected;
    if (!sel || sel.kind === 'turn') {
      return -1;
    }
    const inside = newestFirst.findIndex(
      i => i.firstTick <= sel.firstTick && sel.firstTick <= i.lastTick
    );
    // A hidden entry makes no item: the item at or before it stands for it.
    return inside >= 0
      ? inside
      : newestFirst.findIndex(i => i.lastTick <= sel.firstTick);
  };

  function choose(item: VersionItem): void {
    session.focus.select({
      firstTick: item.firstTick,
      lastTick: item.lastTick,
      kind: item.kind
    });
    session.focus.goto(session.view().branchId, item.lastTick);
  }

  // The open row's height beyond a line, measured after it is drawn.
  let extra = 0;
  const topOf = (i: number, open: number) =>
    i * ROW_HEIGHT + (open >= 0 && i > open ? extra : 0);
  /** The index of the row at the height `y` of the list. */
  const indexAt = (y: number, open: number): number => {
    if (open >= 0 && y >= (open + 1) * ROW_HEIGHT) {
      y =
        y < (open + 1) * ROW_HEIGHT + extra
          ? (open + 1) * ROW_HEIGHT - 1
          : y - extra;
    }
    return Math.floor(y / ROW_HEIGHT);
  };
  const context: RowContext = {
    redraw: () => draw(),
    choose: item => choose(item)
  };

  function row(
    item: VersionItem,
    i: number,
    open: number,
    shaded?: PromptEvent
  ): HTMLElement {
    const selected = i === open;
    const r = el('div', 'bv-version');
    r.setAttribute('data-testid', TEST_IDS.versionRow);
    r.setAttribute('role', 'option');
    r.setAttribute('aria-selected', String(selected));
    if (selected) {
      r.classList.add('bv-version-selected');
    }
    if (
      shaded?.code.some(c => c.tick >= item.firstTick && c.tick <= item.lastTick)
    ) {
      r.classList.add('bv-version-shaded');
    }
    r.style.setProperty('top', `${topOf(i, open)}px`);
    const line = pointLine(
      item,
      options.cellName,
      options.result?.(item) ?? null,
      options.decorate?.(item) ?? null
    );
    line.style.setProperty('min-height', `${ROW_HEIGHT}px`);
    line.addEventListener('click', () => {
      list.focus({ preventScroll: true });
      choose(item);
    });
    r.append(line);
    const detail = selected ? options.detail?.(item, context) : null;
    if (detail) {
      r.classList.add('bv-version-open');
      r.append(detail);
    } else {
      r.style.setProperty('height', `${ROW_HEIGHT}px`);
    }
    return r;
  }

  let measuring = false;
  function draw(): void {
    if (newestFirst.length === 0) {
      inner.replaceChildren(empty);
      inner.style.setProperty('height', 'auto');
      return;
    }
    const height = list.clientHeight || FALLBACK_HEIGHT;
    const sel = session.focus.get().selected;
    const at = selectedIndex();
    if (!sel) {
      scrolledTo = null;
    }
    const shaded = shadedEvent();
    if (!shaded) {
      shadeScrolledTo = null;
    }
    // The height first: a scroll offset is clamped to the height the list has now.
    inner.style.setProperty(
      'height',
      `${newestFirst.length * ROW_HEIGHT + (at >= 0 ? extra : 0)}px`
    );
    if (sel && at >= 0 && scrolledTo !== sel.firstTick) {
      scrolledTo = sel.firstTick;
      const top = topOf(at, at);
      if (top < list.scrollTop) {
        list.scrollTop = top;
      } else if (top + ROW_HEIGHT > list.scrollTop + height) {
        list.scrollTop = top + ROW_HEIGHT - height;
      }
    }
    if (sel && shaded && shadeScrolledTo !== sel.firstTick) {
      shadeScrolledTo = sel.firstTick;
      // The newest row holding one of the event's code ticks.
      const idx = newestFirst.findIndex(item =>
        shaded.code.some(c => c.tick >= item.firstTick && c.tick <= item.lastTick)
      );
      if (idx >= 0) {
        const top = topOf(idx, at);
        if (top < list.scrollTop) {
          list.scrollTop = top;
        } else if (top + ROW_HEIGHT > list.scrollTop + height) {
          list.scrollTop = top + ROW_HEIGHT - height;
        }
      }
    }
    const first = Math.max(0, indexAt(list.scrollTop, at) - OVERSCAN);
    const last = Math.min(
      newestFirst.length,
      indexAt(list.scrollTop + height, at) + 1 + OVERSCAN
    );
    const rows = newestFirst
      .slice(first, last)
      .map((item, k) => row(item, first + k, at, shaded));
    inner.replaceChildren(...rows);
    // The open row sets its own height: measure it once and place the rows under it.
    const open = rows.find(r => r.classList.contains('bv-version-open'));
    const want = open ? Math.max(0, open.offsetHeight - ROW_HEIGHT) : 0;
    if (!measuring && Math.abs(want - extra) > 1) {
      extra = want;
      measuring = true;
      try {
        draw();
      } finally {
        measuring = false;
      }
      // A newly opened row shows as much of its detail as fits, its line staying in view.
      if (open && want > 0) {
        const top = topOf(at, at);
        const bottom = top + ROW_HEIGHT + want;
        if (bottom > list.scrollTop + height) {
          list.scrollTop = Math.min(top, bottom - height);
          draw();
        }
      }
    }
  }

  function rebuild(): void {
    newestFirst = versionItems(entries, {
      mode,
      cellName: options.cellName
    })
      .filter(isVisibleChange)
      .reverse();
    draw();
  }

  function setMode(next: VersionMode): void {
    if (next !== mode) {
      mode = next;
      // After the rebuild, the selected item is scrolled into view (draw), or the top if none.
      scrolledTo = null;
      shadeScrolledTo = null;
      list.scrollTop = 0;
      extra = 0;
      rebuild();
    }
  }

  function move(delta: number): void {
    if (newestFirst.length === 0) {
      return;
    }
    const at = selectedIndex();
    const to =
      at < 0
        ? delta > 0
          ? 0
          : newestFirst.length - 1
        : Math.min(newestFirst.length - 1, Math.max(0, at + delta));
    if (to === at) {
      return;
    }
    const top = topOf(to, at);
    const height = list.clientHeight || FALLBACK_HEIGHT;
    if (top < list.scrollTop) {
      list.scrollTop = top;
    } else if (top + ROW_HEIGHT > list.scrollTop + height) {
      list.scrollTop = top + ROW_HEIGHT - height;
    }
    choose(newestFirst[to]);
  }

  list.addEventListener('keydown', ev => {
    if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') {
      ev.preventDefault();
      move(ev.key === 'ArrowDown' ? 1 : -1);
    }
  });
  list.addEventListener('scroll', draw);
  session.focus.subscribe(draw);
  session.subscribe(draw);
  rebuild();

  return {
    setEntries(next) {
      const before = newestFirst.length;
      entries = next;
      newestFirst = versionItems(entries, {
        mode,
        cellName: options.cellName
      })
        .filter(isVisibleChange)
        .reverse();
      // New items come in at the top: keep the rows the user is looking at in place.
      if (before > 0 && list.scrollTop > 0) {
        list.scrollTop += (newestFirst.length - before) * ROW_HEIGHT;
      }
      draw();
    },
    refresh: draw,
    setMode
  };
}
