/**
 * The tree's layout: pure functions from the outline and each branch's own
 * entries to lanes, connectors, markers, bins and text rows. Everything is in
 * "pos" space, the rank of a tick among all entries' ticks, so the layout is
 * placed by step and never by clock time. No DOM, no pixels, no orientation.
 */
import type { HistoryOutline } from 'blaym-notebook-types';
import type { ContextEntry } from './context';
import { versions, type VersionMode } from './modes';

/** Text rows are at least this many pixels apart (the renderer turns it into pos with the zoom). */
export const ROW_GAP = 42;
/** The same, zoomed far out. */
export const ROW_GAP_FAR = 66;
/** A connector's curve is this long along the axis, in pixels, unless the first marker is nearer. */
export const CONNECTOR_EXTENT = 44;
/** One bin is about this many pixels long: a little more than a badge, so two badges on a lane never overlap. */
export const BIN_PX = 24;
/** Zoom levels in pos per pixel: at or below CLOSE everything shows, at or below MID charts, tables and prompts join. */
export const CLOSE = 0.15;
export const MID = 1.5;

export type Detail = 'close' | 'mid' | 'far';

/**
 * What a marker or bin stands for, most notable first. `ai_edit` is a code
 * change by the AI; `branch` is a branch's first own entry.
 */
export const PRIORITY = [
  'run_error',
  'kernel_restart',
  'outside',
  'gap',
  'branch_point',
  'branch',
  'chart',
  'ai_edit',
  'table',
  'chat_prompt',
  'run_interrupted',
  'chat_reply',
  'run_ok',
  'insert',
  'delete',
  'move',
  'edit_start',
  'type',
  'text_output',
  'snapshot',
  'kernel_start',
  'run_started',
  'other',
  'edit'
];
const RANK = new Map(PRIORITY.map((k, i) => [k, i]));
/** The Legend key a marker key falls under: a run-starting edit is an edit. */
export const iconKey = (k: string) => (k === 'edit_start' ? 'edit' : k);
const rank = (k: string) => RANK.get(k) ?? PRIORITY.indexOf('other');

/** Kinds that never key a point and get no mark; an AI code change is always a badge, key `ai_edit`. */
export const PLAIN = new Set([
  'run_started',
  'chat_reply',
  'text_output',
  'snapshot',
  'kernel_start',
  'other'
]);

/** The kinds that are drawn as a badge, and so can be switched off in the Legend. */
export const DRAWN_KINDS = PRIORITY.filter(
  k => !PLAIN.has(k) && k !== 'branch_point' && k !== 'edit_start'
);

const CODE_KINDS = new Set(['edit', 'insert', 'delete', 'move', 'type']);
const RARE = new Set(PRIORITY.slice(0, 5));
const MID_KINDS = new Set([
  ...RARE,
  'chart',
  'table',
  'chat_prompt',
  'ai_edit'
]);
const NOTABLE = new Set([
  'chat_prompt',
  'chart',
  'table',
  'branch',
  'run_error',
  'kernel_restart',
  'outside',
  'gap'
]);

export interface TreeMarker {
  tick: number;
  /** The first tick of the item the marker stands for (the tick itself for one entry). */
  firstTick: number;
  pos: number;
  lane: number;
  branchId: string;
  entry: ContextEntry;
  /** The entry's kind, or `ai_edit` for a code change by the AI. */
  key: string;
}

/** The name shown for a branch: a child shows its name; the root shows its name once renamed (it starts as its id), else "main". */
export function branchLabel(b: {
  branchId?: string;
  name: string;
  parentBranchId?: string | null;
}): string {
  return b.parentBranchId || (b.name && b.name !== b.branchId)
    ? b.name
    : 'main';
}

export interface TreeLane {
  branchId: string;
  name: string;
  parentBranchId?: string;
  lane: number;
  firstPos: number;
  lastPos: number;
  /** The branch point's pos on the parent's line, absent for the root. */
  parentPos?: number;
}

export interface TreeConnector {
  branchId: string;
  /** The branch whose lane holds the branch-point tick. */
  ownerId: string;
  fromLane: number;
  fromPos: number;
  toLane: number;
  toPos: number;
}

export interface TreeLayout {
  markers: TreeMarker[];
  lanes: TreeLane[];
  connectors: TreeConnector[];
  laneCount: number;
  /** Number of positions: one per distinct tick. */
  size: number;
  /** Each branch's own steps, in order: their positions and ticks (every step, whatever the grouping). */
  steps: Map<string, number[]>;
  stepTicks: Map<string, number[]>;
  /** Each branch's whole line of points: its ancestors' points up to each branch point, then its own, oldest first. */
  lineMarkers: Map<string, TreeMarker[]>;
}

export interface TreeBin {
  branchId: string;
  lane: number;
  startPos: number;
  endPos: number;
  count: number;
  kinds: Record<string, number>;
  /** The most notable kind in the bin that the zoom still shows a badge for, null when none. */
  top: string | null;
  /** The marker the badge stands for. */
  topMarker: TreeMarker | null;
  aiKnown: number;
  aiGuess: number;
  /** The bin's count over the busiest bin's, 0 to 1: the density ribbon. */
  share: number;
}

export interface TreeRow {
  marker: TreeMarker;
  key: string;
  text: string;
  /** How many nearer notable entries were folded into this row. */
  more: number;
}

function lowerBound(a: number[], v: number): number {
  let lo = 0;
  let hi = a.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (a[mid] < v) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }
  return lo;
}

const keyOf = (e: ContextEntry): string =>
  e.author === 'ai' && CODE_KINDS.has(e.kind) ? 'ai_edit' : e.kind;

/** Lanes, connectors and markers for every branch that has own entries. */
export function layoutTree(
  outline: Pick<HistoryOutline, 'branches'>,
  own: (branchId: string) => ContextEntry[],
  mode: VersionMode = 'grouped'
): TreeLayout {
  const entries = new Map(
    outline.branches.map(b => [b.branchId, own(b.branchId)])
  );
  const all = new Set<number>();
  entries.forEach(es => es.forEach(e => all.add(e.tick)));
  const ticks = [...all].sort((a, b) => a - b);
  const posOf = (t: number) => lowerBound(ticks, t);

  const markers: TreeMarker[] = [];
  const steps = new Map<string, number[]>();
  const stepTicks = new Map<string, number[]>();
  const lanes: TreeLane[] = [];
  const byId = new Map<string, TreeLane>();
  for (const b of outline.branches) {
    const es = entries.get(b.branchId) ?? [];
    if (es.length === 0) {
      continue;
    }
    const lane: TreeLane = {
      branchId: b.branchId,
      name: branchLabel(b),
      parentBranchId: b.parentBranchId,
      lane: 0,
      firstPos: posOf(es[0].tick),
      lastPos: posOf(es[es.length - 1].tick),
      // The last position at or below the branch point.
      parentPos:
        b.parentTick == null
          ? undefined
          : Math.max(0, lowerBound(ticks, b.parentTick + 1) - 1)
    };
    lanes.push(lane);
    byId.set(b.branchId, lane);
    steps.set(
      b.branchId,
      es.map(e => posOf(e.tick))
    );
    stepTicks.set(
      b.branchId,
      es.map(e => e.tick)
    );
    const byTick = new Map(es.map(e => [e.tick, e]));
    const items = versions(es, { mode });
    items.forEach((item, i) => {
      const entry = byTick.get(item.lastTick) ?? es[0];
      let key: string | null = null;
      for (const e of es) {
        if (e.tick >= item.firstTick && e.tick <= item.lastTick) {
          const k = keyOf(e);
          key = key === null || rank(k) < rank(key) ? k : key;
        }
      }
      const prev = items[i - 1];
      // A run-starting edit (first after a non-edit point, or after an edit of another cell) ranks with add, remove and move; follow-on edits stay lowest.
      const starts =
        key === 'edit' &&
        (!prev || prev.kind !== 'edit' || prev.cells[0] !== item.cells[0]);
      markers.push({
        tick: item.lastTick,
        firstTick: item.firstTick,
        pos: posOf(item.lastTick),
        lane: 0,
        branchId: b.branchId,
        entry,
        key:
          i === 0 && b.parentBranchId
            ? 'branch'
            : starts
              ? 'edit_start'
              : (key ?? entry.kind)
      });
    });
  }
  lanes.sort((a, b) => a.firstPos - b.firstPos);
  markers.sort((a, b) => a.pos - b.pos);

  const lineMarkers = new Map<string, TreeMarker[]>();
  const lineOf = (id: string, seen = new Set<string>()): TreeMarker[] => {
    const known = lineMarkers.get(id);
    if (known || seen.has(id)) {
      return known ?? [];
    }
    seen.add(id);
    const b = outline.branches.find(x => x.branchId === id);
    const own = markers.filter(m => m.branchId === id);
    const up =
      b?.parentBranchId && b.parentTick != null
        ? lineOf(b.parentBranchId, seen).filter(m => m.tick <= b.parentTick!)
        : [];
    const line = [...up, ...own];
    lineMarkers.set(id, line);
    return line;
  };
  outline.branches.forEach(b => lineOf(b.branchId));

  // The root keeps lane 0; a child takes the free lane nearest its parent's (never the parent's own), and a lane is free after its branch's last entry.
  const laneEnd: number[] = [];
  for (const l of lanes) {
    const parent = l.parentBranchId ? byId.get(l.parentBranchId) : undefined;
    if (!parent) {
      l.lane = laneEnd.length === 0 ? 0 : laneEnd.length;
    } else {
      let best = -1;
      let bestScore = Infinity;
      for (let i = 0; i <= laneEnd.length; i++) {
        // A child never takes its parent's own lane, so a fork always shows as a fork.
        if (
          i === parent.lane ||
          (i < laneEnd.length && laneEnd[i] >= l.firstPos)
        ) {
          continue;
        }
        const score =
          Math.abs(i - parent.lane) * 2 +
          (i < parent.lane ? 0.5 : 0) +
          (i === laneEnd.length ? 0.25 : 0);
        if (score < bestScore) {
          best = i;
          bestScore = score;
        }
      }
      l.lane = best;
    }
    laneEnd[l.lane] = l.lastPos;
  }
  for (const m of markers) {
    m.lane = byId.get(m.branchId)?.lane ?? 0;
  }

  // A connector runs from the lane that owns the branch-point tick to the child's first entry.
  const connectors: TreeConnector[] = [];
  for (const l of lanes) {
    if (l.parentPos == null) {
      continue;
    }
    // The branch whose own ticks hold the branch point, else the parent itself.
    const pt = outline.branches.find(
      b => b.branchId === l.branchId
    )?.parentTick;
    const holder = outline.branches.find(b =>
      b.ownTicks.includes(pt as number)
    );
    const owner =
      (holder && byId.get(holder.branchId)) ?? byId.get(l.parentBranchId!);
    if (!owner) {
      continue;
    }
    connectors.push({
      branchId: l.branchId,
      ownerId: owner.branchId,
      fromLane: owner.lane,
      fromPos: l.parentPos,
      toLane: l.lane,
      toPos: l.firstPos
    });
  }
  return {
    markers,
    lanes,
    connectors,
    laneCount: laneEnd.length,
    size: ticks.length,
    steps,
    stepTicks,
    lineMarkers
  };
}

/** Where a connector's curve ends, from the branch point `a0` to the first marker `a1` (same unit, e.g. pixels): never beyond the gap. */
export function connectorEnd(
  a0: number,
  a1: number,
  extent = CONNECTOR_EXTENT
): number {
  return a0 + (a1 >= a0 ? 1 : -1) * Math.min(extent, Math.abs(a1 - a0));
}

export function detailAt(posPerPx: number): Detail {
  return posPerPx <= CLOSE ? 'close' : posPerPx <= MID ? 'mid' : 'far';
}

function shown(detail: Detail, key: string): boolean {
  return detail === 'close' || (detail === 'mid' ? MID_KINDS : RARE).has(key);
}

/** Markers grouped per branch into bins about BIN_PX long at this zoom (pos per pixel); close in, one bin per marker. */
export function binsAt(layout: TreeLayout, posPerPx: number): TreeBin[] {
  const detail = detailAt(posPerPx);
  const width = Math.max(1, Math.ceil(posPerPx * BIN_PX));
  const bins: TreeBin[] = [];
  const open = new Map<string, TreeBin>();
  const cells = new Map<TreeBin, number>();
  for (const m of layout.markers) {
    const cell = Math.floor(m.pos / width);
    let bin = open.get(m.branchId);
    if (!bin || cells.get(bin) !== cell) {
      bin = {
        branchId: m.branchId,
        lane: m.lane,
        startPos: m.pos,
        endPos: m.pos,
        count: 0,
        kinds: {},
        top: null,
        topMarker: null,
        aiKnown: 0,
        aiGuess: 0,
        share: 0
      };
      cells.set(bin, cell);
      open.set(m.branchId, bin);
      bins.push(bin);
    }
    bin.count++;
    bin.endPos = m.pos;
    bin.kinds[m.key] = (bin.kinds[m.key] ?? 0) + 1;
    if (m.entry.author === 'ai') {
      if (m.entry.confidence === 'known') {
        bin.aiKnown++;
      } else {
        bin.aiGuess++;
      }
    }
    if (shown(detail, m.key) && (!bin.top || rank(m.key) < rank(bin.top))) {
      bin.top = m.key;
      bin.topMarker = m;
    }
  }
  // Cell edges can leave two badges one position apart: fold neighbours whose badges are nearer than a bin into one.
  const folded: TreeBin[] = [];
  const last = new Map<string, TreeBin>();
  for (const b of bins) {
    const prev = last.get(b.branchId);
    const a = prev?.topMarker;
    const c = b.topMarker;
    if (prev && a && c && c.pos - a.pos < width) {
      prev.endPos = b.endPos;
      prev.count += b.count;
      prev.aiKnown += b.aiKnown;
      prev.aiGuess += b.aiGuess;
      for (const [k, n] of Object.entries(b.kinds)) {
        prev.kinds[k] = (prev.kinds[k] ?? 0) + n;
      }
      if (b.top && prev.top && rank(b.top) < rank(prev.top)) {
        prev.top = b.top;
        prev.topMarker = c;
      }
      continue;
    }
    folded.push(b);
    last.set(b.branchId, b);
  }
  const busiest = Math.max(1, ...folded.map(b => b.count));
  folded.forEach(b => (b.share = b.count / busiest));
  return folded;
}

/**
 * Text rows for notable entries only, at least ROW_GAP pixels apart at this
 * zoom; nearer notable entries fold into "more" on the most important one.
 */
export function rowsAt(
  layout: TreeLayout,
  posPerPx: number,
  text: (entry: ContextEntry, key: string, branchName: string) => string
): TreeRow[] {
  const gap = (detailAt(posPerPx) === 'far' ? ROW_GAP_FAR : ROW_GAP) * posPerPx;
  const names = new Map(layout.lanes.map(l => [l.branchId, l.name]));
  const notable = layout.markers
    .filter(m => NOTABLE.has(m.key))
    .sort((a, b) => rank(a.key) - rank(b.key) || b.pos - a.pos);
  const rows: TreeRow[] = [];
  for (const m of notable) {
    const near = rows.find(r => Math.abs(r.marker.pos - m.pos) < gap);
    if (near) {
      near.more++;
    } else {
      rows.push({
        marker: m,
        key: m.key,
        text: text(m.entry, m.key, names.get(m.branchId) ?? ''),
        more: 0
      });
    }
  }
  return rows.sort((a, b) => a.marker.pos - b.marker.pos);
}

/** The geometry `pickTarget` needs, in pixels along the content (`px` maps a pos to it). */
export interface PickGeometry {
  labelX: number;
  laneX(lane: number): number;
  px(pos: number): number;
  /** How near a pointer must be to a badge, in pixels. */
  reach: number;
  /** The drawn text rows and sticky branch names, with their y. */
  rows: [TreeRow, number][];
  stickies: [string, number][];
  bins: TreeBin[];
}

export type PickTarget =
  | { kind: 'row'; marker: TreeMarker }
  | { kind: 'marker'; marker: TreeMarker }
  | { kind: 'branch'; branchId: string }
  | { kind: 'scrub'; branchId: string };

/** The curve's samples from (x0, y0) to (x1, y1), as the renderer's bump curve (control points at the middle along y). */
function curvePoints(x0: number, y0: number, x1: number, y1: number) {
  const ym = (y0 + y1) / 2;
  const pts: [number, number][] = [];
  for (let i = 0; i <= 16; i++) {
    const s = i / 16;
    const u = 1 - s;
    pts.push([
      x0 * (u * u * u + 3 * u * u * s) + x1 * (3 * u * s * s + s * s * s),
      y0 * u * u * u + ym * 3 * u * u * s + ym * 3 * u * s * s + y1 * s * s * s
    ]);
  }
  return pts;
}

/**
 * What a press at (x, y) means, as the prototype: a text row (jump and drag), a
 * drawn badge (jump), a lane, connector or branch name (select that branch), else
 * a scrub on the lane under the pointer, or on the viewed branch.
 */
export function pickTarget(
  layout: TreeLayout,
  g: PickGeometry,
  x: number,
  y: number,
  viewedBranchId: string,
  hidden: ReadonlySet<string>
): PickTarget {
  if (x >= g.labelX - 6) {
    for (const [r, ry] of g.rows) {
      if (Math.abs(ry - y) <= 12) {
        return { kind: 'row', marker: r.marker };
      }
    }
    for (const [branchId, sy] of g.stickies) {
      if (Math.abs(sy - y) <= 8) {
        return { kind: 'branch', branchId };
      }
    }
    return { kind: 'scrub', branchId: viewedBranchId };
  }
  let best: TreeMarker | null = null;
  let bestD = g.reach;
  for (const b of g.bins) {
    const m = b.topMarker;
    if (!m || PLAIN.has(m.key) || hidden.has(iconKey(m.key))) {
      continue;
    }
    const d = Math.hypot(g.laneX(m.lane) - x, g.px(m.pos) - y);
    if (d <= bestD) {
      best = m;
      bestD = d;
    }
  }
  if (best) {
    return { kind: 'marker', marker: best };
  }
  const WIDTH = 3;
  let line: { branchId: string; d: number } | null = null;
  const near = (branchId: string, d: number) => {
    if (d <= WIDTH + 3 && (!line || d < line.d)) {
      line = { branchId, d };
    }
  };
  for (const l of layout.lanes) {
    const top = g.px(l.lastPos);
    const bottom = g.px(l.firstPos);
    if (y >= top - WIDTH && y <= bottom + WIDTH) {
      near(l.branchId, Math.abs(g.laneX(l.lane) - x));
    }
  }
  for (const c of layout.connectors) {
    const y0 = g.px(c.fromPos);
    const pts = curvePoints(
      g.laneX(c.fromLane),
      y0,
      g.laneX(c.toLane),
      connectorEnd(y0, g.px(c.toPos))
    );
    near(
      c.branchId,
      Math.min(...pts.map(([px, py]) => Math.hypot(px - x, py - y)))
    );
  }
  if (line) {
    return {
      kind: 'branch',
      branchId: (line as { branchId: string }).branchId
    };
  }
  const gap = g.laneX(1) - g.laneX(0);
  const under = layout.lanes.find(
    l =>
      Math.abs(g.laneX(l.lane) - x) <= gap / 2 &&
      y >= g.px(l.lastPos) &&
      y <= g.px(l.firstPos)
  );
  return { kind: 'scrub', branchId: under?.branchId ?? viewedBranchId };
}
