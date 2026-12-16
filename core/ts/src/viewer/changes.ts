/**
 * The "changes" view: the version list's rows (same items, windowing and
 * selection, from `versions.ts`) with a small strip on each row that stands for
 * the notebook's cells, top to bottom, drawn left to right. A tick marks where
 * a cell was added (green), removed (red) or changed (blue); a grouped row
 * shows all of its ticks. Runs and outputs get none, and without cell positions
 * in the index no strip is drawn. Colours come from the `bv-tick-*` classes.
 * The selected row opens under its line: the point's code diff (the state
 * before its first tick against the state at its last) and the outputs, from
 * the same state answers and diff functions as the ghost book's diff. Nothing
 * is read for a row that was not opened.
 */
import type { Session } from './session';
import { createVersions, pointLine } from './versions';
import type { RowContext, VersionList } from './versions';
import { isVisibleChange, versions as versionItems } from './modes';
import type { VersionItem, VersionMode } from './modes';
import type { CellNamer } from './cellname';
import type { ContextEntry } from './context';
import { baseTick } from './diffbase';
import type { BaseCache } from './diffbase';
import { isPicture, rowDiff } from './diff';
import type { LineOp, RowDiff } from './diff';
import type { OutputRenderer } from './ghost';
import { svg } from './dom';

export const STRIP_WIDTH = 60;
const STRIP_HEIGHT = 28;
const TICK_WIDTH = 3;

/** The strip of one item: the grey bar and a tick for each of its marks. */
export function changeStrip(
  item: VersionItem,
  counts?: { added: number; removed: number } | null
): SVGElement {
  const strip = svg('svg', {
    class: 'bv-strip',
    width: String(STRIP_WIDTH),
    height: String(STRIP_HEIGHT),
    viewBox: `0 0 ${STRIP_WIDTH} ${STRIP_HEIGHT}`,
    'aria-hidden': 'true'
  });
  strip.append(
    svg('rect', {
      class: 'bv-strip-bg',
      width: String(STRIP_WIDTH),
      height: String(STRIP_HEIGHT),
      rx: '3'
    })
  );
  // The counts are the row's `+n \u2212m`, known for one cell: with removals the
  // blue tick gets a red one to its right (red alone when nothing was added).
  const split = counts && counts.removed > 0 && item.marks.length === 1;
  for (const mark of item.marks) {
    const x = Math.min(
      STRIP_WIDTH - TICK_WIDTH,
      Math.max(0, mark.at * STRIP_WIDTH - TICK_WIDTH / 2)
    );
    const tick = (tone: string, at: number) =>
      strip.append(
        svg('rect', {
          class: `bv-tick bv-tick-${tone}`,
          x: at.toFixed(1),
          y: '2',
          width: String(TICK_WIDTH),
          height: String(STRIP_HEIGHT - 4)
        })
      );
    if (split && mark.tone === 'changed') {
      if (counts.added > 0) {
        const left = Math.min(STRIP_WIDTH - 2 * TICK_WIDTH, x);
        tick('changed', left);
        tick('removed', left + TICK_WIDTH);
      } else {
        tick('removed', x);
      }
    } else {
      tick(mark.tone, x);
    }
  }
  return strip;
}

/** Kinds whose line shows `+n −m` and whose row opens on a code diff. */
const CODE_KINDS = new Set(['edit', 'insert', 'delete', 'outside']);
const RUN_RESULT: Record<string, string> = {
  run_error: 'error',
  run_interrupted: 'interrupted'
};
/** Lines of unchanged code kept around a change. */
const CONTEXT = 1;
/** The preview's limits: diff lines, output text lines, and pictures on each side. */
const MAX_OUTPUT_LINES = 4;
const MAX_CODE_LINES = 8;
const MAX_PICTURES = 2;

function div(className: string, text?: string): HTMLElement {
  const e = document.createElement('div');
  e.className = className;
  if (text !== undefined) {
    e.textContent = text;
  }
  return e;
}

/** The ops with only `CONTEXT` kept lines around each change; a cut shows as one muted line. */
function trimmed(ops: readonly LineOp[]): (LineOp | null)[] {
  const near = ops.map(
    (_, i) =>
      ops[i].op !== 'keep' ||
      ops
        .slice(Math.max(0, i - CONTEXT), i + CONTEXT + 1)
        .some(o => o.op !== 'keep')
  );
  const out: (LineOp | null)[] = [];
  ops.forEach((o, i) => {
    if (near[i]) {
      out.push(o);
    } else if (out[out.length - 1] !== null) {
      out.push(null);
    }
  });
  return out;
}

/** The first `limit` lines of the trimmed ops, and how many lines were left out. */
function lines(
  ops: readonly LineOp[],
  limit: number
): { box: HTMLElement; cut: number } {
  const box = div('bv-rd-lines');
  const shown = trimmed(ops);
  for (const o of shown.slice(0, limit)) {
    box.append(
      div(
        o === null
          ? 'bv-rd-line bv-rd-cut'
          : `bv-rd-line${o.op === 'add' ? ' bv-line-add' : o.op === 'del' ? ' bv-line-del' : ''}`,
        o === null ? '\u22ef' : o.text || ' '
      )
    );
  }
  return { box, cut: shown.slice(limit).filter(o => o !== null).length };
}

/** Resolves when the picture drawn into `mount` has loaded, or after a while. */
function pictureReady(mount: HTMLElement): Promise<void> {
  return new Promise(resolve => {
    const done = () => {
      observer.disconnect();
      window.clearTimeout(timer);
      resolve();
    };
    const watch = () => {
      const img = mount.querySelector('img');
      if (!img) {
        return;
      }
      if (img.complete) {
        done();
      } else {
        img.addEventListener('load', done, { once: true });
        img.addEventListener('error', done, { once: true });
      }
    };
    const observer = new MutationObserver(watch);
    observer.observe(mount, { childList: true, subtree: true });
    const timer = window.setTimeout(done, 8000);
    watch();
  });
}

export interface RowDeps {
  session: Session;
  cache: BaseCache;
  render: OutputRenderer;
  entries(): readonly ContextEntry[];
  cellName?: CellNamer;
  /** Turns on "diff in notebook" and shows the cell in the ghost book. */
  showInNotebook?(): void;
}

/** The result words and the opened detail of the rows; reads happen only for an opened row. */
export function createRowDetails(deps: RowDeps) {
  const diffs = new Map<string, RowDiff | null | 'loading'>();
  const elements = new Map<string, HTMLElement>();
  const keyOf = (item: VersionItem) =>
    `${deps.session.view().branchId}:${item.firstTick}:${item.lastTick}`;

  function load(item: VersionItem, redraw: () => void): void {
    const key = keyOf(item);
    if (diffs.has(key) || !item.cells[0]) {
      return;
    }
    diffs.set(key, 'loading');
    const branchId = deps.session.view().branchId;
    const base = baseTick(deps.entries(), item.firstTick);
    void Promise.all([
      base === undefined
        ? Promise.resolve(undefined)
        : deps.cache.load(branchId, base),
      deps.cache.load(branchId, item.lastTick)
    ]).then(([before, after]) => {
      diffs.set(
        key,
        after && (base === undefined || before)
          ? rowDiff(before, after, item.cells[0])
          : null
      );
      elements.delete(key);
      redraw();
    });
  }

  /** The picture pairs (at most `MAX_PICTURES` a side) and how many pictures were left out. */
  function thumbs(
    d: RowDiff,
    redraw: () => void
  ): { pair: HTMLElement; cut: number } | null {
    const allBefore = (d.oldOutputs?.items ?? []).filter(isPicture);
    const allAfter = (d.newOutputs?.items ?? []).filter(isPicture);
    if (!d.outputsChanged || allBefore.length + allAfter.length === 0) {
      return null;
    }
    const before = allBefore.slice(0, MAX_PICTURES);
    const after = allAfter.slice(0, MAX_PICTURES);
    const cut =
      allBefore.length + allAfter.length - before.length - after.length;
    const pair = div('bv-rd-thumbs bv-rd-loading');
    const mounts: HTMLElement[] = [];
    const column = (items: typeof before, cls: string) => {
      const col = div(`bv-rd-thumb ${cls}`);
      for (const item of items) {
        const mount = div('bv-rd-thumb-mount');
        deps.render(item, mount, { still: true });
        mounts.push(mount);
        col.append(mount);
      }
      return col;
    };
    pair.append(
      column(before, 'bv-rd-old'),
      div('bv-rd-arrow', '\u2192'),
      column(after, 'bv-rd-new')
    );
    // Both stay as placeholders at size until both have loaded.
    void Promise.all(mounts.map(pictureReady)).then(() => {
      pair.classList.remove('bv-rd-loading');
      redraw();
    });
    return { pair, cut };
  }

  function body(
    item: VersionItem,
    d: RowDiff,
    redraw: () => void
  ): HTMLElement {
    const box = div('bv-rd-body');
    let cut = 0;
    if (d.code.length > 0) {
      const code = lines(d.code, MAX_CODE_LINES);
      cut += code.cut;
      box.append(code.box);
    }
    if (d.outputsChanged) {
      box.append(div('bv-rd-label', 'output'));
      if (d.outputLines.length > 0) {
        const text = lines(d.outputLines, MAX_OUTPUT_LINES);
        cut += text.cut;
        box.append(text.box);
      }
      const pictures = thumbs(d, redraw);
      if (pictures) {
        cut += pictures.cut;
        box.append(pictures.pair);
      }
    } else if (item.kind.startsWith('run_')) {
      box.append(div('bv-rd-label', 'output unchanged'));
    }
    if (cut > 0 && deps.showInNotebook) {
      const more = document.createElement('button');
      more.type = 'button';
      more.className = 'bv-rd-more';
      more.textContent = `+${cut} more \u00b7 show in notebook`;
      more.title = 'Show every change of this version in the notebook';
      more.addEventListener('click', deps.showInNotebook);
      box.append(more);
    }
    if (!box.firstChild) {
      box.append(
        div('bv-muted bv-rd-note', 'No change to the code or outputs.')
      );
    }
    return box;
  }

  function point(item: VersionItem, redraw: () => void): HTMLElement | null {
    const hasCell =
      item.cells[0] &&
      (CODE_KINDS.has(item.kind) || item.kind.startsWith('run_'));
    if (!hasCell) {
      return null;
    }
    load(item, redraw);
    const key = keyOf(item);
    const held = elements.get(key);
    if (held) {
      return held;
    }
    const d = diffs.get(key);
    const box = div('bv-rd');
    box.append(
      d === 'loading' || d === undefined
        ? div('bv-muted bv-rd-note', 'loading\u2026')
        : d === null
          ? div('bv-muted bv-rd-note', 'This moment could not be read.')
          : body(item, d, redraw)
    );
    if (d && d !== 'loading') {
      elements.set(key, box);
    }
    return box;
  }

  function sessionPoints(item: VersionItem, ctx: RowContext): HTMLElement {
    const box = div('bv-rd');
    const inside = deps
      .entries()
      .filter(e => e.tick >= item.firstTick && e.tick <= item.lastTick);
    const selected = deps.session.focus.get().selected;
    const points = versionItems(inside, {
      mode: 'grouped',
      cellName: deps.cellName
    })
      .filter(isVisibleChange)
      .reverse();
    for (const p of points) {
      const open =
        selected?.firstTick === p.firstTick && selected.kind !== 'session';
      const row = div(open ? 'bv-rd-point bv-rd-open' : 'bv-rd-point');
      const line = pointLine(p, deps.cellName, result(p), null);
      line.addEventListener('click', () => ctx.choose(p));
      row.append(line);
      if (open) {
        const detail = point(p, ctx.redraw);
        if (detail) {
          row.append(detail);
        }
      }
      box.append(row);
    }
    return box;
  }

  /** Set by the list: redraws its rows once a diff has loaded. */
  let redrawList = () => {};

  function result(item: VersionItem): string | null {
    // A drawn code row reads its diff (once) so its counts show while it is closed.
    if (CODE_KINDS.has(item.kind)) {
      load(item, () => redrawList());
    }
    const d = diffs.get(keyOf(item));
    const loaded = d && d !== 'loading' ? d : undefined;
    if (item.kind.startsWith('run_')) {
      // From the timeline index, never from the loaded diff: the text must not change after drawing.
      return item.kind === 'run_ok'
        ? item.outputsChanged === true
          ? 'out'
          : null
        : (RUN_RESULT[item.kind] ?? null);
    }
    if (
      loaded &&
      CODE_KINDS.has(item.kind) &&
      (loaded.added || loaded.removed)
    ) {
      return [
        loaded.added ? `+${loaded.added}` : '',
        loaded.removed ? `\u2212${loaded.removed}` : ''
      ]
        .filter(Boolean)
        .join(' ');
    }
    return null;
  }

  function counts(
    item: VersionItem
  ): { added: number; removed: number } | null {
    const d = diffs.get(keyOf(item));
    return d && d !== 'loading' && CODE_KINDS.has(item.kind) ? d : null;
  }

  return {
    result,
    counts,
    onLoaded(redraw: () => void) {
      redrawList = redraw;
    },
    detail(item: VersionItem, ctx: RowContext): HTMLElement | null {
      if (item.kind === 'session') {
        return sessionPoints(item, ctx);
      }
      return point(item, ctx.redraw);
    }
  };
}

/** The strip's width without a strip, so rows with no marks line up. */
function emptyStrip(): HTMLElement {
  const gap = document.createElement('span');
  gap.className = 'bv-strip';
  gap.style.setProperty('width', `${STRIP_WIDTH}px`);
  return gap;
}

export function createChanges(
  target: HTMLElement,
  session: Session,
  initialMode: VersionMode = 'grouped',
  cellName?: CellNamer,
  rows?: {
    cache: BaseCache;
    render: OutputRenderer;
    showInNotebook?(): void;
  }
): VersionList {
  let positioned = false;
  let held: readonly ContextEntry[] = [];
  const details = rows
    ? createRowDetails({
        session,
        cache: rows.cache,
        render: rows.render,
        showInNotebook: rows.showInNotebook,
        entries: () => held,
        cellName
      })
    : undefined;
  const list = createVersions(target, session, initialMode, {
    title: 'changes',
    cellName,
    decorate: item =>
      !positioned
        ? null
        : item.marks.length > 0
          ? changeStrip(item, details?.counts(item))
          : emptyStrip(),
    result: details?.result,
    detail: details?.detail
  });
  details?.onLoaded(list.refresh);
  return {
    setEntries(entries) {
      held = entries;
      // An answer without cell positions draws no strips.
      positioned = entries.some(e => e.cellIndex !== undefined);
      list.setEntries(entries);
    },
    refresh: list.refresh,
    setMode: list.setMode
  };
}
