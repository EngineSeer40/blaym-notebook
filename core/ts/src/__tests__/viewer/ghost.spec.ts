/**
 * @jest-environment jsdom
 */
import type { RebuiltState } from 'blaym-notebook-types';
import { createGhost, keepPlace, renderGhostBook } from '../../viewer/ghost';
import { createFocus } from '../../viewer/focus';
import type { Session } from '../../viewer/session';

const state = (): RebuiltState =>
  ({
    schemaVersion: 2,
    position: { branchId: 'b', tick: 9, lastEventTick: 9, branchCount: 9 },
    notebook: {
      path: 'n.ipynb',
      metadata: {},
      cells: [
        {
          cellId: 'c1',
          cellType: 'code',
          code: '<img src=x onerror=alert(1)>\nx = 1',
          revision: 1,
          metadata: {},
          runCount: 3,
          outputs: [
            {
              runId: 'r1',
              items: [
                {
                  outputType: 'stream',
                  mimeTypes: ['text/plain'],
                  contentHash: 'h1',
                  preview: 'hello',
                  truncated: true,
                  sizeBytes: 4096
                },
                {
                  outputType: 'made_up',
                  mimeTypes: [],
                  contentHash: 'h2',
                  preview: '',
                  truncated: false,
                  sizeBytes: 1
                }
              ]
            }
          ]
        }
      ]
    },
    runs: [
      {
        runId: 'r1',
        cellId: 'c1',
        cellRevision: 1,
        runCount: 3,
        codeLink: 'by_time',
        status: 'ok',
        startedTick: 5
      }
    ]
  }) as unknown as RebuiltState;

describe('viewer ghost book', () => {
  test('shows In/Out numbers, code as text, run status and a placeholder for an unknown output', () => {
    const target = document.createElement('div');
    const focused: string[] = [];
    renderGhostBook(target, {
      state: state(),
      header: 'notebook at x · tick 9',
      loading: false,
      focusedCell: null,
      onFocus: id => focused.push(id)
    });
    const text = target.textContent ?? '';
    expect(text).toContain('In [3]:');
    expect(text).toContain('Out [3]:');
    expect(text).toContain('ok · matched by time');
    expect(text).toContain('truncated');
    expect(text).toContain('unknown output (made_up)');
    expect(target.querySelector('.bv-gcell-code')?.textContent).toBe(
      '<img src=x onerror=alert(1)>\nx = 1'
    );
    expect(target.querySelector('img')).toBeNull();
    target.querySelector<HTMLElement>('.bv-gcell')?.click();
    expect(focused).toEqual(['c1']);
  });

  test('re-rendering into the same target keeps unchanged cells and edits only what changed', () => {
    const cell = (id: string, code: string) => ({
      cellId: id,
      cellType: 'code',
      code,
      revision: 1,
      metadata: {},
      outputs: []
    });
    const make = (cells: unknown[]) => {
      const s = state();
      (s.notebook as unknown as { cells: unknown[] }).cells = cells;
      return s;
    };
    const target = document.createElement('div');
    const input = (cells: unknown[]) => ({
      state: make(cells),
      header: 'h',
      loading: false,
      focusedCell: null,
      onFocus: () => undefined
    });
    renderGhostBook(
      target,
      input([cell('c1', 'a'), cell('c2', 'b'), cell('c3', 'c')])
    );
    const at = (id: string) =>
      target.querySelector(`[data-cell-id="${id}"]`) as HTMLElement;
    const [c1, c2, c3] = [at('c1'), at('c2'), at('c3')];
    const c1Html = c1.outerHTML;
    renderGhostBook(
      target,
      input([cell('c1', 'a'), cell('c4', 'd'), cell('c2', 'b2')])
    );
    expect(at('c1')).toBe(c1);
    expect(c1.outerHTML).toBe(c1Html);
    expect(at('c2')).toBe(c2);
    expect(c2.querySelector('.bv-gcell-code')?.textContent).toBe('b2');
    expect(c3.isConnected).toBe(false);
    expect(c1.nextElementSibling).toBe(at('c4'));
    expect(at('c4').nextElementSibling).toBe(c2);
  });

  it('selecting a point scrolls to and marks its cell', () => {
    jest.useFakeTimers();
    const owner = createFocus('b', () => undefined);
    const view = {
      shown: { tick: 9, result: { status: 'ok', state: { ...state(), kernel: {}, gaps: [], chat: [] } } },
      mode: 'lookingBack',
      branchId: 'b',
      freshness: 'fresh'
    };
    const session = {
      focus: owner.store,
      view: () => view,
      subscribe: () => () => undefined,
      switching: () => false,
      continueBlocked: () => undefined,
      defaultBranchName: () => 'x'
    } as unknown as Session;
    const target = document.createElement('div');
    target.style.overflowY = 'auto';
    document.body.append(target);
    const scrollTo = jest.fn();
    target.scrollTo = scrollTo;
    const rect = jest
      .spyOn(HTMLElement.prototype, 'getBoundingClientRect')
      .mockImplementation(function (this: HTMLElement) {
        const top = this.hasAttribute('data-cell-id') ? 900 : 0;
        return { top, bottom: top + 40, height: 40 } as DOMRect;
      });
    const ghost = createGhost(target, session);
    ghost.setEntries([
      {
        tick: 9,
        timeMs: 1,
        kind: 'insert',
        author: 'unknown',
        confidence: null,
        cellId: 'c1',
        runId: null
      }
    ] as never);
    owner.store.select({ firstTick: 9, lastTick: 9, kind: 'insert' });
    const card = target.querySelector('[data-cell-id="c1"]') as HTMLElement;
    expect(scrollTo).toHaveBeenCalledTimes(1);
    expect(card.classList.contains('bv-followed')).toBe(true);
    jest.advanceTimersByTime(700);
    expect(card.classList.contains('bv-followed')).toBe(false);
    rect.mockRestore();
    jest.useRealTimers();
  });

  it('marks each word-start match of the search query in a cell code, keeps its text, and clears with the query', () => {
    const code = 'fig_contour = 1\nN_CONTOURS = 2\nrecontoured = 3';
    const s = state();
    (s.notebook as unknown as { cells: unknown[] }).cells = [
      { cellId: 'c1', cellType: 'code', code, revision: 1, metadata: {}, outputs: [] }
    ];
    const owner = createFocus('b', () => undefined);
    const view = {
      shown: { tick: 9, result: { status: 'ok', state: { ...s, kernel: {}, gaps: [], chat: [] } } },
      mode: 'lookingBack',
      branchId: 'b',
      freshness: 'fresh'
    };
    const session = {
      focus: owner.store,
      view: () => view,
      subscribe: () => () => undefined,
      switching: () => false,
      continueBlocked: () => undefined,
      defaultBranchName: () => 'x'
    } as unknown as Session;
    const target = document.createElement('div');
    const ghost = createGhost(target, session);
    ghost.setEntries([]);
    ghost.refresh();
    const marks = () =>
      Array.from(target.querySelectorAll('mark.bv-search-match')).map(
        m => m.textContent
      );
    expect(marks()).toEqual([]);
    owner.store.setSearchQuery('contour');
    expect(marks()).toEqual(['contour', 'CONTOUR']);
    expect(target.querySelector('.bv-gcell-code')?.textContent).toBe(code);
    owner.store.setSearchQuery('');
    expect(marks()).toEqual([]);
    expect(target.querySelector('.bv-gcell-code')?.textContent).toBe(code);
  });
});

describe('keepPlace', () => {
  it('keeps the anchor, else the nearest earlier cell, else the top', () => {
    const before = ['a', 'b', 'c', 'd'];
    expect(keepPlace(before, 2, new Set(['a', 'b', 'c']))).toBe('c');
    expect(keepPlace(before, 2, new Set(['a', 'd']))).toBe('a');
    expect(keepPlace(before, 2, new Set(['d']))).toBeUndefined();
  });
});
