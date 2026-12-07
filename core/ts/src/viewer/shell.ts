/**
 * The page layout: a header (notebook name and connection note), a toolbar of
 * bordered sections (Branch, Search, View, and History when other histories
 * share the notebook's cells) and two regions, the side
 * panel and the ghost book (with the conversation region under it). The card
 * fills the panel's height and the regions scroll inside it. Wide puts the two
 * side by side, narrow stacks them (see `viewer.css`).
 * Every part reads only its inputs and the theme tokens.
 */
import type { AboutLabel } from './about';
import { renderIcon } from './icons';
import { LOGO_OFFSET, LOGO_PATHS, LOGO_VIEWBOX } from '../logo';
import type { VersionMode } from './modes';
import { TEST_IDS } from './testids';

export type ShellStatus = 'live' | 'ghost' | 'catchingUp' | 'disconnected';

/** The side panel's views: the branch tree and the change rows, and the search hits while a query is active (no tab). */
export type PanelView = 'tree' | 'changes' | 'search';

export interface SwitchLine {
  busy?: boolean;
  problem?: { text: string; onDismiss(): void };
}

export interface Shell {
  setNotebook(path: string): void;
  /** `newCount`: changes recorded since the user started looking back. Live and plain looking back show nothing: the ghost header says the rest. */
  setStatus(status: ShellStatus, newCount?: number): void;
  /** The line shown when another tab or editor holds recording (`null` hides it). */
  setRecorder(line: { text: string; tooltip: string } | null): void;
  /** The version label before the logo (`null` hides it). */
  setAbout(label: AboutLabel | null): void;
  /** The History section with "Bind records": shown while other histories share this notebook's cells. */
  setBind(shown: boolean): void;
  onBind(fn: () => void): void;
  /** The popup lives here, over the card. */
  readonly bindSlot: HTMLElement;
  /** The switch line: a calm "switching…" while it runs, a problem to dismiss, the return point. All absent hides it. */
  setSwitch(line: SwitchLine | null): void;
  /** Shows one view of the side panel. */
  setView(view: PanelView): void;
  onViewChange(fn: (view: PanelView) => void): void;
  /** The header search field: `onSearch` hears every edit; `setSearch('')` clears it. */
  onSearch(fn: (text: string) => void): void;
  setSearch(text: string): void;
  /** The shared grouping choice of the toolbar. */
  setGrouping(mode: VersionMode): void;
  onGroupingChange(fn: (mode: VersionMode) => void): void;
  /** The "diff in notebook" toggle: the ghost book draws the diff of the selected point. */
  setDiffInNotebook(on: boolean): void;
  onDiffInNotebookChange(fn: (on: boolean) => void): void;
  setCollapsed(collapsed: boolean): void;
  onCollapseChange(fn: (collapsed: boolean) => void): void;
  /** The toolbar's slot for the branch control. */
  readonly branches: HTMLElement;
  /** The side panel and the host of its changes view. */
  readonly panel: HTMLElement;
  readonly changes: HTMLElement;
  /** The host of the tree view. */
  readonly tree: HTMLElement;
  /** The host of the search view. */
  readonly search: HTMLElement;
  readonly ghost: HTMLElement;
  /** The conversation region under the ghost book: a collapsible `<details>` body. */
  readonly conversation: HTMLElement;
}

const STATUS_TEXT: Partial<Record<ShellStatus, string>> = {
  catchingUp: 'catching up…',
  disconnected: 'disconnected'
};

function div(className: string, text?: string): HTMLElement {
  const e = document.createElement('div');
  e.className = className;
  if (text !== undefined) {
    e.textContent = text;
  }
  return e;
}

const PANEL_TABS: readonly [PanelView, string][] = [
  ['tree', 'tree'],
  ['changes', 'changes']
];

const SVG_NS = 'http://www.w3.org/2000/svg';

/** The notebook glyph of the header: spine and pages, outline only. */
function notebookIcon(): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 16 16');
  svg.setAttribute('width', '16');
  svg.setAttribute('height', '21');
  svg.setAttribute('class', 'bv-notebook-icon');
  svg.setAttribute('aria-hidden', 'true');
  const d =
    'M4 1.5h8a1 1 0 0 1 1 1v11a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1v-11a1 1 0 0 1 1-1zM6 1.5v13M8 5h3M8 8h3';
  const p = document.createElementNS(SVG_NS, 'path');
  p.setAttribute('d', d);
  svg.append(p);
  return svg;
}

/** The Blaym mark at the header's right: low contrast, not interactive. */
function logoMark(): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', LOGO_VIEWBOX);
  svg.setAttribute('height', '21');
  svg.setAttribute('width', '9');
  svg.setAttribute('class', 'bv-logo');
  svg.setAttribute('role', 'img');
  const title = document.createElementNS(SVG_NS, 'title');
  title.textContent = 'Blaym';
  const g = document.createElementNS(SVG_NS, 'g');
  g.setAttribute('transform', `translate(${LOGO_OFFSET})`);
  for (const { d, fill } of LOGO_PATHS) {
    const p = document.createElementNS(SVG_NS, 'path');
    p.setAttribute('d', d);
    p.setAttribute('fill', fill);
    g.append(p);
  }
  svg.append(title, g);
  return svg;
}

/** A calm banner: an icon and one line of text, for restarts, gaps and outside changes. */
export function edgeBanner(kind: string, text: string): HTMLElement {
  const banner = div('bv-banner');
  banner.setAttribute('role', 'status');
  banner.append(renderIcon(kind, null, null, 18), div('bv-banner-text', text));
  return banner;
}

export function createShell(root: HTMLElement): Shell {
  root.replaceChildren();
  const card = div('bv-card');
  const header = div('bv-header');
  const name = div('bv-notebook-name');
  name.setAttribute('data-testid', TEST_IDS.notebookName);
  const nameText = document.createElement('span');
  name.append(notebookIcon(), nameText);
  const status = div('bv-status');
  status.setAttribute('role', 'status');
  const recorder = div('bv-recorder');
  recorder.hidden = true;
  const recorderText = document.createElement('span');
  recorder.append(recorderText);
  const bindButton = document.createElement('button');
  bindButton.type = 'button';
  bindButton.className = 'bv-segment';
  bindButton.textContent = 'Bind records';
  bindButton.title = 'Other histories share this notebook\'s cells';
  bindButton.setAttribute('data-testid', TEST_IDS.bindButton);
  let bindClicked: () => void = () => undefined;
  bindButton.addEventListener('click', () => bindClicked());
  const bindSlot = div('bv-bind-slot');
  const switchLine = div('bv-switch');
  switchLine.hidden = true;
  const find = document.createElement('input');
  find.type = 'search';
  find.className = 'bv-search';
  find.setAttribute('data-testid', TEST_IDS.searchInput);
  find.placeholder = 'history…';
  find.setAttribute('aria-label', 'search history');
  let searched: (text: string) => void = () => undefined;
  find.addEventListener('input', () => searched(find.value));
  find.addEventListener('keydown', ev => {
    if (ev.key === 'Escape' && find.value !== '') {
      ev.stopPropagation();
      find.value = '';
      searched('');
    }
  });
  const about = div('bv-about');
  about.hidden = true;
  header.append(name, status, recorder, about, logoMark());
  const toolbar = div('bv-toolbar');
  const branches = div('bv-toolbar-branches');
  const grouping = div('bv-segmented');
  grouping.setAttribute('role', 'group');
  grouping.setAttribute('aria-label', 'version list mode');
  const sessionButton = document.createElement('button');
  let groupingMode: VersionMode = 'grouped';
  let groupingChanged: (mode: VersionMode) => void = () => undefined;
  sessionButton.type = 'button';
  sessionButton.className = 'bv-segment';
  sessionButton.textContent = 'by session';
  sessionButton.title = 'Group the list by working session';
  sessionButton.addEventListener('click', () =>
    groupingChanged(groupingMode === 'sessions' ? 'grouped' : 'sessions')
  );
  grouping.append(sessionButton);
  const diffToggle = div('bv-segmented');
  diffToggle.setAttribute('role', 'group');
  const diffButton = document.createElement('button');
  let diffOn = false;
  let diffChanged: (on: boolean) => void = () => undefined;
  diffButton.type = 'button';
  diffButton.className = 'bv-segment';
  diffButton.textContent = 'diff in notebook';
  diffButton.title = 'Draw the selected change in the notebook as well';
  diffButton.addEventListener('click', () => diffChanged(!diffOn));
  diffToggle.append(diffButton);
  const section = (caption: string, ...parts: HTMLElement[]): HTMLElement => {
    const box = div('bv-section');
    box.append(div('bv-section-caption', caption), div('bv-section-body'));
    (box.lastElementChild as HTMLElement).append(...parts);
    return box;
  };
  const bindWrap = div('bv-segmented');
  bindWrap.setAttribute('role', 'group');
  bindWrap.append(bindButton);
  const historySection = section('History', bindWrap);
  historySection.hidden = true;
  toolbar.append(
    section('Branch', branches),
    section('Search', find),
    section('View', grouping, diffToggle),
    historySection
  );
  const switchBar = div('bv-switch-bar');
  switchBar.append(switchLine);

  const body = div('bv-body');
  const panel = div('bv-versions');
  const tabs = div('bv-tabs');
  tabs.setAttribute('role', 'tablist');
  tabs.setAttribute('aria-label', 'side panel view');
  const tabButtons = new Map<PanelView, HTMLButtonElement>();
  let viewChanged: (view: PanelView) => void = () => undefined;
  let collapseChanged: (collapsed: boolean) => void = () => undefined;
  for (const [view, text] of PANEL_TABS) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'bv-tab';
    b.setAttribute(
      'data-testid',
      view === 'tree' ? TEST_IDS.tabTree : TEST_IDS.tabChanges
    );
    b.textContent = text;
    b.title =
      view === 'tree'
        ? 'Show the history as a tree of branches'
        : 'Show the list of changes';
    b.setAttribute('role', 'tab');
    b.addEventListener('click', () => viewChanged(view));
    tabButtons.set(view, b);
    tabs.append(b);
  }
  const collapse = document.createElement('button');
  collapse.type = 'button';
  collapse.className = 'bv-collapse';
  collapse.addEventListener('click', () =>
    collapseChanged(!panel.classList.contains('bv-versions-collapsed'))
  );
  tabs.append(collapse);
  const changes = div('bv-pane');
  const tree = div('bv-pane');
  const search = div('bv-pane');
  panel.append(tabs, changes, tree, search);
  const main = div('bv-main');
  const ghost = div('bv-ghost');
  const details = document.createElement('details');
  details.className = 'bv-conversation';
  details.open = true;
  const summary = document.createElement('summary');
  summary.className = 'bv-conversation-head';
  summary.textContent = 'conversation';
  const conversation = div('bv-conversation-body');
  details.append(summary, conversation);
  main.append(ghost, details);
  // Stacked, one region scrolls the ghost book and the conversation together; wide, it vanishes from layout.
  const scroll = div('bv-scroll');
  scroll.append(main);
  body.append(panel, scroll);

  card.append(header, toolbar, switchBar, body, bindSlot);
  const wrap = div('bv-shell');
  wrap.append(card);
  root.append(wrap);

  const shell: Shell = {
    setNotebook(path) {
      nameText.textContent = path;
    },
    setStatus(next, newCount = 0) {
      const text =
        STATUS_TEXT[next] ??
        (next === 'ghost' && newCount > 0
          ? `${newCount} new since you looked back`
          : '');
      status.textContent = text;
      status.hidden = text === '';
      status.setAttribute('data-status', next);
    },
    setRecorder(line) {
      recorder.hidden = line === null;
      recorderText.textContent = line?.text ?? '';
      recorder.title = line?.tooltip ?? '';
    },
    setAbout(label) {
      about.hidden = label === null;
      about.textContent = label?.text ?? '';
      about.title = label?.tooltip ?? '';
    },
    setBind(shown) {
      historySection.hidden = !shown;
    },
    onBind(fn) {
      bindClicked = fn;
    },
    bindSlot,
    setSwitch(line) {
      switchLine.replaceChildren();
      switchLine.hidden = !line || (!line.busy && !line.problem);
      switchBar.hidden = switchLine.hidden;
      if (!line) {
        return;
      }
      const add = (text: string, className = 'bv-muted') =>
        switchLine.append(div(className, text));
      const act = (text: string, onClick: () => void, title: string) => {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'bv-action bv-switch-btn';
        b.textContent = text;
        b.title = title;
        b.addEventListener('click', onClick);
        switchLine.append(b);
      };
      if (line.busy) {
        switchLine.setAttribute('role', 'status');
        add('switching…');
        return;
      }
      if (line.problem) {
        switchLine.setAttribute('role', 'status');
        const warn = div('bv-warn-line');
        const glyph = div('bv-warn-glyph', '⚠');
        glyph.setAttribute('aria-hidden', 'true');
        warn.append(glyph, div('', line.problem.text));
        switchLine.append(warn);
        act('dismiss', line.problem.onDismiss, 'Hide this message');
        return;
      }
    },
    setView(view) {
      for (const [v, b] of tabButtons) {
        b.setAttribute('aria-selected', String(v === view));
      }
      changes.hidden = view !== 'changes';
      tree.hidden = view !== 'tree';
      search.hidden = view !== 'search';
      panel.classList.toggle('bv-versions-tree', view === 'tree');
    },
    onSearch(fn) {
      searched = fn;
    },
    setSearch(text) {
      find.value = text;
    },
    onViewChange(fn) {
      viewChanged = fn;
    },
    setGrouping(mode) {
      groupingMode = mode;
      sessionButton.setAttribute('aria-pressed', String(mode === 'sessions'));
    },
    onGroupingChange(fn) {
      groupingChanged = fn;
    },
    setDiffInNotebook(on) {
      diffOn = on;
      diffButton.setAttribute('aria-pressed', String(on));
    },
    onDiffInNotebookChange(fn) {
      diffChanged = fn;
    },
    setCollapsed(collapsed) {
      panel.classList.toggle('bv-versions-collapsed', collapsed);
      collapse.textContent = collapsed ? '\u00bb' : '\u00ab';
      collapse.title = collapsed
        ? 'Show the side panel'
        : 'Hide the side panel';
      collapse.setAttribute('aria-expanded', String(!collapsed));
    },
    onCollapseChange(fn) {
      collapseChanged = fn;
    },
    branches,
    panel,
    changes,
    tree,
    search,
    ghost,
    conversation
  };
  shell.setView('changes');
  shell.setCollapsed(false);
  shell.setGrouping('grouped');
  shell.setDiffInNotebook(false);
  shell.setStatus('live');
  return shell;
}
