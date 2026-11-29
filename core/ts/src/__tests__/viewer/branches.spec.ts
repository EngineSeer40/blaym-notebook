import type { ContextEntry } from '../../viewer/context';
import { branchRows } from '../../viewer/branches';
import { formatTime } from '../../viewer/versions';

const entry = (tick: number): ContextEntry => ({
  tick,
  timeMs: tick * 60000,
  kind: 'edit',
  author: 'person',
  confidence: null,
  cellId: null,
  runId: null
});

const branch = (
  branchId: string,
  name: string,
  parent: [string, number] | null,
  ownTicks: number[]
) => ({
  branchId,
  name,
  parentBranchId: parent?.[0] ?? null,
  parentTick: parent?.[1] ?? null,
  ownTicks
});

describe('branch dropdown rows', () => {
  it('labels, places and orders the branches and marks the recording one', () => {
    const own: Record<string, ContextEntry[]> = {
      root: [entry(1), entry(2), entry(3)],
      b2: [entry(5)],
      b1: [entry(4)]
    };
    const get = (id: string) => own[id] ?? [];
    const outline = [
      branch('b2', 'later', ['root', 3], [5]),
      branch('b1', 'first', ['root', 2], [4]),
      branch('root', 'root', null, [1, 2, 3])
    ] as never;
    const rows = branchRows(outline, 'b1', get);
    expect(rows.map(r => r.label)).toEqual(['main', 'first', 'later']);
    expect(rows[0].from).toBeUndefined();
    expect(rows[1].from).toBe(`from main at ${formatTime(2 * 60000)}`);
    expect(rows[1].latestMs).toBe(4 * 60000);
    expect(rows.map(r => r.recording)).toEqual([false, true, false]);
    const renamed = branchRows(
      [branch('root', 'trunk', null, [1])] as never,
      'root',
      get
    );
    expect(renamed[0].label).toBe('trunk');
  });
});
