import type { ContextEntry } from '../../viewer/context';
import { appendEntries, isVisibleChange, sessions, versions } from '../../viewer/modes';

let tick = 0;
const e = (kind: string, over: Partial<ContextEntry> = {}): ContextEntry => ({
  tick: ++tick,
  timeMs: 1763002106727 + tick * 1000,
  kind,
  author: 'person',
  confidence: 'known',
  cellId: null,
  runId: null,
  ...over
});

describe('viewer version modes', () => {
  test('grouped merges edits of one cell, shows a run, an edge and an unknown kind as one item each', () => {
    const index = [
      e('edit', { cellId: 'c2' }),
      e('edit', { cellId: 'c2' }),
      e('edit', { cellId: 'c2' }),
      e('run_started', { cellId: 'c3', runId: 'r1' }),
      e('text_output', { runId: 'r1' }),
      e('run_ok', { cellId: 'c3', runId: 'r1' }),
      e('edit', { cellId: 'c2' }),
      e('kernel_restart'),
      e('made_up_kind', { author: 'unknown' })
    ];
    const grouped = versions(index, { mode: 'grouped' });
    expect(grouped.map(i => i.summary)).toEqual([
      'edited cell c2 (3 edits)',
      'ran cell c3: ok',
      'edited cell c2',
      'kernel restarted',
      'unknown: made_up_kind'
    ]);
    expect(grouped[0]).toMatchObject({
      firstTick: index[0].tick,
      lastTick: index[2].tick
    });
    expect(grouped[1]).toMatchObject({
      firstTick: index[3].tick,
      lastTick: index[5].tick,
      kind: 'run_ok'
    });
  });

  test('grouped points split an edit on a pause, an author or another cell, and hidden kinds make no item', () => {
    const at = (kind: string, sec: number, over: Partial<ContextEntry> = {}) =>
      e(kind, { timeMs: 1763002106727 + sec * 1000, ...over });
    const index = [
      at('snapshot', 0),
      at('edit', 1, { cellId: 'a' }),
      at('edit', 3, { cellId: 'a' }),
      at('edit', 8, { cellId: 'a' }), // pause over EDIT_PAUSE_MS
      at('edit', 9, { cellId: 'a', author: 'ai' }), // author
      at('edit', 10, { cellId: 'b', author: 'ai' }), // other cell
      at('edit', 11, { cellId: 'a', author: 'ai' }), // another cell between
      at('run_started', 12, { cellId: 'a', runId: 'r1', author: 'ai' }),
      at('chart', 13, { runId: 'r1' }),
      at('run_ok', 14, { cellId: 'a', runId: 'r1', author: 'ai' }),
      at('other', 15),
      at('run_started', 16, { cellId: 'a', runId: 'r2' }),
      at('text_output', 17),
      at('edit', 20, { cellId: 'a', author: 'ai' }),
      at('text_output', 21, { author: 'blaym' }), // a lone output keeps the edit's author
      at('edit', 22, { cellId: 'a', author: 'ai' }),
      at('edit', 30, { cellId: 'a', author: 'person' }),
      at('edit', 31, { cellId: 'a', author: 'unknown' }),
      at('edit', 32, { cellId: 'a', author: 'person' })
    ];
    const items = versions(index, { mode: 'grouped' });
    expect(items.map(i => [i.kind, i.firstTick, i.lastTick])).toEqual([
      ['edit', index[1].tick, index[2].tick],
      ['edit', index[3].tick, index[3].tick],
      ['edit', index[4].tick, index[4].tick],
      ['edit', index[5].tick, index[5].tick],
      ['edit', index[6].tick, index[6].tick],
      ['run_ok', index[7].tick, index[9].tick],
      ['edit', index[13].tick, index[15].tick],
      ['edit', index[16].tick, index[18].tick]
    ]);
    expect(items[items.length - 1].author).toBe('person');
  });

  test('appendEntries appends in order, ignores held ticks, allows other branches ticks between and signals a contradiction', () => {
    const held = [e('edit', { tick: 1 }), e('edit', { tick: 2 })];
    const more = [e('edit', { tick: 2 }), e('run_ok', { tick: 3 })];
    const ok = appendEntries(held, more);
    expect(ok.entries.map(x => x.tick)).toEqual([1, 2, 3]);
    expect(ok.gap).toBe(false);
    expect(appendEntries(held, [e('edit', { tick: 5 })]).gap).toBe(false);
    expect(appendEntries(held, [e('edit', { tick: 1.5 })]).gap).toBe(true);
  });

  test('sessions split at a gap, a kernel start, a snapshot and an idle stretch; count; union the marks', () => {
    const at = (
      kind: string,
      minute: number,
      over: Partial<ContextEntry> = {}
    ) => e(kind, { timeMs: Date.UTC(2025, 10, 13, 2, minute), ...over });
    const index = [
      at('kernel_start', 0),
      at('insert', 1, { cellIndex: 0, cellCount: 2 }),
      at('edit', 2, { cellId: 'c1', cellIndex: 1, cellCount: 2, author: 'ai' }),
      at('run_started', 3, { runId: 'r1' }),
      at('chart', 4, { runId: 'r1' }),
      at('run_ok', 4, { runId: 'r1' }),
      at('gap', 5),
      at('edit', 6, { cellId: 'c1' }),
      at('kernel_restart', 7),
      at('snapshot', 8),
      at('edit', 9, { cellId: 'c1' }),
      at('edit', 50, { cellId: 'c1' })
    ];
    const items = sessions(index, { idleMs: 30 * 60 * 1000 });
    expect(items.map(i => [i.firstTick, i.lastTick])).toEqual([
      [index[0].tick, index[6].tick],
      [index[7].tick, index[7].tick],
      [index[8].tick, index[8].tick],
      [index[9].tick, index[10].tick],
      [index[11].tick, index[11].tick]
    ]);
    expect(items[0].summary).toBe(
      'session · 11-13 02:00 to 02:05 · 1 edit, 1 run, 1 chart, 1 AI change'
    );
    expect(items[0].marks.map(m => m.tone)).toEqual(['added', 'changed']);
    // versions() drops the quiet gap (an edit follows, nothing from outside), so one split less.
    expect(versions(index, { mode: 'sessions' })).toHaveLength(4);
  });

  test('Changes keeps code, changed or unknown runs and restarts, and drops chat and unchanged runs', () => {
    const index = [
      e('chat_prompt', { author: 'person' }),
      e('chat_reply', { author: 'ai' }),
      e('edit', { cellId: 'c1' }),
      e('run_started', { cellId: 'c1', runId: 'a' }),
      e('run_ok', { cellId: 'c1', runId: 'a', outputsChanged: false }),
      e('run_started', { cellId: 'c1', runId: 'b' }),
      e('run_ok', { cellId: 'c1', runId: 'b', outputsChanged: true }),
      e('run_started', { cellId: 'c1', runId: 'c' }),
      e('run_ok', { cellId: 'c1', runId: 'c', outputsChanged: null }),
      e('kernel_restart')
    ];
    const all = versions(index, { mode: 'grouped' });
    expect(all).toHaveLength(7);
    expect(all.filter(isVisibleChange).map(i => i.kind)).toEqual([
      'edit',
      'run_ok',
      'run_ok',
      'kernel_restart'
    ]);
  });
});
