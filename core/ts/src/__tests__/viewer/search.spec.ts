/**
 * @jest-environment jsdom
 */
import type { SearchHit } from 'blaym-notebook-types';
import type { ContextEntry } from '../../viewer/context';
import { createFocus } from '../../viewer/focus';
import { SEARCH_PAUSE_MS, createSearch, hitRows } from '../../viewer/search';

const entry = (tick: number, cellId: string | null): ContextEntry => ({
  tick,
  timeMs: tick * 1000,
  kind: 'edit',
  author: 'person',
  confidence: null,
  cellId,
  runId: null
});

describe('search hits to rows', () => {
  it('folds hits of one (branch, tick, kind), lists newest first and names the click target', () => {
    const hit = (branchId: string, tick: number, kind: SearchHit['kind']) => ({
      branchId,
      tick,
      kind,
      snippet: `${branchId}-${tick}-${kind}`
    });
    const rows = hitRows(
      [
        hit('b1', 3, 'code'),
        hit('b1', 3, 'code'),
        hit('b2', 9, 'chart_text'),
        hit('b1', 3, 'chat')
      ],
      (b, t) => (b === 'b2' && t === 9 ? entry(9, 'c4') : undefined)
    );
    expect(rows.map(r => `${r.branchId}:${r.tick}:${r.kind}`)).toEqual([
      'b2:9:chart_text',
      'b1:3:code',
      'b1:3:chat'
    ]);
    expect(rows[0]).toMatchObject({ cellId: 'c4', timeMs: 9000 });
    expect(rows[1]).toMatchObject({ cellId: null, timeMs: null });
  });

  it('publishes the trimmed field text as the focus searchQuery after the pause, and clears it to empty', async () => {
    const owner = createFocus('b', () => undefined);
    const timers: Array<{ fn: () => void; ms: number; live: boolean }> = [];
    const scheduler = {
      setTimeout(fn: () => void, ms: number) {
        const t = { fn, ms, live: true };
        timers.push(t);
        return () => {
          t.live = false;
        };
      }
    };
    const pause = async () => {
      for (const t of timers.splice(0)) {
        if (t.live) {
          t.fn();
        }
      }
      await Promise.resolve();
    };
    const view = createSearch(document.createElement('div'), {
      client: { search: async () => ({ hits: [] }) } as never,
      explorationId: 'e',
      session: { focus: owner.store, view: () => ({}) } as never,
      timelines: { own: () => [], branches: () => [] } as never,
      scheduler
    });
    view.setQuery('  contour ');
    await pause();
    expect(SEARCH_PAUSE_MS).toBeGreaterThan(0);
    expect(owner.store.get().searchQuery).toBe('contour');
    view.setQuery('');
    await pause();
    expect(owner.store.get().searchQuery).toBe('');
  });
});
