/**
 * The tree view of the side panel: branch lanes with event badges, newest at
 * the top, drawn as SVG. Only the visible section plus a margin is in the
 * page. A click or a drag on a lane, badge or text row moves through
 * `focus.goto` (one request per animation frame) and selects the entry; hover
 * shows a tooltip. Reads the layout and the focus state; changes nothing but
 * through the session. Vertical only in this version.
 */
import { curveBumpY, line } from 'd3';
import type { ContextEntry } from '../context';
import { LABELS } from '../context';
import { cellName } from '../cellname';
import type { CellNamer } from '../cellname';
import { renderIcon } from '../icons';
import type { Session } from '../session';
import type { Timelines } from '../timelines';
import type { VersionMode } from '../modes';
import { TEST_IDS } from '../testids';
import { formatTime } from '../versions';
import { SLOW_DRAG_POINTS_PER_S } from '../frames';
import type { Frames } from '../frames';
import { svg as node } from '../dom';
import {
  ANIMATE_MS,
  CHAR_PX,
  DRAG_HOLD_MS,
  DRAG_PX,
  DRAG_WINDOW_MS,
  EMPTY_WIDTH,
  FAR,
  ICON,
  IN_FLIGHT,
  LANE_GAP,
  LANE_ORIGIN,
  MARGIN,
  PAD,
  REACH,
  ROW_ICON,
  START_STEP,
  ZOOM_BUTTON,
  itemOf,
  markIcon
} from './constants';
import { bindKeys } from './keys';
import { buildLegend } from './legend';
import {
  PLAIN,
  binsAt,
  iconKey,
  connectorEnd,
  layoutTree,
  pickTarget,
  rowsAt
} from './layout';
import type { TreeBin, TreeLayout, TreeMarker, TreeRow } from './layout';
import { createOverview } from './overview';
import {
  alongOf,
  centerOff,
  clampOff,
  contentLength,
  edgeSpeed,
  fitStep,
  followOff,
  offForAnchor,
  offScreen,
  posOf,
  zoomStep
} from './viewport';
import type { Viewport } from './viewport';

export interface TreeOptions {
  /** Opening zoom in pixels per position, and the opening scroll: `oldest`, or an offset in pixels (default: the newest end). For the harness. */
  zoom?: number;
  scroll?: 'oldest' | number;
  /** Told when the playhead is moving (a drag, key steps) and when the pointer is released. */
  frames?: Frames;
  /** The kinds switched off in the Legend, as remembered, and where to remember a change. */
  /** Opens with the Legend showing. For the harness. */
  legend?: boolean;
  hidden?: string[];
  onHiddenChange?(hidden: string[]): void;
  /** Told when the present (the viewed branch's newest point) goes out of or into the window. */
  onPresentOff?(off: boolean): void;
}

export interface TreeView {
  /** Reads the branches and entries again, then draws. */
  update(): void;
  /** Draws again, for when the tree has just become visible; keeps the scroll position. */
  refresh(): void;
  /** Sets the grouping and draws again. */
  setMode(mode: VersionMode): void;
  /** Scrolls the present (the viewed branch's newest point) into view. */
  showPresent(): void;
}

export function createTree(
  target: HTMLElement,
  session: Session,
  timelines: Pick<Timelines, 'branches' | 'own' | 'viewed'>,
  nameCell: CellNamer = (_id, index) => cellName(undefined, index),
  options: TreeOptions = {}
): TreeView {
  let layout: TreeLayout = {
    markers: [],
    lanes: [],
    connectors: [],
    laneCount: 0,
    size: 0,
    steps: new Map(),
    stepTicks: new Map(),
    lineMarkers: new Map()
  };
  let bins: TreeBin[] = [];
  let stickies: [string, number][] = [];
  const hidden = new Set(options.hidden ?? []);
  let rows: TreeRow[] = [];
  let rowY = new Map<TreeRow, number>();
  let scrub: { branchId: string; marker: TreeMarker; tick: number } | null =
    null;
  let mode: VersionMode = 'grouped';
  let scrubbing = false;
  // Drag speed: when each point was crossed lately, the line index last at, and the last crossing.
  const crossings: number[] = [];
  let lineAt = -1;
  let lastCross = 0;
  let dragged = false;
  // The press on a marker or branch lane, a click until it moves.
  let press:
    | {
        marker?: TreeMarker;
        branchId: string;
        x: number;
        y: number;
        moved: boolean;
      }
    | undefined;
  let raf = 0;
  let dirty = false;
  let sent: number | undefined;
  let hoveredTick: number | undefined;
  // Scroll and zoom: `off` is the window's start along the content.
  let step = options.zoom ?? START_STEP;
  let off = 0;
  let opened = false;
  let anim: { from: number; to: number; t0: number } | null = null;
  // True after a key or click selection (and at the start): the playhead is kept in view. A manual scroll clears it, and never moves the playhead.
  let reveal = true;
  let lastClientY: number | undefined;
  let requested: { tick: number; at: number } | undefined;

  target.replaceChildren();
  const root = document.createElement('div');
  root.className = 'bv-tree-root';
  const bar = document.createElement('div');
  bar.className = 'bv-tree-bar';
  const button = (text: string, label: string) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'bv-tree-btn';
    b.textContent = text;
    b.title = label;
    b.setAttribute('aria-label', label);
    return b;
  };
  const zoomOut = button('\u2212', 'Zoom out');
  const zoomIn = button('+', 'Zoom in');
  zoomIn.setAttribute('data-testid', TEST_IDS.treeZoomIn);
  const fit = button('fit', 'Fit the whole history');
  fit.setAttribute('data-testid', TEST_IDS.treeFit);
  const legendBtn = button('Legend', 'Show the marker kinds');
  legendBtn.setAttribute('aria-pressed', String(options.legend === true));
  bar.append(zoomOut, zoomIn, fit, legendBtn);
  const body = document.createElement('div');
  body.className = 'bv-tree-body';
  const win = document.createElement('div');
  win.className = 'bv-tree-win';
  const ovHost = document.createElement('div');
  ovHost.className = 'bv-ov';
  const overview = createOverview(ovHost);
  const scroll = document.createElement('div');
  scroll.className = 'bv-tree-scroll';
  scroll.setAttribute('data-testid', TEST_IDS.treeScroll);
  const inner = document.createElement('div');
  inner.className = 'bv-tree-inner';
  const svg = node('svg', { width: '100%' }, 'bv-tree-svg');
  svg.setAttribute('role', 'img');
  svg.setAttribute('aria-label', 'branch tree');
  const tip = document.createElement('div');
  tip.className = 'bv-tree-tip';
  tip.hidden = true;
  const empty = document.createElement('p');
  empty.className = 'bv-muted bv-version-empty';
  empty.textContent = 'No history yet.';
  const legend = document.createElement('div');
  legend.className = 'bv-tree-legend';
  legend.hidden = options.legend !== true;
  inner.append(svg, tip);
  scroll.append(inner);
  win.append(scroll, legend);
  body.append(win, ovHost);
  root.append(bar, body);
  target.append(root);

  /** The window over the content, for the mapping. */
  const vp = (): Viewport => ({
    size: layout.size,
    step,
    length: scroll.clientHeight || 600,
    pad: PAD,
    up: true
  });
  const now = () => window.performance.now();

  const geo = () => ({
    labelX: LANE_ORIGIN + Math.max(0, layout.laneCount - 1) * LANE_GAP + 30,
    laneX: (lane: number) => LANE_ORIGIN + lane * LANE_GAP,
    width: scroll.clientWidth || EMPTY_WIDTH
  });

  const rowText = (entry: ContextEntry, key: string, branch: string) => {
    if (key === 'branch') {
      return branch;
    }
    const kind = key === 'ai_edit' || key === 'edit_start' ? 'edit' : key;
    const label = LABELS[kind] ?? LABELS[entry.kind] ?? entry.kind;
    return entry.cellId &&
      /^(chart|table|run_error)$/.test(LABELS[kind] ? kind : entry.kind)
      ? `${label} · ${nameCell(entry.cellId, entry.cellIndex)}`
      : label;
  };

  /** The viewed branch: the one selection, shared with the branch dropdown. */
  const selectedBranch = () => session.view().branchId;

  /** The marker at or before `tick` on the branch's line, for the playhead. */
  function playheadMarker(): TreeMarker | null {
    const view = session.view();
    if (view.tick === undefined) {
      return null;
    }
    const tick = view.tick;
    const covering = layout.markers.find(
      m =>
        m.firstTick <= tick &&
        tick <= m.tick &&
        layout.stepTicks.get(m.branchId)?.includes(tick)
    );
    if (covering) {
      return covering;
    }
    let best: TreeMarker | null = null;
    for (const m of layout.markers) {
      if (m.tick <= view.tick && (!best || m.tick >= best.tick)) {
        best = m;
      }
    }
    return best;
  }

  /** The newest point of the viewed branch: the present. */
  function presentMarker(): TreeMarker | null {
    const branch = selectedBranch();
    let best: TreeMarker | null = null;
    for (const m of layout.markers) {
      if (m.branchId === branch && (!best || m.tick >= best.tick)) {
        best = m;
      }
    }
    return best;
  }
  let reportedOff = false;

  function draw(): void {
    if (layout.size === 0) {
      target.replaceChildren(empty);
      return;
    }
    if (empty.parentElement) {
      target.replaceChildren(root);
    }
    const v = vp();
    const s = {
      px: (pos: number) => alongOf(v, pos),
      height: contentLength(v)
    };
    const g = geo();
    const viewTop = off;
    const viewBottom = viewTop + v.length;
    const lo = viewTop - MARGIN;
    const hi = viewBottom + MARGIN;
    const sel = selectedBranch();
    inner.style.setProperty('height', `${s.height}px`);
    svg.setAttribute('height', String(s.height));
    scroll.scrollTop = off;
    const out: SVGElement[] = [];
    const curve = line().curve(curveBumpY);

    // Lanes and connectors: every one grey, the selected branch last and in the highlight.
    const lanePaths: [boolean, SVGElement][] = [];
    const ends = new Map<string, number>();
    for (const c of layout.connectors) {
      const y0 = s.px(c.fromPos);
      const yEnd = connectorEnd(y0, s.px(c.toPos));
      ends.set(c.branchId, yEnd);
      if (Math.max(y0, yEnd) < lo || Math.min(y0, yEnd) > hi) {
        continue;
      }
      const d = curve([
        [g.laneX(c.fromLane), y0],
        [g.laneX(c.toLane), yEnd]
      ]);
      lanePaths.push([
        c.branchId === sel,
        node('path', { d: d ?? '' }, 'bv-tree-lane')
      ]);
    }
    for (const l of layout.lanes) {
      const yBottom = ends.get(l.branchId) ?? s.px(l.firstPos);
      const yTop = s.px(l.lastPos);
      if (yBottom < lo || yTop > hi) {
        continue;
      }
      const laneLine = node(
        'line',
        {
          x1: g.laneX(l.lane),
          x2: g.laneX(l.lane),
          y1: Math.min(hi, yBottom),
          y2: Math.max(lo, yTop)
        },
        'bv-tree-lane'
      );
      laneLine.setAttribute('data-branch', l.branchId);
      lanePaths.push([l.branchId === sel, laneLine]);
    }
    for (const [isSel, p] of lanePaths.sort((a, b) => +a[0] - +b[0])) {
      if (isSel) {
        p.classList.add('bv-tree-lane-sel');
      }
      out.push(p);
    }

    // Badges.
    const selected = session.focus.get().selected;
    const tick = (b: TreeBin, pos: number) => {
      const y = s.px(pos);
      if (y < lo || y > hi) {
        return;
      }
      const x = g.laneX(b.lane);
      const t = node(
        'line',
        { x1: x - 7, x2: x + 7, y1: y, y2: y },
        'bv-tree-tick'
      );
      if (b.branchId === sel) {
        t.classList.add('bv-tree-lane-sel');
      }
      out.push(t);
    };
    for (const b of bins) {
      const m = b.topMarker;
      // No icon at this zoom (or switched off): a small tick keeps the stop visible.
      if (!m || PLAIN.has(m.key) || hidden.has(iconKey(m.key))) {
        if (Object.keys(b.kinds).some(k => !PLAIN.has(k))) {
          tick(b, b.startPos);
          if (b.endPos !== b.startPos) {
            tick(b, b.endPos);
          }
        }
        continue;
      }
      const y = s.px(m.pos);
      if (y < lo || y > hi) {
        continue;
      }
      const x = g.laneX(m.lane);
      if (selected && selected.firstTick === m.tick) {
        out.push(node('circle', { cx: x, cy: y, r: 14 }, 'bv-tree-ring'));
      }
      const icon = renderIcon(
        markIcon(m.key),
        m.entry.author,
        m.entry.confidence,
        ICON
      );
      icon.setAttribute('x', String(x - ICON / 2));
      icon.setAttribute('y', String(y - ICON / 2));
      icon.classList.add('bv-tree-badge');
      icon.setAttribute('data-tick', String(m.tick));
      icon.setAttribute('data-testid', TEST_IDS.treeMarker);
      out.push(icon);
    }

    // Branches whose first marker is below the window but whose lane is in it keep their names in a strip at the bottom edge.
    const sticky = layout.lanes.filter(
      l =>
        l.parentBranchId &&
        s.px(l.firstPos) > viewBottom &&
        s.px(l.lastPos) < viewBottom
    );
    const stripTop = viewBottom - (sticky.length ? sticky.length * 16 + 8 : 0);

    // Text rows: a small kind icon, the text (the branch name in its own style), "+N" for what was folded in.
    const textX = g.labelX + ROW_ICON - 2;
    const maxChars = Math.max(6, Math.floor((g.width - textX - 10) / CHAR_PX));
    rowY = new Map();
    for (const r of rows) {
      const y = s.px(r.marker.pos);
      if (y < lo || y > hi) {
        continue;
      }
      if (y > stripTop - 8 || hidden.has(r.key)) {
        continue;
      }
      rowY.set(r, y);
      const isSel = r.marker.branchId === sel;
      const icon = renderIcon(
        markIcon(r.key),
        r.marker.entry.author,
        r.marker.entry.confidence,
        ROW_ICON
      );
      icon.setAttribute('x', String(g.labelX - 4));
      icon.setAttribute('y', String(y - ROW_ICON / 2));
      out.push(icon);
      const text = node(
        'text',
        { x: textX, y },
        `bv-tree-row${r.key === 'branch' ? ' bv-tree-branch' : ''}${isSel ? ' bv-tree-row-sel' : ''}`
      );
      text.setAttribute('data-tick', String(r.marker.tick));
      text.setAttribute('data-testid', TEST_IDS.treeMarker);
      text.setAttribute('data-branch', r.marker.branchId);
      const room = r.more ? maxChars - 5 : maxChars;
      text.textContent =
        r.text.length > room ? `${r.text.slice(0, room - 1)}…` : r.text;
      if (r.more) {
        const more = node('tspan', {}, 'bv-tree-more');
        more.textContent = `  +${r.more}`;
        text.append(more);
      }
      out.push(text);
    }
    stickies = sticky.map((l, i) => [l.branchId, stripTop + 12 + i * 16]);
    if (sticky.length) {
      out.push(
        node(
          'rect',
          {
            x: g.labelX - 8,
            y: stripTop,
            width: Math.max(0, g.width - g.labelX + 8),
            height: viewBottom - stripTop
          },
          'bv-tree-strip'
        )
      );
      sticky.forEach((l, i) => {
        const name = node(
          'text',
          { x: g.labelX, y: stripTop + 12 + i * 16 },
          `bv-tree-row bv-tree-sticky${l.branchId === sel ? ' bv-tree-row-sel' : ''}`
        );
        name.setAttribute('data-branch', l.branchId);
        name.textContent = l.name;
        out.push(name);
      });
    }

    // The playhead: a line across and a handle on the viewed branch's lane.
    const head = scrub?.marker ?? playheadMarker();
    overview.draw({
      layout,
      selectedBranchId: sel,
      headPos: head?.pos,
      window: [posOf(v, off), posOf(v, off + v.length)]
    });
    const present = presentMarker();
    const presentOff = !!present && !!offScreen(v, off, present.pos);
    if (presentOff !== reportedOff) {
      reportedOff = presentOff;
      options.onPresentOff?.(presentOff);
    }
    if (head) {
      const y = s.px(head.pos);
      out.push(
        node('line', { x1: 0, x2: g.width, y1: y, y2: y }, 'bv-tree-head'),
        node(
          'circle',
          { cx: g.laneX(head.lane), cy: y, r: 7 },
          'bv-tree-handle'
        )
      );
    }
    svg.replaceChildren(...out);
  }

  /** The bins and rows at the current zoom. */
  function relayout(): void {
    bins = binsAt(layout, 1 / step, hidden);
    rows = rowsAt(layout, 1 / step, rowText);
  }

  function update(): void {
    layout = layoutTree(
      { branches: timelines.branches() },
      id => timelines.own(id),
      mode
    );
    if (!opened && layout.size > 0) {
      opened = true;
      const v = vp();
      step = Math.max(fitStep(v.size, v.length, PAD), step);
      off = clampOff(
        { ...v, step },
        options.scroll === 'oldest' ? 1e9 : (options.scroll ?? 0)
      );
    }
    relayout();
    draw();
  }

  // Pointer: find what is under it, then scrub, select or show a tooltip.
  const at = (ev: PointerEvent) => {
    const r = inner.getBoundingClientRect();
    return { x: ev.clientX - r.left, y: ev.clientY - r.top };
  };

  /** What a press or hover at a point means; the geometry is the last drawing's. */
  const pick = (x: number, y: number) => {
    const g = geo();
    return pickTarget(
      layout,
      {
        labelX: g.labelX,
        laneX: g.laneX,
        px: pos => alongOf(vp(), pos),
        reach: REACH,
        rows: [...rowY],
        stickies,
        bins
      },
      x,
      y,
      selectedBranch(),
      hidden
    );
  };

  /** Asks for a frame of the loop. */
  function kick(): void {
    if (!raf) {
      raf = window.requestAnimationFrame(loop);
    }
  }

  /** Draws in the next frame. */
  function invalidate(): void {
    dirty = true;
    kick();
  }

  const lineTicks = () => timelines.viewed().map(e => e.tick);

  /** The point one step from `base` along the viewed branch's whole line (`dir` 1 is newer); undefined past the ends. */
  function nextPoint(
    base: number | undefined,
    dir: 1 | -1
  ): TreeMarker | undefined {
    const points = layout.lineMarkers.get(session.view().branchId) ?? [];
    return dir > 0
      ? points.find(m => base !== undefined && m.tick > base)
      : [...points].reverse().find(m => base === undefined || m.tick < base);
  }

  /** Moves the viewed branch's playhead one point along its line and selects it. Returns false at the end. */
  function stepTick(dir: 1 | -1): boolean {
    const view = session.view();
    const base =
      requested && now() - requested.at < IN_FLIGHT
        ? requested.tick
        : view.tick;
    const point = nextPoint(base, dir);
    if (point === undefined) {
      return false;
    }
    requested = { tick: point.tick, at: now() };
    reveal = true;
    options.frames?.moving();
    session.focus.goto(view.branchId, point.tick);
    session.focus.select(itemOf(point));
    return true;
  }

  function animateTo(to: number): void {
    const clamped = clampOff(vp(), to);
    if (Math.abs(clamped - off) > 1) {
      anim = { from: off, to: clamped, t0: now() };
      kick();
    } else {
      anim = null;
      off = clamped;
      invalidate();
    }
  }

  function scrollNow(to: number): void {
    anim = null;
    off = clampOff(vp(), to);
    invalidate();
  }

  /** After a key or click selection: keep the playhead inside the inner margin; off the window altogether, animate back. */
  function followHead(): void {
    const head = playheadMarker();
    if (!reveal || !head || scrubbing) {
      return;
    }
    const r = followOff(vp(), off, head.pos);
    if (r.jump) {
      animateTo(r.off);
    } else if (r.off !== off) {
      scrollNow(r.off);
    }
  }

  function zoomAt(factor: number, anchor: number): void {
    const v = vp();
    const pos = posOf(v, off + anchor);
    step = zoomStep(v, factor);
    anim = null;
    off = offForAnchor(vp(), pos, anchor);
    relayout();
    invalidate();
  }

  /** The one loop: scrub requests, animation, edge scrolling and drawing. */
  function loop(): void {
    raf = 0;
    if (scrubbing && dragged && now() - lastCross < DRAG_HOLD_MS) {
      options.frames?.moving(dragSpeed() < SLOW_DRAG_POINTS_PER_S);
    }
    if (scrub && scrub.tick !== sent) {
      sent = scrub.tick;
      session.focus.goto(scrub.branchId, scrub.tick);
    }
    if (anim) {
      const k = Math.min(1, (now() - anim.t0) / ANIMATE_MS);
      off = anim.from + (anim.to - anim.from) * (1 - Math.pow(1 - k, 3));
      dirty = true;
      if (k >= 1) {
        anim = null;
      }
    }
    if (scrubbing && scrub && lastClientY !== undefined) {
      const v = vp();
      const a = lastClientY - scroll.getBoundingClientRect().top;
      const sp = edgeSpeed(v.length, a);
      const to = clampOff(v, off + sp * 24);
      if (sp && to !== off) {
        anim = null;
        off = to;
        dirty = true;
        scrubTo(scrub.branchId, off + a);
      }
    }
    if (dirty) {
      dirty = false;
      draw();
    }
    if (anim || scrubbing) {
      kick();
    }
  }

  function showTip(m: TreeMarker | null): void {
    if (!m) {
      tip.hidden = true;
      return;
    }
    const e = m.entry;
    const who =
      e.author === 'person'
        ? 'user'
        : e.author === 'unknown'
          ? ''
          : e.author === 'ai'
            ? 'AI'
            : e.author;
    tip.textContent = [
      LABELS[e.kind] ?? e.kind,
      formatTime(e.timeMs),
      who && (e.confidence === 'guess' ? `${who} · guess` : who)
    ]
      .filter(Boolean)
      .join(' · ');
    tip.hidden = false;
    tip.style.setProperty('left', `${geo().labelX}px`);
    tip.style.setProperty('top', `${alongOf(vp(), m.pos) + 14}px`);
  }

  function hover(m: TreeMarker | null): void {
    showTip(m);
    if (m?.tick !== hoveredTick) {
      hoveredTick = m?.tick;
      session.focus.hover(m ? itemOf(m) : null);
    }
  }

  /** Points crossed a second over the last `DRAG_WINDOW_MS`; 0 with fewer than two crossings. */
  function dragSpeed(): number {
    const t = now();
    while (crossings.length && t - crossings[0] > DRAG_WINDOW_MS) {
      crossings.shift();
    }
    const n = crossings.length;
    return n < 2
      ? 0
      : ((n - 1) * 1000) / Math.max(1, crossings[n - 1] - crossings[0]);
  }

  function scrubTo(branchId: string, y: number): void {
    const line = layout.lineMarkers.get(branchId) ?? [];
    const pos = posOf(vp(), y);
    let at = -1;
    line.forEach((m, i) => {
      if (at < 0 || Math.abs(m.pos - pos) < Math.abs(line[at].pos - pos)) {
        at = i;
      }
    });
    const marker = at >= 0 ? line[at] : undefined;
    if (marker && marker.tick !== scrub?.tick) {
      if (scrub) {
        // Not the first press: the playhead is being dragged.
        dragged = true;
        lastCross = now();
        for (let i = Math.abs(at - lineAt); i > 0; i--) {
          crossings.push(lastCross);
        }
      }
      lineAt = at;
      scrub = { branchId, marker, tick: marker.tick };
      invalidate();
    }
  }

  /** Starts a drag scrub on a branch at y. */
  function startScrub(ev: PointerEvent, branchId: string, y?: number): void {
    scrubbing = true;
    lastClientY = ev.clientY;
    kick();
    sent = undefined;
    scrub = null;
    dragged = false;
    crossings.length = 0;
    inner.setPointerCapture(ev.pointerId);
    hover(null);
    if (y !== undefined) {
      scrubTo(branchId, y);
    }
  }

  /** The moment on a branch's line nearest the playhead's tick (the newest when live). */
  function selectBranch(branchId: string): void {
    const line = layout.lineMarkers.get(branchId) ?? [];
    const at = session.view().tick ?? Infinity;
    let best: TreeMarker | undefined;
    for (const m of line) {
      if (!best || Math.abs(m.tick - at) < Math.abs(best.tick - at)) {
        best = m;
      }
    }
    if (best) {
      options.frames?.moving();
      session.focus.goto(branchId, best.tick);
      session.focus.select(itemOf(best));
      options.frames?.release();
    }
  }

  inner.addEventListener('pointerdown', ev => {
    if (!layout.size) {
      return;
    }
    const p = at(ev);
    const t = pick(p.x, p.y);
    if (t.kind === 'row') {
      startScrub(ev, t.marker.branchId, alongOf(vp(), t.marker.pos));
    } else if (t.kind === 'marker' || t.kind === 'branch') {
      // A click until the pointer moves more than DRAG_PX; then a drag on that branch.
      press = {
        marker: t.kind === 'marker' ? t.marker : undefined,
        branchId: t.kind === 'marker' ? t.marker.branchId : t.branchId,
        x: ev.clientX,
        y: ev.clientY,
        moved: false
      };
      startScrub(ev, press.branchId);
    } else {
      startScrub(ev, t.branchId, p.y);
    }
  });
  inner.addEventListener('pointermove', ev => {
    const p = at(ev);
    lastClientY = ev.clientY;
    if (scrubbing && press && !press.moved) {
      if (Math.hypot(ev.clientX - press.x, ev.clientY - press.y) <= DRAG_PX) {
        return;
      }
      press.moved = true;
    }
    if (scrubbing && (scrub || press)) {
      scrubTo((scrub ?? press!).branchId, p.y);
      return;
    }
    const t = layout.size ? pick(p.x, p.y) : null;
    hover(t && t.kind === 'marker' ? t.marker : null);
  });
  const release = () => {
    if (!scrubbing) {
      return;
    }
    scrubbing = false;
    reveal = true;
    options.frames?.release();
    const clicked = press && !press.moved ? press : undefined;
    press = undefined;
    if (clicked?.marker) {
      session.focus.goto(clicked.marker.branchId, clicked.marker.tick);
      session.focus.select(itemOf(clicked.marker));
    } else if (clicked) {
      selectBranch(clicked.branchId);
    } else if (scrub) {
      const done = scrub;
      scrub = null;
      session.focus.select(itemOf(done.marker));
      if (done.tick !== sent) {
        session.focus.goto(done.branchId, done.tick);
      }
    }
    invalidate();
  };
  inner.addEventListener('pointerup', release);
  inner.addEventListener('pointercancel', () => {
    // A cancelled press is not a click.
    if (press) {
      press.moved = true;
    }
    release();
  });
  inner.addEventListener('pointerleave', () => hover(null));

  // Wheel scrolls; ctrl+wheel (also a trackpad pinch) and shift+wheel (gentler) zoom around the pointer.
  scroll.addEventListener(
    'wheel',
    ev => {
      ev.preventDefault();
      const unit = ev.deltaMode === 1 ? 16 : 1;
      if (ev.ctrlKey || ev.shiftKey) {
        zoomAt(
          Math.exp(-ev.deltaY * unit * (ev.ctrlKey ? 0.01 : 0.0025)),
          ev.clientY - scroll.getBoundingClientRect().top
        );
        return;
      }
      reveal = false;
      scrollNow(off + ev.deltaY * unit);
    },
    { passive: false }
  );
  const zoomFromMiddle = (factor: number) => zoomAt(factor, vp().length / 2);
  zoomIn.addEventListener('click', () => zoomFromMiddle(ZOOM_BUTTON));
  zoomOut.addEventListener('click', () => zoomFromMiddle(1 / ZOOM_BUTTON));
  fit.addEventListener('click', () => {
    const v = vp();
    step = fitStep(v.size, v.length, PAD);
    anim = null;
    off = 0;
    relayout();
    invalidate();
  });
  overview.onPick((pos, animate) => {
    reveal = false;
    const to = centerOff(vp(), pos);
    if (animate && Math.abs(to - off) > FAR) {
      animateTo(to);
    } else {
      scrollNow(to);
    }
  });

  bindKeys({
    session,
    root,
    hasLayout: () => layout.size > 0,
    stepTick,
    lineTicks,
    now,
    reveal: () => {
      reveal = true;
    },
    setRequested: r => {
      requested = r;
    }
  });

  buildLegend(legend, legendBtn, hidden, options.onHiddenChange, () => {
    relayout();
    invalidate();
  });

  const onMoved = () => {
    if (requested && session.view().tick === requested.tick) {
      requested = undefined;
    }
    followHead();
    invalidate();
  };
  // A selection made elsewhere (the Changes tab) brings the playhead into view too.
  let seenSelected = session.focus.get().selected;
  session.focus.subscribe(f => {
    if (f.selected !== seenSelected) {
      seenSelected = f.selected;
      reveal = true;
    }
    invalidate();
  });
  session.subscribe(onMoved);

  return {
    update,
    setMode(next: VersionMode) {
      mode = next;
      update();
    },
    refresh() {
      draw();
    },
    showPresent() {
      const present = presentMarker();
      if (present) {
        animateTo(centerOff(vp(), present.pos));
      }
    }
  };
}
