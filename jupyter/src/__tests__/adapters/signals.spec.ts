import { AuthorMarker } from 'blaym-notebook-core';
import type { AuthorSignal } from 'blaym-notebook-core';
import { createSignalsFor } from '../../adapters/jupyterlab/signals';
import type { ExecutedLike, Ghost } from '../../adapters/jupyterlab/signals';

function setup(ghost?: Ghost) {
  let handler: ((s: unknown, a: ExecutedLike) => void) | undefined;
  let now = 1000;
  const got: AuthorSignal[] = [];
  let typing: ((t: string) => void) | undefined;
  let scheduled: ((id: string) => void) | undefined;
  let selected: string[] = [];
  const signals = createSignalsFor({
    onTyping: f => ((typing = f), () => (typing = undefined)),
    onRunScheduled: f => ((scheduled = f), () => (scheduled = undefined)),
    selectionAtInput: () => selected,
    commands: {
      commandExecuted: {
        connect: f => void (handler = f),
        disconnect: () => void (handler = undefined)
      }
    },
    clock: { nowMs: () => now },
    activeCellId: () => 'c1',
    lastGhost: () => ghost
  });
  const off = signals.onSignal(s => got.push(s));
  return {
    type: (t: string) => typing?.(t),
    schedule: (id: string) => scheduled?.(id),
    select: (ids: string[]) => (selected = ids),
    run: (id: string, args?: Record<string, unknown>) =>
      handler?.(null, { id, args }),
    got,
    off,
    at: (t: number) => (now = t),
    has: () => !!handler
  };
}

describe('JupyterLab author signals', () => {
  test('AI tool commands signal ai/known with the cell and content from their arguments, an AI inline accept with the ghost text; other commands do not', () => {
    const s = setup();
    s.run('jupyterlab-ai-commands:set-cell-content', {
      notebookPath: 'a.ipynb',
      cellId: 'c7',
      content: 'x = 1',
      showDiff: false
    });
    s.run('jupyterlab-ai-commands:run-cell', {
      notebookPath: 'a.ipynb',
      cellId: 'c8'
    });
    s.run('jupyterlab-ai-commands:add-cell', {
      notebookPath: 'a.ipynb',
      referenceCellId: 'c8',
      content: 'y = 2',
      cellType: 'code',
      position: 'after'
    });
    s.run('jupyterlab-ai-commands:add-cell', {
      notebookPath: 'a.ipynb',
      content: ''
    });
    s.run('jupyterlab-ai-commands:delete-cell', {
      notebookPath: 'a.ipynb',
      cellId: 'c9'
    });
    s.run('notebook:run-cell');
    expect(s.got).toEqual([
      {
        kind: 'ai',
        confidence: 'known',
        atMs: 1000,
        cellId: 'c7',
        content: { code: 'x = 1' }
      },
      {
        kind: 'ai',
        confidence: 'known',
        atMs: 1000,
        cellId: 'c8',
        action: { kind: 'ran' }
      },
      {
        kind: 'ai',
        confidence: 'known',
        atMs: 1000,
        action: { kind: 'added', code: 'y = 2' }
      },
      {
        kind: 'ai',
        confidence: 'known',
        atMs: 1000,
        cellId: 'c9',
        action: { kind: 'removed' }
      }
    ]);
    s.off();
    expect(s.has()).toBe(false);
    const g = setup({ provider: 'jupyter-ai:chat', text: 'df = load()' });
    g.run('inline-completer:accept');
    expect(g.got).toEqual([
      {
        kind: 'ai',
        confidence: 'known',
        atMs: 1000,
        cellId: 'c1',
        content: { inserted: 'df = load()' }
      }
    ]);
    g.off();
  });

  test('a person running, adding and deleting cells signals person/known actions with the cell ids; paste signals nothing', () => {
    const s = setup();
    s.schedule('c5');
    s.run('notebook:insert-cell-below');
    s.select(['c2', 'c3']);
    s.run('notebook:delete-cell');
    s.run('notebook:paste-cell-below');
    const at = { kind: 'person', confidence: 'known', atMs: 1000 };
    expect(s.got).toEqual([
      { ...at, cellId: 'c5', action: { kind: 'ran' } },
      { ...at, cellId: 'c1', action: { kind: 'added' } },
      { ...at, cellId: 'c2', action: { kind: 'removed' } },
      { ...at, cellId: 'c3', action: { kind: 'removed' } }
    ]);
    s.off();
  });

  test('typing inputs signal person/known, throttled per cell; paste and drop do not', () => {
    const s = setup();
    s.type('insertFromPaste');
    s.type('insertFromDrop');
    expect(s.got).toEqual([]);
    s.type('insertText');
    s.at(1100);
    s.type('deleteContentBackward');
    s.at(1300);
    s.type('historyUndo');
    expect(s.got.map(g => [g.kind, g.confidence, g.atMs])).toEqual([
      ['person', 'known', 1000],
      ['person', 'known', 1300]
    ]);
  });

  test('window boundaries: 0 and 249 ms match on either side, 251 does not', () => {
    for (const [offset, want] of [
      [0, 'person'],
      [249, 'person'],
      [-249, 'person'],
      [251, 'unknown'],
      [-251, 'unknown']
    ] as const) {
      let cb: ((s: AuthorSignal) => void) | undefined;
      const m = new AuthorMarker({
        signals: { onSignal: f => ((cb = f), () => undefined) },
        clock: { nowMs: () => 5000 },
        expect: () => undefined
      });
      cb!({
        kind: 'person',
        confidence: 'known',
        atMs: 5000 + offset,
        cellId: 'c1'
      });
      expect({ offset, hint: m.mark('c1', 5000, 5000).hint }).toEqual({
        offset,
        hint: want
      });
    }
  });
});
