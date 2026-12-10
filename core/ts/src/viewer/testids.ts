/**
 * The `data-testid` values of the viewer elements the Galata scenarios use. A frozen
 * table of names: the viewer sets them as attributes and the Galata helpers select by
 * them (`jupyter/ui-tests/tests/helpers.ts` imports this file by a relative path).
 * Attributes only: nothing in the viewer reads them back.
 */
export const TEST_IDS = Object.freeze({
  notebookName: "bv-notebook-name",
  /** A ghost book cell card, code or text. */
  ghostCell: "bv-ghost-cell",
  /** The slow-answer "loading" tag in the book header. */
  loadingTag: "bv-loading-tag",
  bookHead: "bv-book-head",
  /** The header label; its `data-tick` says which tick the ghost book shows. */
  bookLabel: "bv-book-label",
  backToNow: "bv-back-to-now",
  tabTree: "bv-tab-tree",
  tabChanges: "bv-tab-changes",
  tabPrompts: "bv-tab-prompts",
  /** A Prompt > Code event row of the Prompts tab; carries `data-tick` (its first prompt). */
  promptEvent: "bv-prompt-event",
  /** A tree badge or a tree row; both carry `data-tick`. */
  treeMarker: "bv-tree-marker",
  treeScroll: "bv-tree-scroll",
  treeZoomIn: "bv-tree-zoom-in",
  treeFit: "bv-tree-fit",
  versionRow: "bv-version-row",
  /** The header icon that opens the search field. */
  searchToggle: "bv-search-toggle",
  searchInput: "bv-search-input",
  searchHit: "bv-search-hit",
  branchButton: "bv-branch-button",
  branchMenu: "bv-branch-menu",
  branchRow: "bv-branch-row",
  branchSwitch: "bv-branch-switch",
  branchFromHere: "bv-branch-from-here",
  /** The "rename" item in the branch menu: renames the viewed branch. */
  branchRename: "bv-branch-rename",
  branchNameField: "bv-branch-name-field",
  /** "Bind history" popup: the header button, the list, a row, and the buttons. */
  bindButton: "bv-bind-button",
  /** The header "More" (overflow) button that holds the Bind item. */
  moreButton: "bv-more-button",
  bindList: "bv-bind-list",
  bindRow: "bv-bind-row",
  bindStartFresh: "bv-bind-start-fresh",
  bindBind: "bv-bind-bind",
  bindYes: "bv-bind-yes",
  bindNo: "bv-bind-no",
  /** The "Unsaved changes" question of a branch switch, asked in the history window. */
  unsavedCancel: "bv-unsaved-cancel",
  unsavedSave: "bv-unsaved-save",
  /** The History button of the JupyterLab status bar. */
  historyButton: "blaym-history-button",
  /** The iframe of the history panel in JupyterLab. */
  historyFrame: "blaym-history-frame",
  /** The Blaym item of the JupyterLab status bar; its `data-blaym-state` is the recording state. */
  statusBar: "blaym-status",
  /** The on/off switch inside the status bar item. */
  statusToggle: "blaym-toggle",
});
