/**
 * The diff between two rebuilt states, by cell id. Pure: `diff(base, shown)`
 * says what the shown notebook has that the base has not (added), what the
 * base has that the shown one lacks (deleted, with the index it had in the
 * base), which shared cells changed place, which cell code changed (with the
 * shown lines that differ) and which outputs changed. No library: a plain
 * longest-common-subsequence, with a cap so a huge cell cannot stall the page.
 */
import type {
  NotebookCell,
  OutputItem,
  RebuiltState,
  RunOutputs
} from 'blaym-notebook-types';
import { placeholderKind } from './frames';

/** Above this many lines (either side), a changed cell is marked changed as a whole. */
export const MAX_DIFF_LINES = 2000;
const MAX_CELLS = 2000;

export interface LineOp {
  op: 'keep' | 'del' | 'add';
  text: string;
}

export interface CellMark {
  /** In the shown notebook, not in the base. */
  added: boolean;
  /** Its place among the cells both states share differs. */
  moved: boolean;
  /** The code differs. */
  codeChanged: boolean;
  /** The shown lines (0-based) that are not in the base; empty when `wholeCell`. */
  changedLines: number[];
  /** Too large to compare line by line: the whole cell counts as changed. */
  wholeCell: boolean;
  /** The items of the shown outputs differ from the base's. */
  outputsChanged: boolean;
  /** The code line by line (kept, removed, added); absent when `wholeCell` or the code is the same. */
  lines?: LineOp[];
  /** The base's outputs, when they changed and the base had some. */
  baseOutputs?: RunOutputs;
}

export interface DeletedCell {
  cell: NotebookCell;
  /** The index the cell had in the base. */
  index: number;
}

export interface DiffResult {
  /** A mark for every shown cell that has any; unmarked cells are absent. */
  cells: Map<string, CellMark>;
  /** In the base, not in the shown notebook, in base order. */
  deleted: DeletedCell[];
}

/** The outputs Jupyter shows: those of the cell's latest run that has any. */
export function latestOutputs(cell: NotebookCell): RunOutputs | undefined {
  for (let i = cell.outputs.length - 1; i >= 0; i--) {
    if (cell.outputs[i].items.length > 0) {
      return cell.outputs[i];
    }
  }
  return undefined;
}

function outputKey(cell: NotebookCell): string {
  return (
    latestOutputs(cell)
      ?.items.map(i => i.contentHash)
      .join(',') ?? ''
  );
}

/**
 * Which elements of `b` are in a longest common subsequence with `a`
 * (true = kept). Undefined when the work would pass `limit` steps.
 */
export function keptInB(
  a: readonly string[],
  b: readonly string[],
  limit = 4_000_000
): boolean[] | undefined {
  const n = a.length;
  const m = b.length;
  if ((n + 1) * (m + 1) > limit) {
    return undefined;
  }
  const w = m + 1;
  const t = new Uint32Array((n + 1) * w);
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      t[i * w + j] =
        a[i] === b[j]
          ? t[(i + 1) * w + j + 1] + 1
          : Math.max(t[(i + 1) * w + j], t[i * w + j + 1]);
    }
  }
  const kept = new Array<boolean>(m).fill(false);
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      kept[j] = true;
      i++;
      j++;
    } else if (t[(i + 1) * w + j] >= t[i * w + j + 1]) {
      i++;
    } else {
      j++;
    }
  }
  return kept;
}

/** The two texts' lines as kept, removed and added ops, in order; undefined when too large to compare. */
export function lineOps(
  a: readonly string[],
  b: readonly string[]
): LineOp[] | undefined {
  if (a.length > MAX_DIFF_LINES || b.length > MAX_DIFF_LINES) {
    return undefined;
  }
  const keptB = keptInB(a, b);
  if (!keptB) {
    return undefined;
  }
  // The kept lines of `a` are the same subsequence, in the same order as those of `b`.
  // Between two kept lines, removed lines come before added ones.
  const ops: LineOp[] = [];
  let i = 0;
  let added: LineOp[] = [];
  const flush = (until: number) => {
    while (i < until) {
      ops.push({ op: 'del', text: a[i++] });
    }
    ops.push(...added);
    added = [];
  };
  for (let j = 0; j < b.length; j++) {
    if (keptB[j]) {
      let at = i;
      while (a[at] !== b[j]) {
        at++;
      }
      flush(at);
      ops.push({ op: 'keep', text: b[j] });
      i++;
    } else {
      added.push({ op: 'add', text: b[j] });
    }
  }
  flush(a.length);
  return ops;
}

function blank(): CellMark {
  return {
    added: false,
    moved: false,
    codeChanged: false,
    changedLines: [],
    wholeCell: false,
    outputsChanged: false
  };
}

export function diff(base: RebuiltState, shown: RebuiltState): DiffResult {
  const baseCells = base.notebook.cells;
  const shownCells = shown.notebook.cells;
  const inBase = new Map(baseCells.map((c, i) => [c.cellId, { c, i }]));
  const inShown = new Set(shownCells.map(c => c.cellId));
  const cells = new Map<string, CellMark>();
  const mark = (id: string): CellMark => {
    let m = cells.get(id);
    if (!m) {
      m = blank();
      cells.set(id, m);
    }
    return m;
  };

  // Moved: shared cells outside the longest common run of the two orders.
  const sharedBase = baseCells.map(c => c.cellId).filter(id => inShown.has(id));
  const sharedShown = shownCells
    .map(c => c.cellId)
    .filter(id => inBase.has(id));
  const kept =
    sharedShown.length <= MAX_CELLS
      ? keptInB(sharedBase, sharedShown)
      : undefined;
  kept?.forEach((k, i) => {
    if (!k) {
      mark(sharedShown[i]).moved = true;
    }
  });

  for (const cell of shownCells) {
    const was = inBase.get(cell.cellId)?.c;
    if (!was) {
      mark(cell.cellId).added = true;
      continue;
    }
    if (was.code !== cell.code) {
      const m = mark(cell.cellId);
      m.codeChanged = true;
      const a = was.code.split('\n');
      const b = cell.code.split('\n');
      const ops = lineOps(a, b);
      if (ops) {
        m.lines = ops;
        let at = 0;
        for (const o of ops) {
          if (o.op === 'add') {
            m.changedLines.push(at);
          }
          if (o.op !== 'del') {
            at++;
          }
        }
      } else {
        m.wholeCell = true;
      }
    }
    if (outputKey(was) !== outputKey(cell)) {
      const m = mark(cell.cellId);
      m.outputsChanged = true;
      m.baseOutputs = latestOutputs(was);
    }
  }

  const deleted = baseCells
    .map((cell, index) => ({ cell, index }))
    .filter(d => !inShown.has(d.cell.cellId));
  return { cells, deleted };
}

export interface RowDiff {
  /** The point's cell, line by line: kept, removed and added; empty when the code did not change. */
  code: LineOp[];
  /** Counts of the added and removed code lines. */
  added: number;
  removed: number;
  /** The outputs before and after (the latest run's that has any). */
  oldOutputs?: RunOutputs;
  newOutputs?: RunOutputs;
  outputsChanged: boolean;
  /** The text of the outputs that are not images, line by line, when they changed. */
  outputLines: LineOp[];
}

function codeLines(code: string): string[] {
  return code === '' ? [] : code.split('\n');
}

/** An output drawn as a picture (an image or a chart), not as text. */
export const isPicture = (i: OutputItem): boolean =>
  placeholderKind(i) === 'chart';

function outputText(o: RunOutputs | undefined): string[] {
  const out: string[] = [];
  for (const i of o?.items ?? []) {
    if (!isPicture(i)) {
      out.push(
        ...(i.preview || i.searchText || '').replace(/\n$/, '').split('\n')
      );
    }
  }
  return out.length === 1 && out[0] === '' ? [] : out;
}

/**
 * What one point of a cell changed: its code and its outputs, from the state
 * before the point to the state at its last tick. A cell only in `shown` is all
 * added, one only in `base` all removed. The same `lineOps` as the ghost diff.
 */
export function rowDiff(
  base: RebuiltState | undefined,
  shown: RebuiltState,
  cellId: string
): RowDiff {
  const was = base?.notebook.cells.find(c => c.cellId === cellId);
  const now = shown.notebook.cells.find(c => c.cellId === cellId);
  const a = codeLines(was?.code ?? '');
  const b = codeLines(now?.code ?? '');
  let code: LineOp[] = [];
  if (was?.code !== now?.code) {
    code = lineOps(a, b) ?? [
      ...a.map(text => ({ op: 'del' as const, text })),
      ...b.map(text => ({ op: 'add' as const, text }))
    ];
  }
  const oldOutputs = was ? latestOutputs(was) : undefined;
  const newOutputs = now ? latestOutputs(now) : undefined;
  const key = (o?: RunOutputs) =>
    o?.items.map(i => i.contentHash).join(',') ?? '';
  const outputsChanged = key(oldOutputs) !== key(newOutputs);
  const outputLines = outputsChanged
    ? (lineOps(outputText(oldOutputs), outputText(newOutputs)) ?? [])
    : [];
  return {
    code,
    added: code.filter(o => o.op === 'add').length,
    removed: code.filter(o => o.op === 'del').length,
    oldOutputs,
    newOutputs,
    outputsChanged,
    outputLines
  };
}
