import { PathExt } from '@jupyterlab/coreutils';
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

/**
 * Where a signal came from: the notebook it belongs to (the panel; an opaque
 * value compared by identity). A signal reaches only the subscribers of its own origin.
 */
export interface SignalDeps<O> {
  commands: CommandsLike;
  /** Typing input in a notebook cell editor (`beforeinput`, and the editing keys Backspace, Delete, Enter, Tab): calls back with the `inputType` (`insertText` for a key) and the notebook it happened in. */
  onTyping?: (cb: (inputType: string, origin: O) => void) => () => void;
  /** Cells JupyterLab schedules to run (run, run and select next, run all, the menus): calls back with each cell's id and the notebook it runs in. */
  onRunScheduled?: (cb: (cellId: string, origin: O) => void) => () => void;
  /** The ids of the cells selected at the last keydown or pointerdown, with the notebook they were selected in, taken before any command that input triggers ran. */
  selectionAtInput?: () => { origin: O; ids: string[] };
  clock: Clock;
  /** The id of the cell being edited right now in that notebook (its active cell), if any. */
  activeCellId: (origin: O) => string | undefined;
  /** The notebook a command acts on; none when it cannot be told (the command then sends no signal). */
  commandOrigin: (e: ExecutedLike) => O | undefined;
  /** The path of a notebook's panel; with it, an AI command for a notebook not yet open is held until that notebook's panel subscribes. */
  pathOf?: (origin: O) => string | undefined;
  /** The ghost text most recently seen on screen, if any (it is gone by the time accept runs). */
  lastGhost: () => Ghost | undefined;
  /** Whether an inline completion provider is an AI one; default: its id names AI. */
  isAiProvider?: (providerId: string) => boolean;
}

/** One set of page listeners, and the signals of each notebook for its own observer. */
export interface SignalSource<O> {
  forOrigin(origin: O): AuthorSignals;
}

/** `beforeinput` types that are the user typing; paste, drop and the rest are never one. */
const TYPING_INPUT =
  /^(insertText|insertLineBreak|insertCompositionText|deleteContent\w*|historyUndo|historyRedo)$/;
const TYPING_THROTTLE_MS = 200;
/** How long an AI command for a notebook not yet open waits for its panel. */
const HOLD_MS = 10000;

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
  'notebook:insert-cell-below',
  'notebook:run-cell-and-insert-below'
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
 * added with the insert commands (including run and insert below) and the
 * selected cells removed with delete or cut (paste, duplicate, move and undo
 * send none); anything else (a provider that is not AI, other commands) sends none.
 * The command listener is connected once, when the source is created, and is
 * never released, so an AI command is heard (and held) even before any notebook
 * has subscribed. The typing and run listeners are shared and connected while
 * anyone subscribes; each
 * signal goes only to the subscribers of the notebook it came from, and a
 * signal whose notebook is not known is not sent. An AI command naming a
 * notebook with no panel yet is held by its normalised path for 10 s and sent
 * to the panel of that path when it subscribes (never to another).
 */
export function createSignalsFor<O>(d: SignalDeps<O>): SignalSource<O> {
  const isAi = d.isAiProvider ?? defaultIsAiProvider;
  const aiSignal = (
    e: ExecutedLike,
    origin: O | undefined
  ): AuthorSignal | undefined => {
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
    if (origin === undefined || ghost === undefined || !isAi(ghost.provider)) {
      return undefined;
    }
    return {
      kind: 'ai',
      confidence: 'known',
      atMs,
      cellId: d.activeCellId(origin),
      ...(ghost.text === '' ? {} : { content: { inserted: ghost.text } })
    };
  };
  const subscribers = new Map<O, Set<(s: AuthorSignal) => void>>();
  const lastTyped = new Map<O, Map<string | undefined, number>>();
  /** AI signals for a notebook whose panel is missing or not yet listening, by normalised path. */
  const held = new Map<string, AuthorSignal[]>();
  const send = (origin: O, s: AuthorSignal): void =>
    subscribers.get(origin)?.forEach(cb => cb(s));
  const hold = (key: string, s: AuthorSignal): void => {
    // signals of notebooks never opened expire here, so they do not build up
    held.forEach((list, k) => {
      const live = list.filter(h => s.atMs - h.atMs <= HOLD_MS);
      if (live.length === 0) {
        held.delete(k);
      } else {
        held.set(k, live);
      }
    });
    held.set(key, [...(held.get(key) ?? []), s]);
  };
  const handler = (_: unknown, e: ExecutedLike): void => {
    const relevant =
      PERSON_ADD.has(e.id) ||
      PERSON_REMOVE.has(e.id) ||
      e.id.startsWith(AI_COMMANDS) ||
      e.id === INLINE_ACCEPT;
    const origin = relevant ? d.commandOrigin(e) : undefined;
    if (origin === undefined) {
      const path = e.id.startsWith(AI_COMMANDS)
        ? arg(e, 'notebookPath')
        : undefined;
      const s =
        path !== undefined && d.pathOf ? aiSignal(e, undefined) : undefined;
      if (path !== undefined && s) {
        // the notebook is not open yet: keep the signal for its panel
        hold(PathExt.normalize(path), s);
      }
      return;
    }
    const atMs = d.clock.nowMs();
    if (PERSON_ADD.has(e.id)) {
      const cellId = d.activeCellId(origin);
      if (cellId !== undefined) {
        send(origin, {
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
      // only a selection taken in the notebook the command acts on
      const sel = d.selectionAtInput?.();
      if (sel && sel.origin === origin) {
        for (const cellId of sel.ids) {
          send(origin, {
            kind: 'person',
            confidence: 'known',
            atMs,
            cellId,
            action: { kind: 'removed' }
          });
        }
      }
      return;
    }
    const s = aiSignal(e, origin);
    if (s && subscribers.has(origin)) {
      send(origin, s);
    } else if (s) {
      // the panel exists but its recorder has not subscribed yet: hold as for no panel
      const path = d.pathOf?.(origin);
      if (path !== undefined) {
        hold(PathExt.normalize(path), s);
      }
    }
  };
  d.commands.commandExecuted.connect(handler);
  let release: (() => void) | undefined;
  const connect = (): void => {
    const offTyping = d.onTyping?.((inputType, origin) => {
      if (!TYPING_INPUT.test(inputType)) {
        return;
      }
      const now = d.clock.nowMs();
      const cellId = d.activeCellId(origin);
      let seen = lastTyped.get(origin);
      if (!seen) {
        lastTyped.set(origin, (seen = new Map()));
      }
      const last = seen.get(cellId);
      if (last !== undefined && now - last < TYPING_THROTTLE_MS) {
        return;
      }
      seen.set(cellId, now);
      send(origin, { kind: 'person', confidence: 'known', atMs: now, cellId });
    });
    const offRuns = d.onRunScheduled?.((cellId, origin) =>
      send(origin, {
        kind: 'person',
        confidence: 'known',
        atMs: d.clock.nowMs(),
        cellId,
        action: { kind: 'ran' }
      })
    );
    release = () => {
      offTyping?.();
      offRuns?.();
    };
  };
  return {
    forOrigin: (origin: O): AuthorSignals => ({
      onSignal(cb): Disposer {
        if (subscribers.size === 0) {
          connect();
        }
        let set = subscribers.get(origin);
        if (!set) {
          subscribers.set(origin, (set = new Set()));
        }
        set.add(cb);
        const path = d.pathOf?.(origin);
        const key = path === undefined ? undefined : PathExt.normalize(path);
        const waiting = key === undefined ? undefined : held.get(key);
        if (key !== undefined && waiting) {
          held.delete(key);
          const now = d.clock.nowMs();
          for (const s of waiting) {
            if (now - s.atMs <= HOLD_MS) {
              send(origin, s);
            }
          }
        }
        return () => {
          const mine = subscribers.get(origin);
          if (!mine?.delete(cb)) {
            return;
          }
          if (mine.size === 0) {
            subscribers.delete(origin);
            lastTyped.delete(origin);
          }
          if (subscribers.size === 0) {
            release?.();
            release = undefined;
          }
        };
      }
    })
  };
}

interface AppLike {
  commands: CommandsLike;
}

/** What the page wiring needs of a notebook panel. */
interface PanelShape {
  node: Element;
  content: unknown;
  context: { path: string };
}

/** The notebook tracker's part the signals need. */
interface TrackerLike<P extends PanelShape> {
  currentWidget: P | null;
  find(fn: (panel: P) => boolean): P | undefined;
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

/**
 * Wires the signals to the real page: the ghost text with its provider is read
 * from the DOM, and every signal is tied to the notebook panel it came from:
 * a run to the panel whose notebook was scheduled, typing to the panel whose
 * node holds the input, an AI command to the panel at its `notebookPath` (the
 * current notebook without one), and a person's notebook command or an inline
 * accept to the tracker's current notebook.
 */
export function createSignals<P extends PanelShape>(
  app?: AppLike,
  tracker?: TrackerLike<P>
): SignalSource<object> | undefined {
  if (!app || !tracker || typeof document === 'undefined') {
    return undefined;
  }
  const panels = (fn: (p: P) => boolean): P | undefined => tracker.find(fn);
  const current = (): P | undefined => tracker.currentWidget ?? undefined;
  const panelOf = (t: EventTarget | null): P | undefined =>
    t instanceof Node ? panels(p => p.node.contains(t)) : undefined;
  type CellLike = { model?: { id?: string } };
  type NotebookLike = {
    widgets?: CellLike[];
    activeCell?: CellLike;
    isSelectedOrActive?: (c: unknown) => boolean;
  };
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
  let selected: { origin: object; ids: string[] } = { origin: {}, ids: [] };
  const lookSelection = (e: Event): void => {
    const panel = panelOf(e.target) ?? current();
    if (!panel) {
      selected = { origin: {}, ids: [] };
      return;
    }
    const nb = panel.content as NotebookLike;
    selected = {
      origin: panel,
      ids: (nb.widgets ?? [])
        .filter(c => nb.isSelectedOrActive?.(c))
        .map(c => c.model?.id ?? '')
        .filter(id => id !== '')
    };
  };
  document.addEventListener('keydown', lookSelection, true);
  document.addEventListener('pointerdown', lookSelection, true);
  return createSignalsFor<object>({
    commands: app.commands,
    selectionAtInput: () => selected,
    onRunScheduled: cb => {
      const on = (
        _: unknown,
        a: { notebook: unknown; cell: CellLike }
      ): void => {
        const id = a.cell.model?.id;
        const panel = panels(p => p.content === a.notebook);
        if (id && panel) {
          cb(id, panel);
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
      const inCell = (e: Event): P | undefined => {
        const t = e.target as Element | null;
        return t?.closest?.('.jp-Notebook .jp-Cell .cm-editor')
          ? panelOf(t)
          : undefined;
      };
      const on = (e: Event): void => {
        const panel = inCell(e);
        if (panel) {
          cb((e as InputEvent).inputType, panel);
        }
      };
      // keys that edit without a text `beforeinput` of their own; same throttled typing signal
      const onKey = (e: Event): void => {
        const k = e as KeyboardEvent;
        if (
          !/^(Backspace|Delete|Enter|Tab)$/.test(k.key) ||
          k.ctrlKey ||
          k.metaKey ||
          k.altKey
        ) {
          return;
        }
        const panel = inCell(e);
        if (panel) {
          cb('insertText', panel);
        }
      };
      document.addEventListener('beforeinput', on, true);
      document.addEventListener('keydown', onKey, true);
      return () => {
        document.removeEventListener('beforeinput', on, true);
        document.removeEventListener('keydown', onKey, true);
      };
    },
    clock: { nowMs: () => Date.now() },
    pathOf: origin => (origin as PanelShape).context?.path,
    activeCellId: origin =>
      (origin as PanelShape).content
        ? ((origin as PanelShape).content as NotebookLike).activeCell?.model
            ?.id || undefined
        : undefined,
    commandOrigin: e => {
      const path = e.id.startsWith('jupyterlab-ai-commands:')
        ? e.args?.['notebookPath']
        : undefined;
      if (typeof path !== 'string') {
        return current();
      }
      // the command opened it through the document manager: the path may differ in a leading "/" or "./"
      const want = PathExt.normalize(path);
      return panels(p => PathExt.normalize(p.context.path) === want);
    },
    lastGhost: () =>
      ghost && Date.now() - ghost.at < 10000 ? ghost : undefined
  });
}
