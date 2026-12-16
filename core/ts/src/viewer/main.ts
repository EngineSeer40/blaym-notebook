import type { ChatMessageState } from "blaym-notebook-types";
import "./plotly-base.css";
import "./viewer.css";
import { createClient } from "./client";
import type { Backend } from "./client";
import {
  createHostChannel,
  requestSwitch,
  watchRecorder,
  windowPort,
} from "./host";
import { openBind } from "./bind";
import { el } from "./dom";
import { TEST_IDS } from "./testids";
import { createBaseCache } from "./diffbase";
import { createGhost } from "./ghost";
import { createOutputRenderer, createQuickOutputRenderer } from "./outputs";
import { createFrames, createSizeMemory } from "./frames";
import { createTimelines } from "./timelines";
import { createSession } from "./session";
import { createChanges } from "./changes";
import type { VersionMode } from "./modes";
import { createTree } from "./tree";
import { createSearch } from "./search";
import { loadLineChat, wirePrompts } from "./prompts";
import { createBranchControl } from "./branches";
import { cellName } from "./cellname";
import { renderConversation } from "./conversation";
import { promptTicks } from "./turns";
import { aboutLabel } from "./about";
import type { ServiceInfo } from "blaym-notebook-types";
import { createShell } from "./shell";
import type { PanelView, ShellStatus } from "./shell";
import { startTheme } from "./theme";

/** The address fragment: `#explorationId=..&mode=direct|host&base=..&branch=..&orientation=..`,
 * and optionally `versions=grouped|sessions` (the version list's mode), `view=changes` and `panel=collapsed|open` (the side panel), `search=` (open with a query typed), `branches=open` (the branch dropdown open), `tick=` (open looking back at that tick) and `select=` (select the timeline entry at that tick). */
function readFragment(): URLSearchParams {
  return new URLSearchParams(window.location.hash.replace(/^#/, ""));
}

const scheduler = {
  setTimeout: (fn: () => void, ms: number) => {
    const handle = window.setTimeout(fn, ms);
    return () => window.clearTimeout(handle);
  },
};

const hostPort = windowPort();
const params = readFragment();
// `accent=` (the host's highlight colour setting, passed in the page address) colours the tab, header buttons, branch crumb, logo and "To Present".
startTheme(window, hostPort, params.get("accent"));
const explorationId = params.get("explorationId") ?? "";
const mode = params.get("mode") === "direct" ? "direct" : "host";
const channel =
  mode === "direct"
    ? undefined
    : createHostChannel({ port: hostPort, scheduler });
const backend: Backend = channel
  ? { kind: "host", channel }
  : { kind: "direct", base: params.get("base") ?? "" };

const client = createClient({ backend, scheduler });
const session = createSession({
  client,
  explorationId,
  activeBranchId: params.get("branch") ?? "",
  switchHost: (branchId) =>
    requestSwitch(branchId, undefined, () =>
      askUnsaved ? askUnsaved() : Promise.resolve(false),
    ),
});
/** Asks in this page whether to save the notebook's unsaved changes and switch (set once the shell exists). */
let askUnsaved: (() => Promise<boolean>) | undefined;

/** The remembered side panel choices; the webview may block local storage, so every use is guarded. */
const STORE_KEY = "blaym-panel";
function recall(): {
  view?: string;
  collapsed?: boolean;
  grouping?: string;
  hidden?: string[];
  diff?: boolean;
} {
  try {
    return JSON.parse(window.localStorage.getItem(STORE_KEY) ?? "{}");
  } catch {
    return {};
  }
}
function remember(patch: object): void {
  try {
    window.localStorage.setItem(
      STORE_KEY,
      JSON.stringify({ ...recall(), ...patch }),
    );
  } catch {
    // Not remembered; the panel still works.
  }
}

const app = document.getElementById("app");
if (app) {
  const shell = createShell(app);
  askUnsaved = () =>
    new Promise<boolean>((resolve) => {
      const slot = shell.bindSlot;
      const box = el("div", "bv-bind-box");
      const popup = el("div", "bv-bind-popup");
      popup.append(box);
      const answer = (accept: boolean) => {
        slot.replaceChildren();
        resolve(accept);
      };
      const button = (
        text: string,
        testId: string,
        accept: boolean,
        title: string,
      ) => {
        const b = el("button", "bv-button", text);
        b.type = "button";
        b.title = title;
        b.setAttribute("data-testid", testId);
        b.addEventListener("click", () => answer(accept));
        return b;
      };
      const buttons = el("div", "bv-bind-buttons");
      buttons.append(
        button(
          "Cancel",
          TEST_IDS.unsavedCancel,
          false,
          "Stay on this branch and keep your unsaved changes",
        ),
        button(
          "Save and switch",
          TEST_IDS.unsavedSave,
          true,
          "Save the notebook, then switch",
        ),
      );
      box.append(
        el("div", "bv-bind-title", "Unsaved changes"),
        el(
          "div",
          undefined,
          "This notebook has changes that are not saved. Save them and switch, or cancel and stay as you are.",
        ),
        buttons,
      );
      slot.replaceChildren(popup);
    });
  // The version label is a courtesy: no answer, no label.
  void client
    .request("info", {})
    .then((info) => shell.setAbout(aboutLabel(info as ServiceInfo)))
    .catch(() => undefined);
  const timelines = createTimelines({ client, explorationId, session });
  const isMode = (v: unknown): v is VersionMode =>
    v === "grouped" || v === "sessions";
  const versionsParam = params.get("versions");
  const versionMode: VersionMode = isMode(versionsParam)
    ? versionsParam
    : isMode(recall().grouping)
      ? (recall().grouping as VersionMode)
      : "grouped";
  shell.setGrouping(versionMode);
  shell.onGroupingChange((mode) => {
    remember({ grouping: mode });
    shell.setGrouping(mode);
    changesList.setMode(mode);
    treeView.setMode(mode);
  });
  // Cells are named by their place and first line, from the state on show when it has them.
  const nameCell = (cellId: string, entryIndex?: number | null): string => {
    const result = session.view().shown?.result;
    const cells = result?.status === "ok" ? result.state.notebook.cells : [];
    const at = cells.findIndex((c) => c.cellId === cellId);
    return at >= 0
      ? cellName(cells[at].code, at)
      : cellName(undefined, entryIndex);
  };
  // One base cache and one output renderer serve the ghost book and the change rows.
  const baseCache = createBaseCache(client, explorationId);
  const sizes = createSizeMemory();
  const renderOutput = createOutputRenderer({
    fetchBlob: (contentHash) => client.blob({ explorationId, contentHash }),
    sizes,
  });
  // "diff in notebook": the ghost book draws the selected point's diff only when on.
  let diffInNotebook = !!recall().diff;
  shell.setDiffInNotebook(diffInNotebook);
  shell.onDiffInNotebookChange((on) => {
    diffInNotebook = on;
    remember({ diff: on });
    shell.setDiffInNotebook(on);
    ghostRefresh();
  });
  const showInNotebook = () => {
    if (!diffInNotebook) {
      diffInNotebook = true;
      remember({ diff: true });
      shell.setDiffInNotebook(true);
    }
    ghostShow();
  };
  const changesList = createChanges(
    shell.changes,
    session,
    versionMode,
    nameCell,
    { cache: baseCache, render: renderOutput, showInNotebook },
  );
  // `frames=moving` (harness) holds the moving state; `pace` and `lag` tune the typing.
  const frames = createFrames({ hold: params.get("frames") === "moving" });
  const scrollParam = params.get("tscroll");
  const treeView = createTree(shell.tree, session, timelines, nameCell, {
    zoom: Number(params.get("zoom")) || undefined,
    scroll:
      scrollParam === "oldest"
        ? "oldest"
        : scrollParam
          ? Number(scrollParam)
          : undefined,
    legend: params.get("legend") === "open",
    hidden: recall().hidden,
    onHiddenChange: (hidden) => remember({ hidden }),
    onPresentOff: (off) => shell.setTreePresentOff(off),
    frames,
  });
  treeView.setMode(versionMode);
  // "To Present": back to the latest state of the active branch, then the present into view.
  shell.onToPresent(() => {
    if (session.view().mode === "lookingBack") {
      session.focus.select(null);
    }
    session.backToNow();
    treeView.showPresent();
  });
  // The view: anything unknown, a remembered `list` included, falls back to changes.
  const isView = (v: unknown): v is PanelView =>
    v === "changes" || v === "tree" || v === "prompts";
  // The view shown before a search began, and the one the panel returns to.
  let before: PanelView = "tree";
  let searching = false;
  const wantView = params.get("view") ?? recall().view;
  let panelView: PanelView = "tree";
  let ghostRefresh: () => void = () => undefined;
  let ghostShow: () => void = () => undefined;
  let promptsRefresh: () => void = () => undefined;
  const showView = (view: PanelView) => {
    if (view !== "search") {
      before = view;
    }
    panelView = view;
    shell.setView(view);
    changesList.refresh();
    treeView.refresh();
    promptsRefresh();
    ghostRefresh();
  };
  shell.onViewChange((view) => {
    remember({ view });
    showView(view);
  });
  const search = createSearch(shell.search, {
    client,
    explorationId,
    session,
    timelines,
    scheduler,
  });
  // A query shows the hits; clearing it (Escape too) returns to the earlier view.
  const onSearch = (text: string) => {
    search.setQuery(text);
    const active = text.trim() !== "";
    if (active !== searching) {
      searching = active;
      showView(active ? "search" : before);
    }
  };
  createBranchControl(
    shell.branches,
    session,
    timelines,
    client,
    explorationId,
    params.get("branches") === "open",
  );
  shell.onSearch(onSearch);
  shell.onCollapseChange((collapsed) => {
    remember({ collapsed });
    shell.setCollapsed(collapsed);
  });
  shell.setCollapsed(
    params.has("panel")
      ? params.get("panel") === "collapsed"
      : !!recall().collapsed,
  );
  // `side=right` (the host's setting, passed in the page address) puts the side panel on the right; no answer, left.
  shell.setSide(params.get("side") === "right" ? "right" : "left");
  showView(isView(wantView) ? wantView : "tree");
  // `search=` opens with that query typed (the harness).
  const wantSearch = params.get("search");
  if (wantSearch) {
    shell.setSearch(wantSearch);
    onSearch(wantSearch);
  }
  const prompts = wirePrompts({
    shell,
    session,
    timelines,
    cache: baseCache,
    render: renderOutput,
    cellName: nameCell,
    showInNotebook,
    showView: () => {
      remember({ view: "prompts" });
      showView("prompts");
    },
  });
  promptsRefresh = prompts.refresh;
  const ghost = createGhost(
    shell.ghost,
    session,
    channel?.live,
    renderOutput,
    {
      cache: baseCache,
      active: () =>
        (panelView === "changes" || panelView === "prompts") && diffInNotebook,
    },
    {
      frames,
      output: createQuickOutputRenderer(sizes),
      pace: Number(params.get("pace")) || undefined,
      lagMs: Number(params.get("lag")) || undefined,
    },
    nameCell,
    (turnId) => prompts.open(turnId),
  );
  ghostRefresh = ghost.refresh;
  ghostShow = ghost.show;

  // `disconnected` wins over `catching up`, which wins over `ghost view` and `live`.
  const statusOf = (view: ReturnType<typeof session.view>): ShellStatus =>
    session.connection() === "reconnecting"
      ? "disconnected"
      : view.freshness === "catchingUp"
        ? "catchingUp"
        : view.mode === "lookingBack"
          ? "ghost"
          : "live";
  let namedFrom: unknown;
  let chatDrawn = false;
  let drawnChat: unknown;
  let drawnAt: number | undefined;
  let drawnFocus: number | undefined;
  let drawnEntries: unknown;
  // The full chat of the viewed line (the Prompts tab's loader), not cut at the shown moment.
  let lineChat: readonly ChatMessageState[] | undefined;
  let lineChatKey = "";
  let lineChatBranch: string | undefined;
  const renderView = () => {
    const view = session.view();
    shell.setLookingBack(view.mode === "lookingBack");
    const result = view.shown?.result;
    const entries = timelines.viewed();
    const lastTick = entries[entries.length - 1]?.tick;
    const chatKey = `${view.branchId}:${lastTick ?? ""}`;
    if (lastTick !== undefined && chatKey !== lineChatKey) {
      lineChatKey = chatKey;
      void loadLineChat({ session, timelines, cache: baseCache }).then((all) => {
        if (lineChatKey === chatKey) {
          lineChat = all;
          lineChatBranch = view.branchId;
          renderView();
        }
      });
    }
    // Until it is loaded, draw what is at hand (the shown moment's chat) rather than nothing.
    // A chat loaded for another branch is never shown (stale); the same branch's earlier chat is a prefix.
    const chat =
      (lineChatBranch === view.branchId ? lineChat : undefined) ??
      (result?.status === "ok" ? result.state.chat : undefined);
    const at = view.shown?.tick;
    const sel = session.focus.get().selected;
    const focusTick =
      sel?.kind === "turn"
        ? sel.firstTick
        : at === undefined
          ? undefined
          : promptTicks(entries).filter((t) => t <= at).pop();
    if (
      !chatDrawn ||
      focusTick !== drawnFocus ||
      chat !== drawnChat ||
      at !== drawnAt ||
      entries !== drawnEntries
    ) {
      chatDrawn = true;
      drawnChat = chat;
      drawnAt = at;
      drawnFocus = focusTick;
      drawnEntries = entries;
      renderConversation(shell.conversation, chat, {
        promptTicks: promptTicks(entries),
        at,
        goto: (turnId) => prompts.open(turnId),
        turnAt: (tick) =>
          entries.find((e) => e.kind === "chat_prompt" && e.tick === tick)
            ?.chatTurnId ?? undefined,
        focusTick,
      }, shell.conversationBar);
    }
    if (result !== namedFrom) {
      namedFrom = result;
      changesList.setEntries(timelines.viewed());
    }
    // Only the active branch's own steps count; global ticks include other branches.
    const from = view.lookingBackFromTip;
    shell.setStatus(
      statusOf(view),
      view.mode === "lookingBack" && from !== undefined
        ? timelines.own(session.activeBranchId()).filter((e) => e.tick > from)
            .length
        : 0,
    );
    if (result && result.status === "ok") {
      shell.setNotebook(result.state.notebook.path);
    }
  };
  // The switch line: switching, or a problem to dismiss. The way back is the branch dropdown.
  const renderSwitch = () => {
    const problem = session.problem();
    shell.setSwitch({
      busy: session.switching(),
      problem: problem
        ? { text: problem, onDismiss: () => session.dismissProblem() }
        : undefined,
    });
  };
  session.subscribe(renderView);
  session.subscribe(renderSwitch);
  renderView();
  renderSwitch();
  let bindInstance: string | undefined;
  watchRecorder((line, instanceId) => {
    shell.setRecorder(line);
    if (instanceId === bindInstance) {
      return;
    }
    // a new recorder id: ask once whether other histories share this notebook's cells
    bindInstance = instanceId;
    shell.setBind(false);
    if (instanceId) {
      void client
        .candidates({ notebookId: explorationId })
        .then((r) => {
          if (bindInstance === instanceId) {
            shell.setBind(r.candidates.length > 0);
          }
        })
        .catch(() => undefined);
    }
  });
  shell.onBind(() => {
    if (bindInstance) {
      openBind(shell.bindSlot, client, explorationId, bindInstance);
    }
  });

  const showEntries = () => {
    const entries = timelines.viewed();
    changesList.setEntries(entries);
    ghost.setEntries(entries);
    promptsRefresh();
    treeView.update();
    renderView();
  };
  void timelines.sync().then(() => {
    showEntries();
    const select = Number(params.get("select"));
    const entry = timelines.viewed().find((e) => e.tick === select);
    if (entry) {
      session.focus.select({
        firstTick: entry.tick,
        lastTick: entry.tick,
        kind: entry.kind,
      });
    }
    const tick = Number(params.get("tick"));
    if (tick > 0) {
      session.focus.goto(session.view().branchId, tick);
    }
    // From here on, the timelines follow the active branch's tip.
    session.subscribe(() => {
      void timelines.sync().then(showEntries);
    });
  });
}
session.start();
