import type { NotebookCell, RebuiltState } from 'blaym-notebook-types';
import type { ContextEntry } from '../../viewer/context';
import { diff, rowDiff } from '../../viewer/diff';
import { baseTick, createBaseCache } from '../../viewer/diffbase';

const cell = (cellId: string, code: string, hash?: string): NotebookCell =>
  ({
    cellId,
    cellType: 'code',
    code,
    revision: 1,
    metadata: {},
    outputs: hash
      ? [
          {
            runId: 'r',
            items: [{ outputType: 'stream', contentHash: hash }]
          }
        ]
      : []
  }) as unknown as NotebookCell;

const state = (cells: NotebookCell[]): RebuiltState =>
  ({ notebook: { path: 'n.ipynb', metadata: {}, cells } }) as RebuiltState;

describe('viewer diff', () => {
  test('marks added, deleted with its old index, moved, changed lines and changed outputs', () => {
    const base = state([
      cell('a', 'x = 1'),
      cell('gone', 'old'),
      cell('b', 'l1\nl2\nl3', 'h1'),
      cell('c', 'same'),
      cell('d', 'same')
    ]);
    const shown = state([
      cell('a', 'x = 1'),
      cell('b', 'l1\nL2\nl3', 'h2'),
      cell('d', 'same'),
      cell('c', 'same'),
      cell('new', 'fresh')
    ]);
    const r = diff(base, shown);
    expect(r.cells.has('a')).toBe(false);
    expect(r.cells.get('new')?.added).toBe(true);
    expect(r.deleted.map(d => [d.cell.cellId, d.index])).toEqual([['gone', 1]]);
    expect(r.cells.get('b')).toMatchObject({
      codeChanged: true,
      changedLines: [1],
      outputsChanged: true
    });
    const moved = ['c', 'd'].filter(id => r.cells.get(id)?.moved);
    expect(moved).toHaveLength(1);
  });

  test("an item's before and after give line ops, an added and a deleted cell; the base is the previous entry", async () => {
    const before = state([
      cell('a', 'one\ntwo\nthree'),
      cell('gone', 'old'),
      cell('z', 'tail')
    ]);
    const after = state([
      cell('a', 'one\nTWO\nthree'),
      cell('z', 'tail'),
      cell('new', 'fresh')
    ]);
    const r = diff(before, after);
    expect(r.cells.get('a')?.lines).toEqual([
      { op: 'keep', text: 'one' },
      { op: 'del', text: 'two' },
      { op: 'add', text: 'TWO' },
      { op: 'keep', text: 'three' }
    ]);
    expect(r.cells.get('new')?.added).toBe(true);
    expect(r.deleted.map(d => [d.cell.cellId, d.index])).toEqual([['gone', 1]]);
    expect(diff(state([]), after).cells.get('a')?.added).toBe(true);

    const entry = (tick: number): ContextEntry => ({
      tick,
      timeMs: tick,
      kind: 'edit',
      author: 'person',
      confidence: 'known',
      cellId: null,
      runId: null
    });
    const entries = [entry(3), entry(5), entry(8)];
    expect(baseTick(entries, 8)).toBe(5);
    expect(baseTick(entries, 3)).toBe(undefined);

    const asked: number[] = [];
    const cache = createBaseCache(
      {
        state: async req => {
          asked.push(req.tick);
          return { status: 'ok', state: state([]) } as never;
        }
      },
      'e'
    );
    await cache.load('b', 9);
    await cache.load('b', 9);
    expect(asked).toEqual([9]);
    expect(cache.peek('b', 9)).toBeDefined();
  });

  test('a row diff of an Edit point gives its lines and the + and − counts', () => {
    const before = state([
      cell('a', 'x = 1\ny = 2\nz = 3'),
      cell('b', 'other')
    ]);
    const after = state([
      cell('a', 'x = 1\ny = 20\nz = 3\nw = 4'),
      cell('b', 'changed')
    ]);
    const r = rowDiff(before, after, 'a');
    expect(r.code).toEqual([
      { op: 'keep', text: 'x = 1' },
      { op: 'del', text: 'y = 2' },
      { op: 'add', text: 'y = 20' },
      { op: 'keep', text: 'z = 3' },
      { op: 'add', text: 'w = 4' }
    ]);
    expect([r.added, r.removed, r.outputsChanged]).toEqual([2, 1, false]);
  });
});
