import type {
  AuthorSignal,
  AuthorSignals,
  Clock,
  Disposer
} from 'blaym-notebook-core';

/** A command that ran, as JupyterLab's `commandExecuted` reports it. */
export interface ExecutedLike {
  id: string;
  args?: Readonly<Record<string, unknown>>;
}

/** The part of JupyterLab's command registry the signals need. */
export interface CommandsLike {
  commandExecuted: {
    connect(cb: (sender: unknown, args: ExecutedLike) => void): unknown;
    disconnect(cb: (sender: unknown, args: ExecutedLike) => void): unknown;
  };
}

/** Ghost text of an inline suggestion: the provider that offered it and its text. */
export interface Ghost {
  provider: string;
  text: string;
}

export interface SignalDeps {
  commands: CommandsLike;
  /** Typing input in a notebook cell editor: calls back with the `inputType` of each `beforeinput` event. */
  onTyping?: (cb: (inputType: string) => void) => () => void;
  /** Cells JupyterLab schedules to run (run, run and select next, run all, the menus): calls back with each cell's id. */
  onRunScheduled?: (cb: (cellId: string) => void) => () => void;
  /** The ids of the cells selected at the last keydown or pointerdown, taken before any command that input triggers ran. */
  selectionAtInput?: () => string[];
  clock: Clock;
  /** The id of the cell being edited right now (the active cell of the current notebook), if any. */
  activeCellId: () => string | undefined;
  /** The ghost text most recently seen on screen, if any (it is gone by the time accept runs). */
  lastGhost: () => Ghost | undefined;
  /** Whether an inline completion provider is an AI one; default: its id names AI. */
  isAiProvider?: (providerId: string) => boolean;
}

/** `beforeinput` types that are the user typing; paste, drop and the rest are never one. */
const TYPING_INPUT =
  /^(insertText|insertLineBreak|insertCompositionText|deleteContent\w*|historyUndo|historyRedo)$/;
const TYPING_THROTTLE_MS = 200;

const AI_COMMANDS = 'jupyterlab-ai-commands:';
const SET_CELL_CONTENT = 'jupyterlab-ai-commands:set-cell-content';
/** AI tool commands that are noted as an action on a cell, and the action each is. */
const NOTED: Readonly<Record<string, 'ran' | 'added' | 'removed'>> = {
  'jupyterlab-ai-commands:run-cell': 'ran',
  'jupyterlab-ai-commands:add-cell': 'added',
  'jupyterlab-ai-commands:delete-cell': 'removed'
};
/** Commands the person uses to add cells (the new cell is then the active one). */
const PERSON_ADD = new Set([
  'notebook:insert-cell-above',
  'notebook:insert-cell-below'
]);
/** Commands the person uses to remove the selected cells. */
const PERSON_REMOVE = new Set(['notebook:delete-cell', 'notebook:cut-cell']);
const INLINE_ACCEPT = 'inline-completer:accept';

/** Provider ids that name an AI (for example `jupyter-ai:...`); any other provider is left unmarked. */
export function defaultIsAiProvider(id: string): boolean {
  return /jupyter[-_]?ai|(^|[^a-z])(ai|llm)([^a-z]|$)/i.test(id);
}

/** A string argument of a command, if it has one. */
function arg(e: ExecutedLike, name: string): string | undefined {
  const v = e.args?.[name];
  return typeof v === 'string' ? v : undefined;
}

/**
 * Author signals for JupyterLab, with what the AI wrote so the core can find
 * the edit: an AI tool command gives the cell from its arguments, and
 * `set-cell-content` the cell's whole new code; accepting an inline suggestion
 * from an AI provider gives the active cell and the ghost text it inserted.
 * The command runs in the tab that made the edit. Typing sends a person signal,
 * and so do the person's actions on cells: a run JupyterLab schedules, a cell
 * added with the insert commands and the selected cells removed with delete or
 * cut (paste, duplicate, move and undo send none); anything else (a provider that is not AI, other commands) sends none.
 */
export function createSignalsFor(d: SignalDeps): AuthorSignals {
  const isAi = d.isAiProvider ?? defaultIsAiProvider;
  const aiSignal = (e: ExecutedLike): AuthorSignal | undefined => {
    const atMs = d.clock.nowMs();
    if (e.id.startsWith(AI_COMMANDS)) {
      const code = e.id === SET_CELL_CONTENT ? arg(e, 'content') : undefined;
      const kind = NOTED[e.id];
      if (kind === 'added') {
        // the new cell has no id yet: its content is how it is found
        const added = arg(e, 'content');
        return added
          ? {
              kind: 'ai',
              confidence: 'known',
              atMs,
              action: { kind, code: added }
            }
          : undefined;
      }
      return {
        kind: 'ai',
        confidence: 'known',
        atMs,
        cellId: arg(e, 'cellId'),
        ...(kind === undefined ? {} : { action: { kind } }),
        ...(code === undefined ? {} : { content: { code } })
      };
    }
    const ghost = e.id === INLINE_ACCEPT ? d.lastGhost() : undefined;
    if (ghost === undefined || !isAi(ghost.provider)) {
      return undefined;
    }
    return {
      kind: 'ai',
      confidence: 'known',
      atMs,
      cellId: d.activeCellId(),
      ...(ghost.text === '' ? {} : { content: { inserted: ghost.text } })
    };
  };
  return {
    onSignal(cb): Disposer {
      const handler = (_: unknown, e: ExecutedLike): void => {
        const atMs = d.clock.nowMs();
        if (PERSON_ADD.has(e.id)) {
          const cellId = d.activeCellId();
          if (cellId !== undefined) {
            cb({
              kind: 'person',
              confidence: 'known',
              atMs,
              cellId,
              action: { kind: 'added' }
            });
          }
          return;
        }
        if (PERSON_REMOVE.has(e.id)) {
          for (const cellId of d.selectionAtInput?.() ?? []) {
            cb({
              kind: 'person',
              confidence: 'known',
              atMs,
              cellId,
              action: { kind: 'removed' }
            });
          }
          return;
        }
        const s = aiSignal(e);
        if (s) {
          cb(s);
        }
      };
      d.commands.commandExecuted.connect(handler);
      const lastTyped = new Map<string | undefined, number>();
      const offTyping = d.onTyping?.(inputType => {
        if (!TYPING_INPUT.test(inputType)) {
          return;
        }
        const now = d.clock.nowMs();
        const cellId = d.activeCellId();
        const last = lastTyped.get(cellId);
        if (last !== undefined && now - last < TYPING_THROTTLE_MS) {
          return;
        }
        lastTyped.set(cellId, now);
        cb({ kind: 'person', confidence: 'known', atMs: now, cellId });
      });
      const offRuns = d.onRunScheduled?.(cellId =>
        cb({
          kind: 'person',
          confidence: 'known',
          atMs: d.clock.nowMs(),
          cellId,
          action: { kind: 'ran' }
        })
      );
      return () => {
        d.commands.commandExecuted.disconnect(handler);
        offTyping?.();
        offRuns?.();
      };
    }
  };
}

interface AppLike {
  commands: CommandsLike;
  shell: { currentWidget?: unknown };
}

/** The text a ghost element shows; its line breaks are `<br>` elements. */
function ghostText(node: Node): string {
  if (node.nodeType === Node.TEXT_NODE) {
    return node.nodeValue ?? '';
  }
  if (node.nodeName === 'BR') {
    return '\n';
  }
  return Array.from(node.childNodes).map(ghostText).join('');
}

/** Wires the signals to the real page: the active cell and the ghost text with its provider are read from the DOM and the shell. */
export function createSignals(app?: AppLike): AuthorSignals | undefined {
  if (!app || typeof document === 'undefined') {
    return undefined;
  }
  let ghost: (Ghost & { at: number }) | undefined;
  const look = (): void => {
    const el = document.querySelector('[data-provided-by]');
    const provider = el?.getAttribute('data-provided-by');
    if (el && provider) {
      ghost = { provider, text: ghostText(el), at: Date.now() };
    }
  };
  new MutationObserver(look).observe(document.body, {
    subtree: true,
    childList: true,
    characterData: true,
    attributes: true,
    attributeFilter: ['data-provided-by']
  });
  let selected: string[] = [];
  const widget = () =>
    app.shell.currentWidget as
      | {
          content?: {
            widgets?: { model?: { id?: string } }[];
            isSelectedOrActive?: (c: unknown) => boolean;
          };
        }
      | undefined;
  const lookSelection = (): void => {
    const nb = widget()?.content;
    selected = (nb?.widgets ?? [])
      .filter(c => nb?.isSelectedOrActive?.(c))
      .map(c => c.model?.id ?? '')
      .filter(id => id !== '');
  };
  document.addEventListener('keydown', lookSelection, true);
  document.addEventListener('pointerdown', lookSelection, true);
  return createSignalsFor({
    commands: app.commands,
    selectionAtInput: () => selected,
    onRunScheduled: cb => {
      const on = (
        _: unknown,
        a: { cell: { model?: { id?: string } } }
      ): void => {
        const id = a.cell.model?.id;
        if (id) {
          cb(id);
        }
      };
      // loaded on demand: the module needs a full JupyterLab page
      const loaded = import('@jupyterlab/notebook').then(m => {
        m.NotebookActions.executionScheduled.connect(on);
        return m.NotebookActions.executionScheduled;
      });
      return () => void loaded.then(sig => sig.disconnect(on));
    },
    onTyping: cb => {
      const on = (e: Event): void => {
        const t = e.target as Element | null;
        if (t?.closest?.('.jp-Notebook .jp-Cell .cm-editor')) {
          cb((e as InputEvent).inputType);
        }
      };
      document.addEventListener('beforeinput', on, true);
      return () => document.removeEventListener('beforeinput', on, true);
    },
    clock: { nowMs: () => Date.now() },
    activeCellId: () => {
      const w = app.shell.currentWidget as
        { content?: { activeCell?: { model?: { id?: string } } } } | undefined;
      return w?.content?.activeCell?.model?.id || undefined;
    },
    lastGhost: () =>
      ghost && Date.now() - ghost.at < 10000 ? ghost : undefined
  });
}
