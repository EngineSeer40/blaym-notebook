import type { ChatMessageState } from "blaym-notebook-types";
import type { ContextEntry } from "../../viewer/context";
import { nearestEvent, promptEvents } from "../../viewer/turns";

const MIN = 60_000;
const e = (
  tick: number,
  kind: string,
  timeMs: number,
  author: ContextEntry["author"] = "ai",
  cellId: string | null = null,
  chatTurnId: string | null = null,
): ContextEntry => ({
  tick, timeMs, kind, author, confidence: "known", cellId, runId: null, chatTurnId,
});
const m = (id: string, kind: "person" | "agent", tick: number, timeMs: number): ChatMessageState => ({
  chatSource: "c", messageId: id, sender: kind, senderKind: kind, body: id,
  chatTimeMs: timeMs, addedTick: tick,
  toolCalls: [{ id: "t", title: "x", status: "completed" } as never],
});

describe("promptEvents", () => {
  test("groups prompts and code into Prompt > Code events", () => {
    const entries = [
      e(1, "edit", 0, "person", "z"), // before any prompt: in no event
      e(2, "chat_prompt", 1 * MIN, "person", null, "p1"),
      e(3, "chat_prompt", 2 * MIN, "person", null, "p2"), // within 3 min, no code: same event
      e(4, "chat_reply", 2 * MIN + 1000, "ai"),
      e(5, "edit", 3 * MIN, "ai", "a"),
      e(6, "run_error", 3 * MIN + 1000, "ai", "a"),
      e(7, "edit", 3 * MIN + 2000, "ai", "a"),
      e(8, "run_ok", 3 * MIN + 3000, "ai", "a"),
      e(9, "chat_prompt", 3 * MIN + 4000, "person", null, "p3"), // code since: new event
      e(10, "chat_reply", 3 * MIN + 5000, "ai"),
      e(11, "chat_prompt", 3 * MIN + 5000 + 3 * MIN, "person", null, "p4"), // pause: new event
      e(12, "edit", 7 * MIN, "person", "b"), // user's edit, in p4's event
      e(13, "chat_prompt", 7 * MIN + 1000, "person", null, "p5"), // user edit: new event, no code
      e(14, "edit", 7 * MIN + 1000 + 3 * MIN, "person", "c"), // hand edit after a pause: in no event
      e(15, "chat_prompt", 20 * MIN, "person", null, "p6"),
      { ...e(16, "run_started", 24 * MIN, "ai", "d"), runId: "r1" }, // run begins after a pause
      { ...e(17, "run_ok", 24 * MIN + 1000, "ai", "d"), runId: "r1" }, // quick run: still in no event
    ];
    const chat = [
      m("p1", "person", 2, MIN), m("p2", "person", 3, 2 * MIN), m("r", "agent", 4, 2 * MIN + 1000),
      m("p3", "person", 9, 0), m("r3", "agent", 10, 0), m("p4", "person", 11, 0), m("p5", "person", 13, 0), m("p6", "person", 15, 0),
    ];
    const ev = promptEvents(entries, chat);
    expect(ev.map((x) => x.turnIds)).toEqual([["p1", "p2"], ["p3"], ["p4"], ["p5"], ["p6"]]);
    expect(ev.map((x) => [x.firstTick, x.lastTick])).toEqual([[2, 8], [9, 10], [11, 12], [13, 13], [15, 15]]);
    expect(ev[0].chat.map((c) => c.messageId)).toEqual(["p1", "p2", "r"]);
    expect(ev[0].chat[0]).not.toHaveProperty("toolCalls");
    expect(ev[0].code.map((c) => c.tick)).toEqual([5, 6, 7, 8]);
    expect(ev[0].counts).toEqual({ messages: 3, cellsChanged: 1, runs: 2, failedRuns: 1 });
    expect(ev[2].code.map((c) => [c.tick, c.author])).toEqual([[12, "person"]]);
    expect(ev[3].code).toEqual([]); // the hand edit at tick 14 came after a pause
    expect(ev[3].counts).toEqual({ messages: 1, cellsChanged: 0, runs: 0, failedRuns: 0 });
    expect(ev[4].code).toEqual([]); // the run started 4 minutes after the prompt: not in the event
  });

  test("an AI change stored before its prompt, carrying the prompt's turn, is in that prompt's event", () => {
    const entries = [
      e(4, "insert", 1 * MIN - 2000, "ai", "a", "p1"), // the chat file was read after the edit landed
      e(5, "chat_prompt", 1 * MIN - 5000, "person", null, "p1"),
      e(6, "chat_reply", 1 * MIN + 1000, "ai"),
    ];
    const chat = [m("p1", "person", 5, 1 * MIN - 5000), m("r", "agent", 6, 1 * MIN + 1000)];
    const ev = promptEvents(entries, chat);
    expect(ev.map((x) => x.turnIds)).toEqual([["p1"]]);
    expect(ev[0].code.map((c) => c.tick)).toEqual([4]);
  });
});

describe("nearestEvent", () => {
  test("a turn, early code, a point after a pause and a point before the first prompt", () => {
    const entries = [
      e(1, "edit", 0, "person", "z"),
      e(3, "edit", 2 * MIN, "ai", "a", "p1"), // stored before its prompt
      e(4, "chat_prompt", 2 * MIN + 1000, "person", null, "p1"),
      e(5, "edit", 2 * MIN + 2000, "ai", "a"),
      e(6, "edit", 2 * MIN + 2000 + 4 * MIN, "person", "b"), // after a pause: in no event
    ];
    const events = promptEvents(entries, []);
    expect(events).toHaveLength(1);
    expect(nearestEvent(events, { firstTick: 4 })).toEqual({ event: events[0], exact: true });
    expect(nearestEvent(events, { firstTick: 3 })).toEqual({ event: events[0], exact: true });
    expect(nearestEvent(events, { firstTick: 6 })).toEqual({ event: events[0], exact: false });
    expect(nearestEvent(events, { firstTick: 1 })).toBeUndefined();
  });
});
