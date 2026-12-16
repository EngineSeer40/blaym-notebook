import type { JupyterFrontEnd } from '@jupyterlab/application';
import { MainAreaWidget, Notification } from '@jupyterlab/apputils';
import type { ICommandPalette, IThemeManager } from '@jupyterlab/apputils';
import { PageConfig } from '@jupyterlab/coreutils';
import type { INotebookTracker } from '@jupyterlab/notebook';
import { Widget } from '@lumino/widgets';
import { JP_VARIABLES, TEST_IDS } from 'blaym-notebook-core';
import type { Described } from './status';
import type { SwitchResult } from './switch';

export const SHOW_HISTORY = 'blaym-jupyter:show-history';

/** The notebook panel as far as the history view needs it. */
export interface HistoryPanel extends Widget {
  title: Widget['title'];
  context: { path: string };
  content: {
    widgets: ReadonlyArray<{ model: { id: string } }>;
    activeCellIndex: number;
    scrollToItem?(index: number): unknown;
  };
}

export interface HistoryDeps {
  app: JupyterFrontEnd;
  tracker: INotebookTracker;
  palette: ICommandPalette | null;
  themeManager: IThemeManager | null;
  /** `panel` or `window` (the setting `viewerPlacement`). */
  placement: () => string;
  /** `left` or `right` (the setting `historyPanelSide`); passed to the viewer in its address. */
  panelSide: () => string;
  /** The setting `highlightColour`; passed to the viewer in its address as `accent`. */
  highlightColour: () => string;
  /** The Blaym id (the history's `explorationId`) of a notebook, once it is registered. */
  notebookId: (panel: HistoryPanel) => string | undefined;
  /** This tab's recorder id when it holds the notebook. */
  instanceId: (panel: HistoryPanel) => string | undefined;
  /** Switch the notebook at `path` to a branch (opening it first if it is closed). */
  switchBranch: (
    panel: HistoryPanel,
    path: string,
    branchId: string,
    /** Asks the history window about unsaved changes (window placement); without it JupyterLab asks. */
    askUnsaved?: () => Promise<boolean>
  ) => Promise<SwitchResult>;
}

function viewerUrl(id: string, side: string, accent: string): string {
  const base = `${PageConfig.getBaseUrl()}blaym-jupyter/api`;
  const fragment = new URLSearchParams({
    explorationId: id,
    mode: 'direct',
    base,
    ...(side === 'right' ? { side } : {}),
    accent
  });
  return `${base}/viewer/index.html#${fragment.toString()}`;
}

function themeKind(themeManager: IThemeManager | null): 'light' | 'dark' {
  const theme = themeManager?.theme;
  if (themeManager && theme) {
    return themeManager.isLight(theme) ? 'light' : 'dark';
  }
  return document.body.dataset.jpThemeLight === 'false' ? 'dark' : 'light';
}

/** Moves the live notebook to a cell. The Blaym id is the model id unless the recorder had to rename it; then there is no mapping and nothing happens. */
function scrollToCell(
  app: JupyterFrontEnd,
  panel: HistoryPanel,
  cellId: string
): void {
  const index = panel.content.widgets.findIndex(w => w.model.id === cellId);
  if (index < 0) {
    return;
  }
  app.shell.activateById(panel.id);
  panel.content.activeCellIndex = index;
  panel.content.scrollToItem?.(index);
}

/** The "Blaym: show history" command, its toolbar button, and the panel or window it opens. */
export class HistoryViews {
  private readonly panels = new Map<HistoryPanel, MainAreaWidget<Widget>>();
  private readonly recorder = new Map<HistoryPanel, Described>();
  /** The viewer pages that asked about the recorder, per notebook. */
  private readonly pages = new Map<HistoryPanel, Set<Window>>();

  constructor(private readonly deps: HistoryDeps) {
    const { app, tracker, palette } = deps;
    app.commands.addCommand(SHOW_HISTORY, {
      label: 'Blaym: show history',
      isEnabled: () => !!tracker.currentWidget,
      execute: () => this.show()
    });
    palette?.addItem({ command: SHOW_HISTORY, category: 'Blaym' });
  }

  /** The recording state (or the history link) of a notebook changed: tell the viewer pages that asked. */
  recorderChanged(panel: HistoryPanel, state?: Described): void {
    if (state) {
      this.recorder.set(panel, state);
    }
    this.pages.get(panel)?.forEach(win => this.tell(win, panel));
  }

  /** Sends JupyterLab's theme (the `--jp-*` values and light or dark) to a viewer page. */
  private postTheme(win: Window): void {
    const style = getComputedStyle(document.body);
    const values: Record<string, string> = {};
    for (const name of JP_VARIABLES) {
      values[name] = style.getPropertyValue(name).trim();
    }
    win.postMessage(
      { type: 'blaym:theme', kind: themeKind(this.deps.themeManager), values },
      window.location.origin
    );
  }

  private tell(win: Window, panel: HistoryPanel): void {
    const d = this.recorder.get(panel);
    const instanceId = this.deps.instanceId(panel);
    const elsewhere = !!d?.key.startsWith('other-');
    win.postMessage(
      {
        type: 'blaym:recorder',
        here: !elsewhere,
        ...(instanceId ? { instanceId } : {}),
        ...(elsewhere && d
          ? { line: d.line ?? d.label, tooltip: d.tooltip }
          : {})
      },
      window.location.origin
    );
  }

  show(target?: HistoryPanel): void {
    const panel = target ?? (this.deps.tracker.currentWidget as HistoryPanel);
    const id = panel ? this.deps.notebookId(panel) : undefined;
    if (!panel || !id) {
      Notification.info(
        'Blaym has no history for this notebook yet. Turn recording on first.',
        { autoClose: 6000 }
      );
      return;
    }
    const open = this.panels.get(panel);
    if (open && !open.isDisposed) {
      this.deps.app.shell.activateById(open.id);
      return;
    }
    const url = viewerUrl(
      id,
      this.deps.panelSide(),
      this.deps.highlightColour()
    );
    if (this.deps.placement() === 'window') {
      const win = window.open(url, '_blank');
      if (win) {
        this.listen(() => win, panel, true);
        // Follow theme changes for as long as the window is open.
        const follow = (): void => {
          if (win.closed) {
            this.deps.themeManager?.themeChanged.disconnect(follow);
            return;
          }
          this.postTheme(win);
        };
        this.deps.themeManager?.themeChanged.connect(follow);
      } else {
        Notification.warning(
          'The browser blocked the history window. Allow pop-ups for this page and try again.',
          { autoClose: 8000 }
        );
      }
      return;
    }
    this.panels.set(panel, this.open(panel, url));
  }

  private open(panel: HistoryPanel, url: string): MainAreaWidget<Widget> {
    const { app, themeManager } = this.deps;
    const iframe = document.createElement('iframe');
    iframe.className = 'blaym-history-frame';
    iframe.setAttribute('data-testid', TEST_IDS.historyFrame);
    iframe.style.cssText = 'width:100%;height:100%;border:0;';
    iframe.src = url;
    const content = new Widget({ node: iframe });
    const widget = new MainAreaWidget({ content });
    widget.id = `blaym-history-${panel.id}`;
    widget.title.label = `History: ${panel.title.label}`;
    widget.title.closable = true;
    const postTheme = (): void => {
      if (iframe.contentWindow) {
        this.postTheme(iframe.contentWindow);
      }
    };
    iframe.addEventListener('load', postTheme);
    themeManager?.themeChanged.connect(postTheme);
    const stop = this.listen(() => iframe.contentWindow, panel);
    widget.disposed.connect(() => {
      themeManager?.themeChanged.disconnect(postTheme);
      stop();
      this.panels.delete(panel);
    });
    app.shell.add(widget, 'main', { mode: 'tab-after' });
    app.shell.activateById(widget.id);
    return widget;
  }

  /** Asks the history window whether to save and switch; its answer, or false if the window is closed. */
  private ask(win: Window, branchId: string): Promise<boolean> {
    return new Promise(resolve => {
      const finish = (accept: boolean): void => {
        window.removeEventListener('message', on);
        window.clearInterval(watch);
        resolve(accept);
      };
      const on = (ev: MessageEvent): void => {
        const m = ev.data as {
          type?: unknown;
          branchId?: unknown;
          accept?: unknown;
        };
        if (
          ev.source === win &&
          ev.origin === window.location.origin &&
          m?.type === 'blaym:confirm' &&
          m.branchId === branchId
        ) {
          finish(m.accept === true);
        }
      };
      const watch = window.setInterval(() => win.closed && finish(false), 1000);
      window.addEventListener('message', on);
      win.postMessage(
        { type: 'blaym:confirm', branchId },
        window.location.origin
      );
    });
  }

  /** Acts on `scrollToCell` and `blaym:switch` from `source()` only; `decorateCell` is accepted and ignored. */
  private listen(
    source: () => Window | null,
    panel: HistoryPanel,
    /** A separate window: JupyterLab's own dialogs would open out of sight, so the window asks. */
    separate = false
  ): () => void {
    // The panel may be closed by the time the page asks to switch: keep the path.
    const path = panel.context.path;
    const on = (ev: MessageEvent): void => {
      const win = source();
      if (!win || ev.source !== win || ev.origin !== window.location.origin) {
        return;
      }
      const m = ev.data as { type?: unknown; call?: unknown; args?: unknown };
      if (m?.type === 'blaym:recorder') {
        if (m.call === 'get') {
          const pages = this.pages.get(panel) ?? new Set<Window>();
          pages.forEach(p => p.closed && pages.delete(p));
          pages.add(win);
          this.pages.set(panel, pages);
          if (separate) {
            // The page's first message: it can hear the theme from here on.
            this.postTheme(win);
          }
          this.tell(win, panel);
        }
        return;
      }
      if (m?.type === 'blaym:switch') {
        const branchId = (m as { branchId?: unknown }).branchId;
        if (typeof branchId === 'string') {
          const askUnsaved = separate
            ? () => this.ask(win, branchId)
            : undefined;
          void this.deps
            .switchBranch(panel, path, branchId, askUnsaved)
            .catch((e): SwitchResult => ({
              status: 'failed',
              reason: String(e)
            }))
            .then(r =>
              win.postMessage(
                { type: 'blaym:switch', branchId, ...r },
                window.location.origin
              )
            );
        }
        return;
      }
      if (m?.type !== 'blaym:live' || !Array.isArray(m.args)) {
        return;
      }
      if (m.call === 'scrollToCell' && typeof m.args[0] === 'string') {
        scrollToCell(this.deps.app, panel, m.args[0]);
      }
    };
    window.addEventListener('message', on);
    return () => window.removeEventListener('message', on);
  }
}
