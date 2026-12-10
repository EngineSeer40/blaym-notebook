import type { NotebookCell } from 'blaym-notebook-types';
import { edgeBanner } from '../shell';
import { TEST_IDS } from '../testids';
import { el } from '../dom';
import type { GhostInput } from './types';
import { createCard, updateCard, releaseCard } from './card';
import type { Card } from './card';

/** The nearest ancestor of `el` that scrolls, or `fallback`. */
export function scrollParent(
  el: HTMLElement,
  fallback: HTMLElement
): HTMLElement {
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

interface Book {
  el: HTMLElement;
  head: HTMLElement;
  banners: HTMLElement;
  cells: HTMLElement;
  cards: Map<string, Card>;
  /** The head's own elements, created once and updated in place. */
  label: HTMLElement;
  /** The "now" (back to now) button, shown while looking back, in the tab row. */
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

const LOADING_TAG_MS = 300;

function createBook(): Book {
  const book = el('div', 'bv-book');
  const head = el('div', 'bv-book-head');
  head.setAttribute('data-testid', TEST_IDS.bookHead);
  const banners = el('div', 'bv-banners');
  const cells = el('div', 'bv-book-cells');
  book.append(head, cells);
  const label = el('span', 'bv-label');
  label.setAttribute('data-testid', TEST_IDS.bookLabel);
  const button = el(
    'button',
    'bv-button bv-back-to-now',
    'now'
  ) as HTMLButtonElement;
  button.type = 'button';
  button.setAttribute('data-testid', TEST_IDS.backToNow);
  button.title = 'Back to now: return to the latest state of this branch';
  button.setAttribute('aria-label', 'back to now');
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
      next.setAttribute('data-testid', TEST_IDS.loadingTag);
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
    // The shell's tab row slot holds the button; without one it stays in the head.
    const home = input.nowSlot ?? book.head;
    if (book.button.parentElement !== home) {
      home.append(book.button);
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
