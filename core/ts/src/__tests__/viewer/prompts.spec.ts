/**
 * @jest-environment jsdom
 */
import type { ChatMessageState } from "blaym-notebook-types";
import type { ContextEntry } from "../../viewer/context";
import { baseTick } from "../../viewer/diffbase";
import { createFocus } from "../../viewer/focus";
import { createPrompts } from "../../viewer/prompts";
import type { Session } from "../../viewer/session";

const entry = (
  tick: number,
  kind: string,
  timeMs: number,
  chatTurnId: string | null = null,
): ContextEntry => ({
  tick, timeMs, kind, author: kind === "chat_prompt" ? "person" : "ai",
  confidence: "known", cellId: kind === "edit" ? "a" : null, runId: null, chatTurnId,
});
const entries = [
  entry(1, "edit", 0),
  entry(2, "chat_prompt", 1000, "p1"),
  entry(3, "edit", 2000),
  entry(4, "chat_prompt", 3000, "p2"), // code since p1: a second event
  entry(5, "edit", 4000),
];
const chat = ["p1", "p2"].map((id, i) => ({
  chatSource: "c", messageId: id, sender: "u", senderKind: "person", body: `ask ${id}\nmore`,
  chatTimeMs: i, addedTick: i === 0 ? 2 : 4,
})) as ChatMessageState[];

function setup() {
  const moved: number[] = [];
  const focus = createFocus("b", (_b, tick) => moved.push(tick));
  const session = {
    focus: focus.store,
    view: () => ({ branchId: "b", shown: { tick: 5 } }),
  } as unknown as Session;
  const shown: string[] = [];
  const target = document.createElement("div");
  const prompts = createPrompts(target, {
    session,
    entries: () => entries,
    loadChat: () => Promise.resolve(chat),
    rows: { cache: { peek: () => undefined, load: () => Promise.resolve(undefined) }, render: () => undefined },
    showView: () => shown.push("prompts"),
  });
  return { moved, focus, target, prompts, shown };
}

describe("the Prompts tab", () => {
  test("selecting an event selects its turn item and the ghost diff base is the moment before its prompt", async () => {
    const { moved, focus, target, prompts } = setup();
    prompts.refresh();
    await Promise.resolve();
    await Promise.resolve();
    const rows = target.querySelectorAll<HTMLElement>(".bv-pe-head");
    expect(rows).toHaveLength(2);
    expect(rows[0].textContent).toContain("ask p2");
    rows[1].click(); // the older event
    const selected = focus.store.get().selected;
    expect(selected).toEqual({ firstTick: 2, lastTick: 3, kind: "turn" });
    expect(moved).toEqual([3]);
    expect(baseTick(entries, selected!.firstTick)).toBe(1);
  });

  test("going to a prompt moves to its moment and opens the tab on its event with both dropdowns open", async () => {
    const { moved, focus, target, prompts, shown } = setup();
    prompts.refresh();
    await Promise.resolve();
    await Promise.resolve();
    prompts.open("p2"); // from the conversation or from "prompt ↗"
    expect(shown).toEqual(["prompts"]);
    expect(focus.store.get().selected).toEqual({ firstTick: 4, lastTick: 5, kind: "turn" });
    expect(moved).toEqual([4]);
    expect(target.querySelector(".bv-pe-open")?.getAttribute("data-tick")).toBe("4");
    const sections = target.querySelectorAll<HTMLDetailsElement>(".bv-pe-section");
    expect(sections).toHaveLength(2);
    expect(Array.from(sections).every((d) => d.open)).toBe(true);
  });

  test("an event shows no tool-call-only message and no unchanged run, and draws no empty section", async () => {
    const run = (tick: number, ms: number, outputsChanged: boolean | null): ContextEntry => ({
      ...entry(tick, "run_ok", ms),
      runId: `r${tick}`,
      outputsChanged,
    });
    const es = [entry(1, "chat_prompt", 1000, "q1"), run(2, 2000, false)];
    const msgs = [
      { chatSource: "c", messageId: "q1", sender: "u", senderKind: "person", body: "ask", chatTimeMs: 0, addedTick: 1 },
      { chatSource: "c", messageId: "a1", sender: "ai", senderKind: "ai", body: " ", chatTimeMs: 1, addedTick: 2 },
    ] as ChatMessageState[];
    const focus = createFocus("b", () => undefined);
    const session = {
      focus: focus.store,
      view: () => ({ branchId: "b", shown: { tick: 2 } }),
    } as unknown as Session;
    const target = document.createElement("div");
    const prompts = createPrompts(target, {
      session,
      entries: () => es,
      loadChat: () => Promise.resolve(msgs),
      rows: { cache: { peek: () => undefined, load: () => Promise.resolve(undefined) }, render: () => undefined },
      showView: () => undefined,
    });
    prompts.refresh();
    await Promise.resolve();
    await Promise.resolve();
    prompts.open("q1");
    expect(target.querySelectorAll(".bv-pe-section")).toHaveLength(1); // Chat (the prompt) only
    expect(target.textContent).toContain("Chat · 1");
    expect(target.textContent).not.toContain("Code");
    expect(target.querySelector(".bv-pe-sub")?.textContent).toContain("1 message · no changes");
  });

  test("Down and Up step through the events, newest first, each selected with the ghost book at its last moment", async () => {
    const es = [
      entry(1, "chat_prompt", 1000, "p1"),
      entry(2, "edit", 2000),
      entry(3, "chat_prompt", 3000, "p2"),
      entry(4, "edit", 4000),
      entry(5, "chat_prompt", 5000, "p3"),
      entry(6, "edit", 6000),
    ];
    const moved: number[] = [];
    const focus = createFocus("b", (_b, tick) => moved.push(tick));
    const session = {
      focus: focus.store,
      view: () => ({ branchId: "b", shown: { tick: 6 } }),
    } as unknown as Session;
    const target = document.createElement("div");
    const prompts = createPrompts(target, {
      session,
      entries: () => es,
      loadChat: () => Promise.resolve([]),
      rows: { cache: { peek: () => undefined, load: () => Promise.resolve(undefined) }, render: () => undefined },
      showView: () => undefined,
    });
    prompts.refresh();
    await Promise.resolve();
    await Promise.resolve();
    const list = target.querySelector<HTMLElement>(".bv-prompts-list")!;
    const key = (k: string) => list.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true }));
    const first = () => focus.store.get().selected?.firstTick;
    key("ArrowDown"); // nothing open: Down picks the newest
    expect(first()).toBe(5);
    key("ArrowDown");
    expect(first()).toBe(3);
    key("ArrowDown");
    expect(first()).toBe(1);
    key("ArrowDown"); // at the end: nothing
    key("ArrowUp");
    expect(first()).toBe(3);
    expect(moved).toEqual([6, 4, 2, 4]);
  });
});
