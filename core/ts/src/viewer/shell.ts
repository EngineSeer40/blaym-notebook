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
export type PanelView = 'tree' | 'changes' | 'prompts' | 'search';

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
  /** Which side the side panel sits on in the wide layout (the host's choice; the default is left). */
  setSide(side: 'left' | 'right'): void;
  onCollapseChange(fn: (collapsed: boolean) => void): void;
  /** The toolbar's slot for the branch control. */
  readonly branches: HTMLElement;
  /** The side panel and the host of its changes view. */
  readonly panel: HTMLElement;
  readonly changes: HTMLElement;
  /** The host of the tree view. */
  readonly tree: HTMLElement;
  /** The host of the prompts view. */
  readonly prompts: HTMLElement;
  /** Whether the viewer is looking back: with it, the "To Present" pill is shown on every tab. */
  setLookingBack(on: boolean): void;
  /** The tree's report that the present (the active branch's newest point) is out of its window. */
  setTreePresentOff(off: boolean): void;
  /** The "To Present" pill was clicked; the shell then scrolls the Changes or Prompts list to its newest row. */
  onToPresent(fn: () => void): void;
  /** The host of the search view. */
  readonly search: HTMLElement;
  readonly ghost: HTMLElement;
  /** The conversation region under the ghost book: a collapsible `<details>` body. */
  readonly conversation: HTMLElement;
  /** The conversation bar's title and the place of its previous / next prompt buttons. */
  readonly conversationBar: { title: HTMLElement; steps: HTMLElement };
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
  ['changes', 'changes'],
  ['prompts', 'prompts']
];

const TAB_IDS: Record<string, string> = {
  tree: TEST_IDS.tabTree,
  changes: TEST_IDS.tabChanges,
  prompts: TEST_IDS.tabPrompts
};

const TAB_TITLES: Record<string, string> = {
  tree: 'Show the history as a tree of branches',
  changes: 'Show the list of changes',
  prompts: 'Show what was asked of the AI and the code that followed'
};

const PRESENT_TITLE =
  'To Present: return to the latest state of this branch and show it';

const SVG_NS = 'http://www.w3.org/2000/svg';

/** Small outline icons of the header's buttons (16 x 16, stroke only). */
const ICON_PATHS = {
  search: '<circle cx="7" cy="7" r="4.5"/><path d="M10.5 10.5 14 14"/>',
  session: '<path d="M6 2.5C4.5 2.5 4 3 4 4.5v1.5C4 7 3.5 8 2.5 8c1 0 1.5 1 1.5 2v1.5c0 1.5.5 2 2 2"/><path d="M10 2.5c1.5 0 2 .5 2 2v1.5c0 1 .5 2 1.5 2-1 0-1.5 1-1.5 2v1.5c0 1.5-.5 2-2 2"/>',
  diff: '<path d="M3 5h10M3 11h10"/><path d="M8 2v6M5 5h6"/>',
  up: '<path d="M8 13V3M4 7l4-4 4 4"/>',
  bind: '<circle cx="5.5" cy="8" r="3"/><circle cx="10.5" cy="8" r="3"/>'
} as const;

/** An icon-only header button: the label is the tooltip and the accessible name. */
function iconButton(
  icon: keyof typeof ICON_PATHS,
  label: string
): HTMLButtonElement {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'bv-icon-btn';
  b.title = label;
  b.setAttribute('aria-label', label);
  b.innerHTML = `<svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true">${ICON_PATHS[icon]}</svg>`;
  return b;
}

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
  const bindButton = iconButton('bind', 'Bind records');
  bindButton.hidden = true;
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
  const branches = div('bv-toolbar-branches');
  // Search is an icon that opens the field; the field stays open while it holds text.
  const searchButton = iconButton('search', 'Search the history');
  searchButton.setAttribute('data-testid', TEST_IDS.searchToggle);
  searchButton.setAttribute('aria-expanded', 'false');
  find.hidden = true;
  const showSearch = (open: boolean, focus = false) => {
    find.hidden = !open;
    searchButton.setAttribute('aria-expanded', String(open));
    if (open && focus) {
      find.focus();
    }
  };
  searchButton.addEventListener('click', () => {
    if (find.hidden) {
      showSearch(true, true);
    } else if (find.value === '') {
      showSearch(false);
    } else {
      find.focus();
    }
  });
  find.addEventListener('keydown', ev => {
    if (ev.key === 'Escape' && find.value === '') {
      ev.stopPropagation();
      showSearch(false);
      searchButton.focus();
    }
  });
  const grouping = div('bv-icon-group');
  grouping.setAttribute('role', 'group');
  grouping.setAttribute('aria-label', 'version list mode');
  const sessionButton = iconButton(
    'session',
    'By session: group the list by working session'
  );
  let groupingMode: VersionMode = 'grouped';
  let groupingChanged: (mode: VersionMode) => void = () => undefined;
  sessionButton.addEventListener('click', () =>
    groupingChanged(groupingMode === 'sessions' ? 'grouped' : 'sessions')
  );
  const diffButton = iconButton(
    'diff',
    'Diff in notebook: draw the selected change in the notebook as well'
  );
  let diffOn = false;
  let diffChanged: (on: boolean) => void = () => undefined;
  diffButton.addEventListener('click', () => diffChanged(!diffOn));
  grouping.append(sessionButton, diffButton);
  header.append(
    name,
    branches,
    div('bv-header-gap'),
    find,
    searchButton,
    grouping,
    bindButton,
    status,
    recorder,
    about,
    logoMark()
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
  let side: 'left' | 'right' = 'left';
  let isCollapsed = false;
  // The arrow points the way the panel goes: toward its own edge to hide, away from it to show.
  const setCollapsedArrow = (): void => {
    const toward = side === 'left' ? '\u00ab' : '\u00bb';
    const away = side === 'left' ? '\u00bb' : '\u00ab';
    collapse.textContent = isCollapsed ? away : toward;
  };
  for (const [view, text] of PANEL_TABS) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'bv-tab';
    b.setAttribute('data-testid', TAB_IDS[view]);
    b.textContent = text;
    b.title = TAB_TITLES[view];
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
  // The tab row's right end: collapse.
  const tabActions = div('bv-tab-actions');
  tabActions.append(collapse);
  tabs.append(tabActions);
  const changes = div('bv-pane');
  const tree = div('bv-pane');
  const prompts = div('bv-pane');
  const search = div('bv-pane');
  // One "To Present" pill for every tab, at the top of the panes' area (owned here, not by a tab).
  const panes = div('bv-panes');
  const presentPill = document.createElement('button');
  presentPill.type = 'button';
  presentPill.className = 'bv-button bv-to-present';
  presentPill.textContent = 'To Present';
  presentPill.hidden = true;
  presentPill.setAttribute('data-testid', TEST_IDS.backToNow);
  presentPill.title = PRESENT_TITLE;
  let toPresent: () => void = () => undefined;
  let lookingBack = false;
  let treePresentOff = false;
  let shownView: PanelView = 'tree';
  // Changes and Prompts list the newest first: the present is at the top of their list.
  const listOf = (view: PanelView): HTMLElement | null =>
    view === 'changes'
      ? changes.querySelector<HTMLElement>('.bv-version-list')
      : view === 'prompts'
        ? prompts.querySelector<HTMLElement>('.bv-prompts-list')
        : null;
  const updatePill = (): void => {
    const away =
      shownView === 'tree'
        ? treePresentOff
        : (listOf(shownView)?.scrollTop ?? 0) > 0;
    // Collapsed, the panes are hidden: only looking back shows it (in the tab row's strip).
    presentPill.hidden = !(lookingBack || (away && !isCollapsed));
  };
  presentPill.addEventListener('click', () => {
    toPresent();
    const list = listOf(shownView);
    if (list) {
      list.scrollTop = 0;
    }
    updatePill();
  });
  // Scroll events do not bubble; capture them from whichever list scrolls.
  panes.addEventListener('scroll', updatePill, true);
  panes.append(changes, tree, prompts, search, presentPill);
  // Left and Right step through the side-panel tabs, anywhere on the page but in a text field (guards as in tree/keys.ts).
  document.addEventListener('keydown', ev => {
    const t = ev.target;
    if (
      (ev.key !== 'ArrowLeft' && ev.key !== 'ArrowRight') ||
      ev.defaultPrevented ||
      ev.ctrlKey ||
      ev.metaKey ||
      ev.altKey ||
      (t instanceof HTMLElement &&
        (/^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName) || t.isContentEditable)) ||
      isCollapsed ||
      !panel.isConnected ||
      panel.offsetParent === null ||
      shownView === 'search'
    ) {
      return;
    }
    const at = PANEL_TABS.findIndex(([v]) => v === shownView);
    const next = PANEL_TABS[at + (ev.key === 'ArrowRight' ? 1 : -1)];
    if (at < 0 || !next) {
      return;
    }
    ev.preventDefault();
    viewChanged(next[0]);
    listOf(next[0])?.focus();
  });
  panel.append(tabs, panes);
  const main = div('bv-main');
  const ghost = div('bv-ghost');
  const details = document.createElement('details');
  details.className = 'bv-conversation';
  details.open = true;
  const summary = document.createElement('summary');
  summary.className = 'bv-conversation-head';
  const chevron = div('bv-conversation-chevron');
  chevron.setAttribute('aria-hidden', 'true');
  const barTitle = div('bv-conversation-title');
  barTitle.textContent = 'Conversation';
  const barSteps = div('bv-conversation-steps');
  summary.append(chevron, barTitle, barSteps);
  const conversation = div('bv-conversation-body');
  details.append(summary, conversation);
  main.append(ghost, details);
  // Stacked, one region scrolls the ghost book and the conversation together; wide, it vanishes from layout.
  const scroll = div('bv-scroll');
  scroll.append(main);
  body.append(panel, scroll);

  card.append(header, switchBar, body, bindSlot);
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
      bindButton.hidden = !shown;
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
      shownView = view;
      changes.hidden = view !== 'changes';
      tree.hidden = view !== 'tree';
      prompts.hidden = view !== 'prompts';
      search.hidden = view !== 'search';
      panel.classList.toggle('bv-versions-tree', view === 'tree');
      updatePill();
    },
    setLookingBack(on) {
      lookingBack = on;
      updatePill();
    },
    setTreePresentOff(off) {
      treePresentOff = off;
      updatePill();
    },
    onToPresent(fn) {
      toPresent = fn;
    },
    onSearch(fn) {
      searched = fn;
    },
    setSearch(text) {
      find.value = text;
      if (text !== '') {
        showSearch(true);
      }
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
    setSide(next) {
      side = next;
      body.classList.toggle('bv-side-right', side === 'right');
      setCollapsedArrow();
    },
    setCollapsed(collapsed) {
      isCollapsed = collapsed;
      panel.classList.toggle('bv-versions-collapsed', collapsed);
      // The same pill moves to the tab row's strip while the panes are hidden.
      if (collapsed) {
        tabActions.prepend(presentPill);
        // The 36 px strip is too narrow for the text: a compact up arrow stands in for it.
        presentPill.innerHTML = `<svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true">${ICON_PATHS.up}</svg>`;
        presentPill.setAttribute('aria-label', 'To Present');
        presentPill.title = 'To Present';
      } else {
        panes.append(presentPill);
        presentPill.textContent = 'To Present';
        presentPill.removeAttribute('aria-label');
        presentPill.title = PRESENT_TITLE;
      }
      updatePill();
      setCollapsedArrow();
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
    prompts,
    search,
    ghost,
    conversation,
    conversationBar: { title: barTitle, steps: barSteps }
  };
  shell.setView('tree');
  shell.setCollapsed(false);
  shell.setGrouping('grouped');
  shell.setDiffInNotebook(false);
  shell.setStatus('live');
  return shell;
}
