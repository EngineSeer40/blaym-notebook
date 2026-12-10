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

  test("prompt ↗ opens the tab with the turn's event selected", () => {
    const { moved, focus, prompts, shown } = setup();
    prompts.open("p2");
    expect(shown).toEqual(["prompts"]);
    expect(focus.store.get().selected).toEqual({ firstTick: 4, lastTick: 5, kind: "turn" });
    expect(moved).toEqual([5]);
  });
});
