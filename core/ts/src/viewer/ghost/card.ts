import type {
  NotebookCell,
  OutputItem,
  RebuiltState,
  RunState
} from 'blaym-notebook-types';
import { chip } from '../context';
import { UNKNOWN_AUTHOR } from '../authors';
import { promptLink } from '../turns';
import type { CellAuthor } from '../authors';
import { latestOutputs } from '../diff';
import type { CellMark, LineOp } from '../diff';
import { crossfade, spinAfter } from '../crossfade';
import { TEST_IDS } from '../testids';
import { el } from '../dom';
import type { OutputRenderer, GhostInput } from './types';

const KNOWN_OUTPUT_TYPES = new Set([
  'stream',
  'display_data',
  'execute_result',
  'error'
]);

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

interface Overlay {
  mark?: CellMark;
  /** A cell only the base has: a red row at the place it had. */
  ghostRow: boolean;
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

/** A matcher for the query's terms at word starts (a word starts after any non-alphanumeric). */
function matcher(query: string | undefined): RegExp | undefined {
  // Bounded: a pasted blob must not overflow the regular expression engine.
  const terms = (query ?? '')
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 12)
    .map(t => t.slice(0, 64));
  if (!terms.length) {
    return undefined;
  }
  const parts = terms
    .sort((a, b) => b.length - a.length)
    .map(t => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  return new RegExp(`(?<![\\p{L}\\p{N}])(?:${parts.join('|')})`, 'giu');
}

/** Writes `text` into `parent`, each match in a `mark`; text stays text. */
function write(parent: HTMLElement, text: string, re?: RegExp): void {
  if (!re) {
    parent.append(text);
    return;
  }
  let at = 0;
  re.lastIndex = 0;
  for (let m = re.exec(text); m; m = re.exec(text)) {
    parent.append(text.slice(at, m.index), el('mark', 'bv-search-match', m[0]));
    at = m.index + m[0].length;
  }
  parent.append(text.slice(at));
}

function line(cls: string, text: string, re?: RegExp): HTMLElement {
  const span = el('span', cls);
  write(span, text, re);
  return span;
}

/**
 * The code as text; with line ops (a changed, added or deleted cell) a unified
 * diff: kept lines plain, removed lines red with a minus, added lines green with a plus.
 */
function codeBlock(
  cell: NotebookCell,
  overlay: Overlay | undefined,
  text = cell.code,
  query?: string
): HTMLElement {
  const code = el('pre', 'bv-gcell-code');
  const re = matcher(query);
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
      code.append(line(GUTTER[o.op], o.text, re));
    }
  } else if (mark?.wholeCell) {
    for (const row of cell.code.split('\n')) {
      code.append(line('bv-line bv-line-changed', row, re));
    }
  } else {
    write(code, text, re);
  }
  return code;
}

/** A cell's card and what was last written into it, so an update writes only what differs. */
export interface Card {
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

export function createCard(cellId: string): Card {
  const el0 = el('div', 'bv-gcell');
  el0.tabIndex = 0;
  el0.setAttribute('data-testid', TEST_IDS.ghostCell);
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

export function updateCard(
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
    mark?.lines,
    input.searchQuery
  ]);
  // While moving, the code box holds the target's height so typing never shifts the layout.
  card.code.style.minHeight = input.quick
    ? `${cell.code.split('\n').length}lh`
    : '';
  if (codeSig !== card.codeSig) {
    card.codeSig = codeSig;
    card.code.replaceChildren(
      ...Array.from(codeBlock(cell, overlay, shown, input.searchQuery).childNodes)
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
  side.append(whoChip);
  if (who.author === 'ai' && who.chatTurnId && input.onPrompt) {
    side.append(promptLink(who.chatTurnId, input.onPrompt));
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
export function releaseCard(card: Card): void {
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
