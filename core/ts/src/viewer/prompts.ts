/**
 * The Prompts tab: one row per Prompt > Code event of the viewed line (`promptEvents`,
 * `turns.ts`): the first prompt's first line, its time span and counts. The selected
 * event opens two dropdowns: Chat (the messages, no tool calls) and Code (the event's
 * changes and runs as the Changes tab's rows, with their change bars and diff previews).
 * Selecting an event is one focus item `{ firstTick, lastTick, kind: 'turn' }` and a move
 * to its last moment, so the ghost book diffs the whole event against the moment before
 * its first prompt. The full chat is read once from the state at the line's last moment.
 */
import type { ChatMessageState } from "blaym-notebook-types";
import { changeStrip, createRowDetails } from "./changes";
import type { RowDeps } from "./changes";
import type { BaseCache } from "./diffbase";
import type { ContextEntry } from "./context";
import { el } from "./dom";
import type { IFocusItem } from "./focus";
import type { CellNamer } from "./cellname";
import { versions as versionItems } from "./modes";
import type { OutputRenderer } from "./ghost";
import type { Session } from "./session";
import type { Shell } from "./shell";
import { TEST_IDS } from "./testids";
import type { Timelines } from "./timelines";
import { promptEvents } from "./turns";
import type { PromptEvent } from "./turns";
import { clockTime, pointLine } from "./versions";

export const NO_CHAT = "No AI conversation recorded on this line.";

export interface PromptsDeps {
  session: Session;
  entries(): readonly ContextEntry[];
  /** The whole chat of the line, from the state at its last moment. */
  loadChat(): Promise<readonly ChatMessageState[]>;
  rows: Pick<RowDeps, "cache" | "render" | "showInNotebook" | "cellName">;
  /** Brings the Prompts tab up. */
  showView(): void;
}

export interface Prompts {
  /** Draws again when the tab is showing (after the tab, the entries or the focus changed). */
  refresh(): void;
  /** Opens the tab with the event that holds this turn selected ("prompt ↗"). */
  open(turnId: string): void;
}

const plural = (n: number, word: string): string =>
  `${n} ${word}${n === 1 ? "" : "s"}`;

/** The counts line of a collapsed row. */
export function countsLine(ev: PromptEvent): string {
  const c = ev.counts;
  const parts = [plural(c.messages, "message")];
  if (ev.code.length === 0) {
    parts.push("no changes");
  } else {
    if (c.cellsChanged > 0) parts.push(`${plural(c.cellsChanged, "cell")} changed`);
    if (c.runs > 0) {
      parts.push(
        `${plural(c.runs, "run")}${c.failedRuns ? ` (${c.failedRuns} failed)` : ""}`,
      );
    }
  }
  return parts.join(" · ");
}

function firstLine(text: string): string {
  return text.split("\n").find((l) => l.trim() !== "")?.trim() ?? "";
}

export function createPrompts(target: HTMLElement, deps: PromptsDeps): Prompts {
  const { session } = deps;
  const focus = session.focus;
  let chat: readonly ChatMessageState[] = [];
  let chatKey = "";
  let events: PromptEvent[] = [];
  let eventsFrom: unknown[] = [];
  let byTick = new Map<number, ContextEntry>();
  let drawn: unknown[] = [];
  /** Dropdowns the user opened or closed: `${firstTick}:chat|code` -> open. */
  const sections = new Map<string, boolean>();
  const details = createRowDetails({
    session,
    cache: deps.rows.cache,
    render: deps.rows.render,
    showInNotebook: deps.rows.showInNotebook,
    cellName: deps.rows.cellName,
    entries: deps.entries,
  });
  const list = el("div", "bv-prompts-list");
  target.replaceChildren(list);

  const itemOf = (ev: PromptEvent): IFocusItem => ({
    firstTick: ev.firstTick,
    lastTick: ev.lastTick,
    kind: "turn",
  });
  const selectedTurn = (ev: PromptEvent): boolean => {
    const s = focus.get().selected;
    return s?.kind === "turn" && s.firstTick === ev.firstTick;
  };
  /** An event is open when the selection is it or a point inside it. */
  const isOpen = (ev: PromptEvent): boolean => {
    const s = focus.get().selected;
    return !!s && s.firstTick >= ev.firstTick && s.lastTick <= ev.lastTick;
  };
  function selectEvent(ev: PromptEvent): void {
    focus.select(itemOf(ev));
    focus.goto(session.view().branchId, ev.lastTick);
  }
  function choose(p: { firstTick: number; lastTick: number; kind: string }): void {
    focus.select({ firstTick: p.firstTick, lastTick: p.lastTick, kind: p.kind });
    focus.goto(session.view().branchId, p.lastTick);
  }

  function messageRow(m: Omit<ChatMessageState, "toolCalls">): HTMLElement {
    const row = el("div", "bv-chat-message");
    const head = el("div", "bv-chat-head");
    const person = m.senderKind === "person";
    head.append(
      el("span", `bv-chip bv-chip-${person ? "you" : "ai"}`, person ? "user" : "AI"),
      el(
        "span",
        "bv-muted",
        new Date(m.chatTimeMs).toISOString().slice(11, 16),
      ),
    );
    row.append(head, el("div", "bv-chat-text", m.body));
    return row;
  }

  function section(
    ev: PromptEvent,
    name: "chat" | "code",
    title: string,
    fallbackOpen: boolean,
    fill: (box: HTMLElement) => void,
  ): HTMLElement {
    const key = `${ev.firstTick}:${name}`;
    const d = el("details", "bv-pe-section");
    d.open = sections.get(key) ?? fallbackOpen;
    d.addEventListener("toggle", () => sections.set(key, d.open));
    d.append(el("summary", "bv-pe-summary", title));
    const box = el("div", "bv-pe-box");
    fill(box);
    d.append(box);
    return d;
  }

  function codeRows(ev: PromptEvent, box: HTMLElement): void {
    // Changes and runs only (the event's code part), not restarts or outputs.
    const mine = new Set(ev.code.map((e) => e.tick));
    const inside = deps.entries().filter((e) => mine.has(e.tick));
    const points = versionItems(inside, {
      mode: "grouped",
      cellName: deps.rows.cellName,
    });
    const selected = focus.get().selected;
    const ctx = { redraw: () => draw(true), choose };
    for (const p of points) {
      const open = selected?.firstTick === p.firstTick && selected.kind !== "turn";
      const row = el("div", open ? "bv-rd-point bv-rd-open" : "bv-rd-point");
      const line = pointLine(
        p,
        deps.rows.cellName,
        details.result(p),
        p.marks.length > 0 ? changeStrip(p, details.counts(p)) : null,
      );
      line.addEventListener("click", () => choose(p));
      row.append(line);
      if (open) {
        const detail = details.detail(p, ctx);
        if (detail) row.append(detail);
      }
      box.append(row);
    }
    if (points.length === 0) {
      box.append(el("div", "bv-muted bv-pe-note", "No changes."));
    }
  }

  function eventRow(ev: PromptEvent): HTMLElement {
    const open = isOpen(ev);
    const row = el("div", open ? "bv-pe bv-pe-open" : "bv-pe");
    row.setAttribute("data-testid", TEST_IDS.promptEvent);
    row.setAttribute("data-tick", String(ev.firstTick));
    const head = el("div", "bv-pe-head");
    head.setAttribute("role", "button");
    head.tabIndex = 0;
    const first =
      chat.find((m) => m.messageId === ev.turnIds[0]) ??
      ev.chat.find((m) => m.senderKind === "person");
    const startMs = byTick.get(ev.firstTick)?.timeMs;
    const endMs = byTick.get(ev.lastTick)?.timeMs;
    const span =
      startMs === undefined
        ? ""
        : endMs === undefined || clockTime(endMs) === clockTime(startMs)
          ? clockTime(startMs)
          : `${clockTime(startMs)}–${clockTime(endMs)}`;
    const title = el(
      "div",
      "bv-pe-title",
      first ? firstLine(first.body) || "(empty prompt)" : "prompt",
    );
    title.title = first?.body ?? "";
    const sub = el("div", "bv-pe-sub bv-muted");
    sub.append(el("span", "bv-pe-time", span), el("span", undefined, countsLine(ev)));
    head.append(el("span", "bv-pe-chevron"), el("div", "bv-pe-text"));
    head.lastElementChild?.append(title, sub);
    const toggle = () => {
      if (selectedTurn(ev)) {
        focus.select(null);
      } else {
        selectEvent(ev);
      }
    };
    head.addEventListener("click", toggle);
    head.addEventListener("keydown", (k) => {
      if (k.key === "Enter" || k.key === " ") {
        k.preventDefault();
        toggle();
      }
    });
    row.append(head);
    if (open) {
      row.append(
        section(ev, "chat", `Chat · ${ev.chat.length}`, false, (box) => {
          for (const m of ev.chat) box.append(messageRow(m));
        }),
        section(ev, "code", `Code · ${ev.code.length}`, true, (box) =>
          codeRows(ev, box),
        ),
      );
    }
    return row;
  }

  function draw(force = false): void {
    if (target.hidden) return;
    const entries = deps.entries();
    const selected = focus.get().selected;
    const at = session.view().shown?.tick;
    const state = [entries, chat, selected, session.view().branchId, at];
    if (!force && state.every((v, i) => v === drawn[i])) return;
    const selectionMoved = state[2] !== drawn[2];
    drawn = state;
    if (eventsFrom[0] !== entries || eventsFrom[1] !== chat) {
      eventsFrom = [entries, chat];
      events = promptEvents(entries, chat);
      byTick = new Map(entries.map((e) => [e.tick, e]));
    }
    const top = list.scrollTop;
    if (events.length === 0) {
      list.replaceChildren(el("div", "bv-muted bv-pe-empty", NO_CHAT));
      return;
    }
    list.replaceChildren(...[...events].reverse().map(eventRow));
    list.scrollTop = top;
    if (selectionMoved) {
      list
        .querySelector(".bv-pe-open")
        ?.scrollIntoView?.({ block: "nearest" });
    }
  }

  function refresh(): void {
    if (target.hidden) return;
    const entries = deps.entries();
    const last = entries[entries.length - 1]?.tick;
    const key = `${session.view().branchId}:${last ?? ""}`;
    if (key !== chatKey && last !== undefined) {
      chatKey = key;
      void deps.loadChat().then((messages) => {
        if (chatKey === key) {
          chat = messages;
          draw();
        }
      });
    }
    draw();
  }
  details.onLoaded(() => draw(true));
  // Closing the row of a point or moving the shown moment changes what is open.
  focus.subscribe(() => refresh());

  return {
    refresh,
    open(turnId) {
      const ev = promptEvents(deps.entries(), chat).find((e) =>
        e.turnIds.includes(turnId),
      );
      if (!ev) return;
      deps.showView();
      selectEvent(ev);
      refresh();
    },
  };
}

/** Builds the tab on the shell and keeps it following the session; `main.ts` makes this one call. */
export function wirePrompts(o: {
  shell: Shell;
  session: Session;
  timelines: Timelines;
  cache: BaseCache;
  render: OutputRenderer;
  cellName: CellNamer;
  showInNotebook(): void;
  showView(): void;
}): Prompts {
  const prompts = createPrompts(o.shell.prompts, {
    session: o.session,
    entries: () => o.timelines.viewed(),
    loadChat: async () => {
      const entries = o.timelines.viewed();
      const last = entries[entries.length - 1]?.tick;
      if (last === undefined) return [];
      const state = await o.cache.load(o.session.view().branchId, last);
      return state?.chat ?? [];
    },
    rows: {
      cache: o.cache,
      render: o.render,
      showInNotebook: o.showInNotebook,
      cellName: o.cellName,
    },
    showView: o.showView,
  });
  o.session.subscribe(() => prompts.refresh());
  return prompts;
}
