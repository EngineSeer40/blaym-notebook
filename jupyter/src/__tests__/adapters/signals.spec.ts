import { AuthorMarker } from 'blaym-notebook-core';
import type { AuthorSignal } from 'blaym-notebook-core';
import {
  createSignals,
  createSignalsFor
} from '../../adapters/jupyterlab/signals';
import type { ExecutedLike, Ghost } from '../../adapters/jupyterlab/signals';

jest.mock('@jupyterlab/notebook', () => ({
  NotebookActions: {
    executionScheduled: {
      connect: () => undefined,
      disconnect: () => undefined
    }
  }
}));

const A = { name: 'A' };
const B = { name: 'B' };
type Origin = typeof A;

function setup(ghost?: Ghost) {
  let handler: ((s: unknown, a: ExecutedLike) => void) | undefined;
  let now = 1000;
  const got: AuthorSignal[] = [];
  let typing: ((t: string, o: Origin) => void) | undefined;
  let scheduled: ((id: string, o: Origin) => void) | undefined;
  let selected: { origin: Origin; ids: string[] } = { origin: A, ids: [] };
  let cmdOrigin: Origin | undefined = A;
  const source = createSignalsFor<Origin>({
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
    activeCellId: o => (o === A ? 'c1' : 'cB'),
    commandOrigin: () => cmdOrigin,
    lastGhost: () => ghost
  });
  const signals = source.forOrigin(A);
  const off = signals.onSignal(s => got.push(s));
  return {
    source,
    type: (t: string, o: Origin = A) => typing?.(t, o),
    schedule: (id: string, o: Origin = A) => scheduled?.(id, o),
    select: (ids: string[], origin: Origin = A) => (selected = { origin, ids }),
    commandFrom: (o: Origin | undefined) => (cmdOrigin = o),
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
    // The command listener stays connected for the page's lifetime so an AI
    // command on a closed notebook is still heard (owner's live check 3, 2026-12-11).
    expect(s.has()).toBe(true);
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
    s.run('notebook:run-cell-and-insert-below');
    s.select(['c2', 'c3']);
    s.run('notebook:delete-cell');
    s.run('notebook:paste-cell-below');
    const at = { kind: 'person', confidence: 'known', atMs: 1000 };
    expect(s.got).toEqual([
      { ...at, cellId: 'c5', action: { kind: 'ran' } },
      { ...at, cellId: 'c1', action: { kind: 'added' } },
      { ...at, cellId: 'c1', action: { kind: 'added' } },
      { ...at, cellId: 'c2', action: { kind: 'removed' } },
      { ...at, cellId: 'c3', action: { kind: 'removed' } }
    ]);
    s.off();
  });

  test('a signal reaches only the subscriber of the notebook it came from; a delete selected in another notebook and a command with no origin send nothing', () => {
    const s = setup();
    const a: AuthorSignal[] = [];
    const b: AuthorSignal[] = [];
    s.off();
    s.source.forOrigin(A).onSignal(x => a.push(x));
    s.source.forOrigin(B).onSignal(x => b.push(x));
    s.schedule('c5', A);
    s.type('insertText', A);
    s.run('notebook:insert-cell-below');
    s.select(['c2'], A);
    s.run('notebook:delete-cell');
    s.run('jupyterlab-ai-commands:run-cell', { cellId: 'c8' });
    expect(a.map(x => [x.kind, x.cellId, x.action?.kind])).toEqual([
      ['person', 'c5', 'ran'],
      ['person', 'c1', undefined],
      ['person', 'c1', 'added'],
      ['person', 'c2', 'removed'],
      ['ai', 'c8', 'ran']
    ]);
    expect(b).toEqual([]);
    // signals from B reach B only
    s.schedule('c6', B);
    s.type('insertText', B);
    expect(b.map(x => [x.kind, x.cellId, x.action?.kind])).toEqual([
      ['person', 'c6', 'ran'],
      ['person', 'cB', undefined]
    ]);
    expect(a).toHaveLength(5);
    // the selection was taken in B, the command acts on A
    s.select(['c9'], B);
    s.run('notebook:delete-cell');
    // no origin found
    s.commandFrom(undefined);
    s.run('notebook:insert-cell-below');
    s.run('jupyterlab-ai-commands:run-cell', { cellId: 'c8' });
    expect(a).toHaveLength(5);
    expect(b).toHaveLength(2);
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

describe('JupyterLab author signals: faults of the live checks', () => {
  test('an AI command naming a notebook no panel has yet reaches that notebook once it subscribes within 10 s, never another notebook, and is dropped after 10 s', () => {
    let handler: ((s: unknown, a: ExecutedLike) => void) | undefined;
    let now = 1000;
    let cmdOrigin: Origin | undefined;
    const paths = new Map<Origin, string>([
      [A, 'a.ipynb'],
      [B, 'b.ipynb']
    ]);
    const C = { name: 'C' };
    paths.set(C, 'late.ipynb');
    // `pathOf` is the path of a panel's notebook (the adapter's dependency for holding signals by path)
    const deps = {
      onTyping: () => () => undefined,
      selectionAtInput: () => ({ origin: A, ids: [] as string[] }),
      commands: {
        commandExecuted: {
          connect: (f: any) => void (handler = f),
          disconnect: () => void (handler = undefined)
        }
      },
      clock: { nowMs: () => now },
      activeCellId: () => 'c1',
      commandOrigin: () => cmdOrigin,
      lastGhost: () => undefined,
      pathOf: (o: Origin) => paths.get(o)
    };
    const source = createSignalsFor<Origin>(deps);
    const gotA: AuthorSignal[] = [];
    const gotB: AuthorSignal[] = [];
    const gotC: AuthorSignal[] = [];
    source.forOrigin(A).onSignal(s => gotA.push(s));
    // the AI sets a cell of a closed notebook: no panel has its path yet
    handler?.(null, {
      id: 'jupyterlab-ai-commands:set-cell-content',
      args: { notebookPath: './b.ipynb', cellId: 'cb', content: 'x = 2' }
    });
    handler?.(null, {
      id: 'jupyterlab-ai-commands:set-cell-content',
      args: { notebookPath: 'late.ipynb', cellId: 'cl', content: 'z = 3' }
    });
    now = 6000;
    source.forOrigin(B).onSignal(s => gotB.push(s));
    expect(gotB).toEqual([
      {
        kind: 'ai',
        confidence: 'known',
        atMs: 1000,
        cellId: 'cb',
        content: { code: 'x = 2' }
      }
    ]);
    expect(gotA).toEqual([]);
    // held for 10 s only
    now = 12000;
    source.forOrigin(C).onSignal(s => gotC.push(s));
    expect(gotC).toEqual([]);
  });

  test('Backspace and Enter keydowns in a cell editor send a person typing signal; a Ctrl key combination and a key outside a cell editor do not', async () => {
    let now = 5000;
    const spy = jest.spyOn(Date, 'now').mockImplementation(() => now);
    const node = document.createElement('div');
    node.innerHTML =
      '<div class="jp-Notebook"><div class="jp-Cell"><div class="cm-editor"><div class="cm-content"></div></div></div></div><div class="other"></div>';
    document.body.appendChild(node);
    const panel = {
      node,
      content: { activeCell: { model: { id: 'c1' } }, widgets: [] },
      context: { path: 'a.ipynb' }
    };
    const source = createSignals(
      {
        commands: {
          commandExecuted: {
            connect: () => undefined,
            disconnect: () => undefined
          }
        }
      } as any,
      {
        currentWidget: panel,
        find: (fn: (p: typeof panel) => boolean) =>
          fn(panel) ? panel : undefined
      } as any
    );
    const got: AuthorSignal[] = [];
    const off = source!.forOrigin(panel).onSignal(s => got.push(s));
    const key = (target: Element, init: KeyboardEventInit) =>
      target.dispatchEvent(
        new KeyboardEvent('keydown', { bubbles: true, ...init })
      );
    const editor = node.querySelector('.cm-content') as Element;
    key(editor, { key: 'Backspace' });
    now = 5300;
    key(editor, { key: 'Enter' });
    now = 5600;
    key(editor, { key: 'Backspace', ctrlKey: true });
    now = 5900;
    key(node.querySelector('.other') as Element, { key: 'Enter' });
    expect(got.map(g => [g.kind, g.confidence, g.atMs, g.cellId])).toEqual([
      ['person', 'known', 5000, 'c1'],
      ['person', 'known', 5300, 'c1']
    ]);
    off();
    await new Promise(r => setTimeout(r, 10));
    spy.mockRestore();
  });
});
