/**
 * The ghost book: the shown `RebuiltState` as read-only cells, in the style of
 * the landing-page mock-up. A code cell is a rounded card: a muted `In [n]:`
 * column, the code as text, the author chip
 * and the run status; its outputs sit under a top border with `Out [n]:`.
 * Everything from history goes in as text. Nothing here runs recorded code.
 * Output rendering goes through one hook (`renderOutput`), so rich output can
 * replace the text preview later without touching the cell.
 */
import type {
  NotebookCell,
  OutputItem,
  RebuiltState,
  RunState
} from 'blaym-notebook-types';
import { chip } from './context';
import type { ContextEntry } from './context';
import { authors, SHOW_AUTHORS, UNKNOWN_AUTHOR } from './authors';
import type { CellAuthor } from './authors';
import type { CellNamer } from './cellname';
import { baseTick } from './diffbase';
import type { IFocusItem } from './focus';
import type { BaseCache } from './diffbase';
import { diff, latestOutputs } from './diff';
import type { CellMark, DiffResult, LineOp } from './diff';
import type { HostLive } from './host';
import { crossfade, spinAfter } from './crossfade';
import { SKIP_LAG_MS, TYPE_PACE, pendingChars, typeStep } from './frames';
import type { Frames } from './frames';
import type { Session } from './session';
import { edgeBanner } from './shell';
import { formatTime } from './versions';

const CHANGE_KINDS = new Set([
  'edit',
  'insert',
  'delete',
  'move',
  'type',
  'outside'
]);

const KNOWN_OUTPUT_TYPES = new Set([
  'stream',
  'display_data',
  'execute_result',
  'error'
]);

/** Draws one output item into `mount`. The default shows the preview as text. */
export type OutputRenderer = ((
  item: OutputItem,
  mount: HTMLElement,
  /** `still` asks for a picture instead of an interactive chart (the changes row). */
  mode?: { still?: boolean }
) => void) & {
  /** Frees what the renderer holds for a mount that is dropped (fetches, blob URLs). */
  release?(mount: HTMLElement): void;
  /** Settles when the mount's content has loaded and decoded (or at once when there is nothing to wait for). */
  ready?(mount: HTMLElement): Promise<void>;
};

export interface GhostInput {
  /** The state to show; undefined shows a calm "loading" or "nothing to show" line. */
  state?: RebuiltState;
  /** Why there is no state, when there is none. */
  unavailable?: string;
  /** One line over the cells, for example "notebook at 11-12 14:03:20". */
  header: string;
  /** The tick shown, kept on the header label as `data-tick` (not displayed). */
  tick?: number;
  /** A newer state is on its way; the cells shown are the previous ones. */
  loading: boolean;
  focusedCell: string | null;
  onFocus(cellId: string): void;
  /** Absent when the host cannot scroll its notebook (the direct page). */
  onShow?: (cellId: string) => void;
  renderOutput?: OutputRenderer;
  /** The diff against a base state, drawn over the cells. Absent: no marks. */
  diff?: GhostDiff;
  /** Who made each cell's latest change; a cell not in it is unknown. */
  authors?: ReadonlyMap<string, CellAuthor>;
  /** Present while looking back: the header's "back to now" button calls it. */
  onBackToNow?: () => void;
  /** Calm notes over the cells: a restart, a gap, a change from outside. */
  banners?: readonly EdgeNote[];
  /** The same cell names the Changes rows use, shown small beside `In [n]`. */
  cellName?: CellNamer;
  /** A quick frame: the code to show per cell (typing in), and no author chips. */
  quick?: { code: ReadonlyMap<string, string> };
}

export interface EdgeNote {
  /** The icon kind (see `icons.ts`). */
  kind: string;
  text: string;
}

const GAP_REASONS: Record<string, string> = {
  no_client: 'no editor was open',
  kernel_restart: 'the kernel restarted',
  server_unavailable: 'the server was not available',
  source_closed: 'the source was closed',
  switched_off: 'recording was switched off',
  unknown: 'reason not known'
};

/**
 * The edge notes for `state`. `range` is the shown version item (or the tick
 * alone); `latestChangeTick` is the tick of the latest change to the notebook,
 * and `timeAt` finds the time of a tick.
 */
export function edgeNotes(
  state: RebuiltState,
  range: { firstTick: number; lastTick: number },
  latestChangeTick: number | undefined,
  timeAt: (tick: number) => number | undefined
): EdgeNote[] {
  const notes: EdgeNote[] = [];
  const restart = state.kernel.lastRestart;
  if (restart && state.runs.some(r => r.startedTick < restart.tick)) {
    const what = restart.reason === 'crash' ? 'crashed' : 'restarted';
    notes.push({
      kind: 'kernel_restart',
      text: `kernel ${what} · outputs above are from before the ${restart.reason === 'crash' ? 'crash' : 'restart'}`
    });
  }
  for (const g of state.gaps) {
    // Blaym's own restart, or a closed gap with no change from outside after it: nothing was lost, so no note.
    const quiet =
      g.reason === 'kernel_restart' ||
      (g.endedTick !== undefined &&
        !(
          state.lastOutsideChange &&
          state.lastOutsideChange.tick >= g.startedTick
        ));
    if (
      !quiet &&
      g.startedTick <= range.lastTick &&
      (g.endedTick === undefined || g.endedTick >= range.firstTick)
    ) {
      notes.push({
        kind: 'gap',
        text: `recording gap · ${GAP_REASONS[g.reason] ?? 'reason not known'}`
      });
    }
  }
  const outside = state.lastOutsideChange;
  if (
    outside &&
    (outside.tick === latestChangeTick ||
      (outside.tick >= range.firstTick && outside.tick <= range.lastTick))
  ) {
    const ms = timeAt(outside.tick);
    notes.push({
      kind: 'outside',
      text: `changed outside the editor${ms === undefined ? '' : ` · ${formatTime(ms)}`}`
    });
  }
  return notes;
}

const AUTHOR_TEXT: Record<string, string> = {
  person: 'user',
  ai: 'AI',
  outside: 'outside',
  blaym: 'Blaym',
  unknown: 'unknown'
};

/** The cell's author chip: "user", "AI", "AI guess", "outside" or a muted "unknown". */
function authorChip(a: CellAuthor): HTMLElement {
  const text = AUTHOR_TEXT[a.author] ?? a.author;
  const guess = a.confidence === 'guess';
  const tone =
    a.author === 'person' ? 'you' : a.author === 'ai' ? 'ai' : 'plain';
  const c = chip(guess && a.author === 'ai' ? 'AI guess' : text, tone);
  if (a.author === 'unknown') {
    c.classList.add('bv-chip-unknown');
  }
  if (guess) {
    c.classList.add('bv-chip-guess');
  }
  return c;
}

/** The marks over the shown cells: the shown notebook is the newer one, the base the state just before the change. */
export interface GhostDiff {
  result: DiffResult;
}

interface Overlay {
  mark?: CellMark;
  /** A cell only the base has: a red row at the place it had. */
  ghostRow: boolean;
}

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string
): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (className) {
    e.className = className;
  }
  if (text !== undefined) {
    e.textContent = text;
  }
  return e;
}

function sizeText(bytes: number): string {
  return bytes < 1024
    ? `${bytes} B`
    : bytes < 1024 * 1024
      ? `${(bytes / 1024).toFixed(1)} KB`
      : `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

// Colour codes; also a bare `[31m` left where the ESC byte was lost.
const stripAnsi = (text: string): string =>
  text.replace(
    /\u001b\[[0-9;]*[A-Za-z]|[\u001b\ufffd]\[\d+(?:;\d+)*m|\u001b/g,
    ''
  );

/** The default output renderer: the preview as text, or a labelled placeholder. */
export const renderOutputText: OutputRenderer = (item, mount) => {
  mount.setAttribute('data-output-type', item.outputType);
  if (!KNOWN_OUTPUT_TYPES.has(item.outputType)) {
    mount.append(
      el('div', 'bv-placeholder', `unknown output (${item.outputType})`)
    );
  } else if (item.preview === '') {
    const kinds = item.mimeTypes.join(', ') || item.outputType;
    mount.append(el('div', 'bv-placeholder', `no text version · ${kinds}`));
  } else {
    mount.append(el('pre', 'bv-out-text', stripAnsi(item.preview)));
  }
  if (item.truncated) {
    mount.append(
      el(
        'div',
        'bv-truncated',
        `truncated · full size ${sizeText(item.sizeBytes)}`
      )
    );
  }
};

function latestRun(runs: RunState[], cellId: string): RunState | undefined {
  let best: RunState | undefined;
  for (const r of runs) {
    if (r.cellId === cellId && (!best || r.startedTick >= best.startedTick)) {
      best = r;
    }
  }
  return best;
}

function runStatus(run: RunState): HTMLElement {
  const s = el(
    'div',
    `bv-run-status bv-run-${run.status}`,
    run.codeLink === 'by_time' ? `${run.status} · matched by time` : run.status
  );
  if (run.codeLink === 'by_time') {
    s.title = 'The code was taken from the editor when the run started.';
  }
  return s;
}

/** The kind of left edge a cell gets, and the plain words for it; none when unmarked. */
function overlayClass(o: Overlay): { cls: string; note: string } | undefined {
  if (o.ghostRow) {
    return { cls: 'bv-mark-removed bv-mark-ghost', note: 'deleted' };
  }
  const m = o.mark;
  if (!m) {
    return undefined;
  }
  if (m.added) {
    return { cls: 'bv-mark-added', note: 'added' };
  }
  const notes = [
    m.moved ? 'moved' : '',
    m.outputsChanged ? 'outputs changed' : ''
  ].filter(Boolean);
  return m.moved || m.codeChanged || m.outputsChanged
    ? { cls: 'bv-mark-changed', note: notes.join(' · ') }
    : undefined;
}

const GUTTER: Record<LineOp['op'], string> = {
  keep: 'bv-line',
  del: 'bv-line bv-line-del',
  add: 'bv-line bv-line-add'
};

/**
 * The code as text; with line ops (a changed, added or deleted cell) a unified
 * diff: kept lines plain, removed lines red with a minus, added lines green with a plus.
 */
function codeBlock(
  cell: NotebookCell,
  overlay: Overlay | undefined,
  text = cell.code
): HTMLElement {
  const code = el('pre', 'bv-gcell-code');
  const mark = overlay?.mark;
  const whole = (op: LineOp['op']): LineOp[] =>
    cell.code.split('\n').map(t => ({ op, text: t }));
  const ops = overlay?.ghostRow
    ? whole('del')
    : mark?.added
      ? whole('add')
      : mark?.lines;
  if (ops) {
    for (const o of ops) {
      code.append(el('span', GUTTER[o.op], o.text));
    }
  } else if (mark?.wholeCell) {
    for (const line of cell.code.split('\n')) {
      code.append(el('span', 'bv-line bv-line-changed', line));
    }
  } else {
    code.textContent = text;
  }
  return code;
}

/** The nearest ancestor of `el` that scrolls, or `fallback`. */
function scrollParent(el: HTMLElement, fallback: HTMLElement): HTMLElement {
  for (let p = el.parentElement; p; p = p.parentElement) {
    const o = getComputedStyle(p).overflowY;
    if (o === 'auto' || o === 'scroll') {
      return p;
    }
  }
  return fallback;
}

/**
 * The cell that keeps the reader's place after a move: the anchor itself if it
 * is still there, else the nearest one above it (in the order before) that is,
 * else undefined (the top).
 */
export function keepPlace(
  before: readonly string[],
  anchorIndex: number,
  after: ReadonlySet<string>
): string | undefined {
  for (let i = Math.min(anchorIndex, before.length - 1); i >= 0; i--) {
    if (after.has(before[i])) {
      return before[i];
    }
  }
  return undefined;
}

/** The reader's place: the cells in order, the top visible one and its distance below the header. */
interface Place {
  order: string[];
  anchor: number;
  offset: number;
}

/** A cell's card and what was last written into it, so an update writes only what differs. */
interface Card {
  el: HTMLElement;
  cellId: string;
  input: GhostInput;
  label: HTMLElement;
  code: HTMLElement;
  side: HTMLElement;
  out?: HTMLElement;
  /** How each output mount was drawn, to upgrade quick ones and to release them. */
  mounts: Map<
    HTMLElement,
    {
      item: OutputItem;
      mode: 'quick' | 'full';
      release?: (m: HTMLElement) => void;
    }
  >;
  /** An output row replaced by a newer one that is still loading; it stays on show until then. */
  swap?: {
    held: { row: HTMLElement; mounts: Card['mounts'] };
    stack: HTMLElement;
    row: HTMLElement;
    flipping: boolean;
  };
  codeSig: string;
  outSig: string;
  baseClass: string;
  /** Position in the book, to flash a card that moved. */
  index: number;
}

/** The persistent book of one target. */
interface Book {
  el: HTMLElement;
  head: HTMLElement;
  banners: HTMLElement;
  cells: HTMLElement;
  cards: Map<string, Card>;
  /** The head's own elements, created once and updated in place. */
  label: HTMLElement;
  /** The "back to now" button, shown while looking back. */
  button: HTMLButtonElement;
  /** The fixed place at the header's end where the loading tag may appear. */
  slot: HTMLElement;
  loadingTimer?: number;
  /** The place taken before cells were replaced, kept while the book shows only a message. */
  place?: Place;
  /** The latest `onBackToNow`, read by the button. */
  onBackToNow?: () => void;
}

const books = new WeakMap<HTMLElement, Book>();

function createCard(cellId: string): Card {
  const el0 = el('div', 'bv-gcell');
  el0.tabIndex = 0;
  const row = el('div', 'bv-gcell-row');
  const label = el('span', 'bv-gcell-label');
  const code = el('pre', 'bv-gcell-code');
  const side = el('div', 'bv-gcell-side');
  row.append(label, code, side);
  el0.append(row);
  const card: Card = {
    el: el0,
    cellId,
    input: undefined as unknown as GhostInput,
    label,
    code,
    side,
    mounts: new Map(),
    codeSig: '',
    outSig: '',
    baseClass: '',
    index: -1
  };
  el0.addEventListener('click', () => {
    // Selecting text in a card is not a click on the card.
    const sel = window.getSelection();
    if (
      sel &&
      !sel.isCollapsed &&
      sel.anchorNode &&
      el0.contains(sel.anchorNode)
    ) {
      return;
    }
    card.input.onFocus(card.cellId);
  });
  el0.addEventListener('keydown', ev => {
    if (ev.key === 'Enter' && ev.target === el0) {
      card.input.onFocus(card.cellId);
    }
  });
  return card;
}

function updateCard(
  card: Card,
  cell: NotebookCell,
  state: RebuiltState,
  input: GhostInput,
  overlay?: Overlay
): void {
  card.input = input;
  card.cellId = cell.cellId;
  const isCode = cell.cellType === 'code';
  const marked = overlay ? overlayClass(overlay) : undefined;
  const cls = `${isCode ? 'bv-gcell' : 'bv-gcell bv-gcell-text'}${
    marked ? ` ${marked.cls}` : ''
  }`;
  const focused = input.focusedCell === cell.cellId;
  // The class is set from scratch only when the marks change, then focus is toggled.
  if (card.baseClass !== cls) {
    card.el.className = cls;
    card.baseClass = cls;
  }
  card.el.classList.toggle('bv-gcell-focused', focused);
  card.el.setAttribute('data-cell-id', cell.cellId);

  const run = isCode ? latestRun(state.runs, cell.cellId) : undefined;
  const count = run?.runCount ?? cell.runCount;
  const n = count === undefined ? ' ' : String(count);
  const label = isCode ? `In [${n}]:` : '';
  const fullName = isCode ? (input.cellName?.(cell.cellId) ?? '') : '';
  const name = /^cell \d+/.exec(fullName)?.[0] ?? fullName;
  const labelSig = `${label}\u0000${name}`;
  if (card.label.getAttribute('data-sig') !== labelSig) {
    card.label.setAttribute('data-sig', labelSig);
    card.label.textContent = label;
    if (name) {
      const tag = el('span', 'bv-gcell-name', name);
      tag.title = name;
      card.label.append(tag);
    }
  }
  if (!isCode) {
    card.label.remove();
  } else if (!card.label.parentElement) {
    card.code.before(card.label);
  }

  const mark = overlay?.mark;
  const shown = input.quick?.code.get(cell.cellId);
  const codeSig = JSON.stringify([
    shown ?? cell.code,
    cell.code,
    overlay?.ghostRow,
    mark?.added,
    mark?.wholeCell,
    mark?.lines
  ]);
  // While moving, the code box holds the target's height so typing never shifts the layout.
  card.code.style.minHeight = input.quick
    ? `${cell.code.split('\n').length}lh`
    : '';
  if (codeSig !== card.codeSig) {
    card.codeSig = codeSig;
    card.code.replaceChildren(
      ...Array.from(codeBlock(cell, overlay, shown).childNodes)
    );
  }

  const side = card.side;
  side.replaceChildren();
  if (marked?.note) {
    side.append(el('span', 'bv-mark-note', marked.note));
  }
  const who = input.authors?.get(cell.cellId) ?? UNKNOWN_AUTHOR;
  const whoChip = authorChip(who);
  whoChip.setAttribute('data-author', who.author);
  if (SHOW_AUTHORS) {
    side.append(whoChip);
  }
  if (who.author === 'ai' && who.chatTurnId) {
    const prompt = el('button', 'bv-link bv-prompt-link', 'prompt ↗');
    prompt.type = 'button';
    prompt.title = 'The prompt that made this change';
    side.append(prompt);
  }
  if (run) {
    side.append(runStatus(run));
  }
  if (input.onShow) {
    const show = el('button', 'bv-link', 'show in notebook');
    show.type = 'button';
    show.addEventListener('click', ev => {
      ev.stopPropagation();
      card.input.onShow?.(card.cellId);
    });
    side.append(show);
  }

  const out = isCode ? latestOutputs(cell) : undefined;
  const pasted =
    !!out &&
    out.runId.startsWith('pasted:') &&
    !state.runs.some(r => r.cellId === cell.cellId);
  const outRun = out && state.runs.find(r => r.runId === out.runId);
  const outN = outRun?.runCount ?? cell.runCount;
  const prev = mark?.outputsChanged ? mark.baseOutputs : undefined;
  const outSig =
    out || prev
      ? JSON.stringify([
          out?.runId,
          outN,
          pasted,
          out?.items.map(i => i.contentHash),
          prev?.items.map(i => i.contentHash),
          !!mark?.outputsChanged
        ])
      : '';
  if (outSig === card.outSig) {
    // A mount drawn as a placeholder gets its content once the book settles.
    if (!input.quick) {
      for (const [mount, rec] of card.mounts) {
        if (rec.mode === 'quick') {
          rec.mode = 'full';
          const draw = input.renderOutput ?? renderOutputText;
          rec.release = draw.release;
          draw(rec.item, mount);
        }
      }
    }
    return;
  }
  if (
    input.quick &&
    card.out &&
    Array.from(card.mounts.values()).some(r => r.mode === 'full')
  ) {
    // While moving, a loaded output stays; the settled frame swaps it for the new one.
    return;
  }
  card.outSig = outSig;
  // A picture on show stays until its replacement has loaded (never when moving: those are placeholders).
  const draw = input.renderOutput ?? renderOutputText;
  const ready = draw.ready;
  let held: NonNullable<Card['swap']>['held'] | undefined;
  const swap = card.swap;
  if (swap) {
    card.swap = undefined;
    if (swap.flipping || input.quick || !ready) {
      // Nearly or fully shown: it becomes plain content, and may itself be held next.
      swap.held.mounts.forEach((rec, m) => rec.release?.(m));
      swap.held.row.remove();
      swap.stack.replaceWith(swap.row);
      clearFade(swap.row);
    } else {
      releaseCard(card);
      swap.row.remove();
      card.out = swap.held.row;
      card.mounts = swap.held.mounts;
      swap.stack.replaceWith(swap.held.row);
      clearFade(swap.held.row);
    }
  }
  if (card.out && ready && !input.quick && (out || prev)) {
    held = { row: card.out, mounts: new Map(card.mounts) };
    card.mounts.clear();
  } else {
    releaseCard(card);
    card.out?.remove();
  }
  card.out = undefined;
  if (!out && !prev) {
    return;
  }
  const row = el('div', 'bv-gcell-row bv-gcell-out');
  const items = el('div', 'bv-out-items');
  const drawItems = (list: readonly OutputItem[], into: HTMLElement) => {
    for (const item of list) {
      const mount = el('div', 'bv-out-item');
      mount.setAttribute('data-content-hash', item.contentHash);
      card.mounts.set(mount, {
        item,
        mode: input.quick ? 'quick' : 'full',
        release: draw.release
      });
      draw(item, mount);
      into.append(mount);
    }
  };
  if (out) {
    row.append(
      el('span', 'bv-gcell-label', `Out [${outN === undefined ? ' ' : outN}]:`)
    );
    if (mark?.outputsChanged) {
      items.classList.add('bv-out-new');
    }
    drawItems(out.items, items);
  } else {
    row.append(el('span', 'bv-gcell-label', 'Out:'));
  }
  // The output this change replaced, folded under the new one and drawn the same way.
  if (prev) {
    const old = el('details', 'bv-out-prev');
    old.append(
      el(
        'summary',
        'bv-out-prev-sum',
        out ? '− previous output' : '− output removed'
      )
    );
    const oldItems = el('div', 'bv-out-items');
    drawItems(prev.items, oldItems);
    old.append(oldItems);
    items.append(old);
  }
  row.append(items);
  card.out = row;
  if (held && ready) {
    const stack = el('div');
    held.row.replaceWith(stack);
    stack.append(held.row, row);
    const mine = { held, stack, row, flipping: false };
    card.swap = mine;
    const loaded = Promise.race([
      Promise.all(Array.from(card.mounts.keys()).map(m => ready(m))),
      new Promise(done => window.setTimeout(done, 4000))
    ]).then(() => {
      mine.flipping = card.swap === mine;
    });
    const stopSpin = spinAfter(stack);
    void crossfade(stack, [held.row], row, loaded).then(() => {
      stopSpin();
      if (card.swap === mine) {
        card.swap = undefined;
        mine.held.mounts.forEach((rec, m) => rec.release?.(m));
        stack.replaceWith(row);
        clearFade(row);
      }
    });
  } else {
    card.el.append(row);
  }
  // Outputs that came with a paste stay marked until the cell's own first run.
  if (pasted) {
    items.append(el('div', 'bv-copied-note', 'output copied with the cell'));
  }
}

/** Releases what the renderer holds for every output mount of a card. */
function releaseCard(card: Card): void {
  for (const [mount, rec] of card.mounts) {
    rec.release?.(mount);
  }
  card.mounts.clear();
  if (card.swap) {
    card.swap.held.mounts.forEach((rec, m) => rec.release?.(m));
    card.swap = undefined;
  }
}

function clearFade(row: HTMLElement): void {
  row.classList.remove('bv-xf-new', 'bv-xf-old', 'bv-xf-gone', 'bv-in');
}

const LOADING_TAG_MS = 300;

function createBook(): Book {
  const book = el('div', 'bv-book');
  const head = el('div', 'bv-book-head');
  const banners = el('div', 'bv-banners');
  const cells = el('div', 'bv-book-cells');
  book.append(head, cells);
  const label = el('span', 'bv-label');
  const button = el(
    'button',
    'bv-button bv-back-to-now',
    'back to now'
  ) as HTMLButtonElement;
  button.type = 'button';
  button.title = 'Return to the latest state of this branch';
  const made: Book = {
    el: book,
    head,
    banners,
    cells,
    cards: new Map(),
    label,
    button,
    slot: el('span', 'bv-loading-slot')
  };
  button.addEventListener('click', () => made.onBackToNow?.());
  return made;
}

/** Shows or hides the loading state of the book in `target` without redrawing it. */
export function setGhostLoading(target: HTMLElement, loading: boolean): void {
  const book = books.get(target);
  if (!book) {
    return;
  }
  const slot = book.slot;
  if (!loading) {
    window.clearTimeout(book.loadingTimer);
    book.loadingTimer = undefined;
    slot.querySelector('.bv-loading-tag')?.remove();
  } else if (book.loadingTimer === undefined && !slot.firstChild) {
    // The cells are never dimmed; the tag shows only if the answer is slow, in a slot that is always there.
    book.loadingTimer = window.setTimeout(() => {
      book.loadingTimer = undefined;
      const next = el('span', 'bv-loading-tag', 'loading');
      next.setAttribute('role', 'status');
      slot.append(next);
    }, LOADING_TAG_MS);
  }
}

/** The top visible card's place in `book`, measured against its scroll box. */
function takePlace(book: Book, target: HTMLElement): Place | undefined {
  const cards = Array.from(book.cards.values())
    .filter(c => c.el.parentElement === book.cells)
    .sort((a, b) => a.index - b.index);
  if (!cards.length) {
    return undefined;
  }
  const box = scrollParent(book.el, target);
  const top = box.getBoundingClientRect().top + book.head.offsetHeight;
  const anchor = Math.max(
    0,
    cards.findIndex(c => c.el.getBoundingClientRect().bottom > top)
  );
  return {
    order: cards.map(c => c.cellId),
    anchor,
    offset: cards[anchor].el.getBoundingClientRect().top - top
  };
}

/** Scrolls so the kept cell sits where the anchor did; the nearest earlier cell if it is gone. */
function restorePlace(book: Book, target: HTMLElement, place: Place): void {
  const keep = keepPlace(
    place.order,
    place.anchor,
    new Set(Array.from(book.cards.values()).map(c => c.cellId))
  );
  const card = Array.from(book.cards.values()).find(c => c.cellId === keep);
  if (!card) {
    return;
  }
  const box = scrollParent(book.el, target);
  const top = box.getBoundingClientRect().top + book.head.offsetHeight;
  box.scrollTop += card.el.getBoundingClientRect().top - top - place.offset;
}

/** Draws `input` into `target`; a target already holding a book is updated by cell id. */
export function renderGhostBook(target: HTMLElement, input: GhostInput): void {
  let book = books.get(target);
  if (!book || target.firstElementChild !== book.el) {
    book = createBook();
    books.set(target, book);
    target.replaceChildren(book.el);
  }
  book.onBackToNow = input.onBackToNow;
  book.label.textContent = input.header;
  if (input.tick !== undefined) {
    book.label.setAttribute('data-tick', String(input.tick));
  } else {
    book.label.removeAttribute('data-tick');
  }
  if (!book.label.parentElement) {
    book.head.append(book.label);
  }
  book.head.toggleAttribute('data-looking-back', !!input.onBackToNow);
  if (input.onBackToNow) {
    if (!book.button.parentElement) {
      book.head.append(book.button);
    }
  } else {
    book.button.remove();
  }
  if (input.banners?.length) {
    book.banners.replaceChildren(
      ...input.banners.map(n => edgeBanner(n.kind, n.text))
    );
    if (book.banners.parentElement !== book.el) {
      book.el.insertBefore(book.banners, book.cells);
    }
  } else {
    book.banners.remove();
  }

  if (book.head.lastElementChild !== book.slot) {
    book.head.append(book.slot);
  }
  setGhostLoading(target, input.loading);
  const cells = book.cells;
  const state = input.state;
  // Replacing cells (or only a message) empties the scroll box and loses its position; keep the place.
  const place = takePlace(book, target) ?? book.place;
  const message = !state
    ? (input.unavailable ?? 'Loading the notebook…')
    : state.notebook.cells.length === 0
      ? 'The notebook had no cells at this moment.'
      : undefined;
  if (!state || message !== undefined) {
    book.place = place;
    book.cards.forEach(releaseCard);
    book.cards.clear();
    cells.replaceChildren(el('p', 'bv-muted', message));
    return;
  }
  const d = input.diff;
  const rows: { key: string; cell: NotebookCell; ghostRow: boolean }[] =
    state.notebook.cells.map(cell => ({
      key: cell.cellId,
      cell,
      ghostRow: false
    }));
  // Cells only the base has go back at the index they had there (base order).
  for (const gone of d?.result.deleted ?? []) {
    rows.splice(Math.min(gone.index, rows.length), 0, {
      key: `ghost:${gone.cell.cellId}`,
      cell: gone.cell,
      ghostRow: true
    });
  }
  const keys = new Set(rows.map(r => r.key));
  for (const [key, card] of book.cards) {
    if (!keys.has(key)) {
      releaseCard(card);
      card.el.remove();
      book.cards.delete(key);
    }
  }
  cells.querySelector(':scope > p')?.remove();
  rows.forEach((row, i) => {
    let card = book.cards.get(row.key);
    if (!card) {
      card = createCard(row.cell.cellId);
      book.cards.set(row.key, card);
    }
    updateCard(
      card,
      row.cell,
      state,
      input,
      d && {
        mark: d.result.cells.get(row.cell.cellId),
        ghostRow: row.ghostRow
      }
    );
    if (cells.children[i] !== card.el) {
      cells.insertBefore(card.el, cells.children[i] ?? null);
    }
    card.index = i;
  });
  book.place = undefined;
  if (place) {
    restorePlace(book, target, place);
  }
}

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
  cellName?: CellNamer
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
