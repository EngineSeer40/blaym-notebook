/**
 * @jest-environment jsdom
 */
import type { ChatMessageState, TimelineIndexResponse } from "blaym-notebook-types";
import { entryAt } from "../../viewer/context";
import type { ContextEntry } from "../../viewer/context";
import { createRowDetails } from "../../viewer/changes";
import type { BaseCache } from "../../viewer/diffbase";
import { createFocus } from "../../viewer/focus";
import { sessions, withoutQuietGaps } from "../../viewer/modes";
import { createPrompts } from "../../viewer/prompts";
import type { Session } from "../../viewer/session";
import { promptEvents } from "../../viewer/turns";

// Node's own modules, declared here because the project does not depend on @types/node.
declare const require: (name: string) => any;
declare const __dirname: string;
const { existsSync, readFileSync } = require("fs");
const { join } = require("path");

// The fixture is a recording from a local store, kept out of the repo because it holds local
// paths, so the suite runs only where it exists.
const fixturePath = join(__dirname, "..", "..", "..", "..", "..", "fixtures", "viewer", "recorded", "prompts-ticks-225-300.json");
const hasFixture: boolean = existsSync(fixturePath);
const raw = hasFixture
  ? JSON.parse(readFileSync(fixturePath, "utf8"))
  : { main: { ticks: [] }, branch: { ticks: [] }, mainChat: [], branchChat: [] };
const entriesOf = (idx: TimelineIndexResponse): ContextEntry[] =>
  idx.ticks.map((_, i) => entryAt(idx, i));
const main = entriesOf(raw.main);
const branch = entriesOf(raw.branch);
// The line as the owner saw it: main to tick 265, the branch point at 266, then the branch.
const line = [...main, ...branch.filter((e) => e.tick >= 266)];
const chat = [...raw.mainChat, ...raw.branchChat.filter((m: ChatMessageState) => m.addedTick >= 266)] as ChatMessageState[];
const T = (tick: number) => line.find((e) => e.tick === tick)!;

(hasFixture ? describe : describe.skip)("recorded Prompt > Code events (owner's store, ticks 225-300)", () => {
  test("A: the 22:53 prompt's event holds its run although Blaym's kernel_start (tick 232) was stamped earlier", () => {
    const events = promptEvents(line, chat);
    const ev = events.find((e) => e.firstTick === 228)!;
    expect({
      eventEndsBeforeItStarts: T(ev.lastTick).timeMs < T(ev.firstTick).timeMs,
      runAt233To235InEvent: ev.lastTick >= 235,
    }).toEqual({ eventEndsBeforeItStarts: false, runAt233To235InEvent: true });
  });

  test("B: hand edits at 01:19 (ticks 267-271), long after the 22:59 prompt's code (tick 246), are in no event", () => {
    const ev = promptEvents(line, chat).find((e) => e.firstTick === 239)!;
    const handEdits = ev.code.map((c) => c.tick).filter((t) => t >= 267 && t <= 271);
    expect({ ticksInThe2259Event: handEdits, eventLastTick: ev.lastTick < 267 }).toEqual({
      ticksInThe2259Event: [],
      eventLastTick: true,
    });
  });

  test("C: an event's Code count equals the code rows it shows (one cell edited several times is one row)", async () => {
    // The 22:59 prompt, its code at 246, and the person's edits of one cell (267-271) kept at
    // their recorded spacing but moved to just after 246, so this holds whatever test B finds.
    const shift = T(246).timeMs + 10_000 - T(267).timeMs;
    const entries = line
      .filter((e) => e.tick >= 239 && e.tick <= 246 || e.tick >= 267 && e.tick <= 271)
      .map((e) => (e.tick >= 267 ? { ...e, timeMs: e.timeMs + shift } : e));
    const focus = createFocus("b", () => undefined);
    const session = {
      focus: focus.store,
      view: () => ({ branchId: "b", shown: { tick: 271 } }),
    } as unknown as Session;
    const target = document.createElement("div");
    const prompts = createPrompts(target, {
      session,
      entries: () => entries,
      loadChat: () => Promise.resolve(chat),
      rows: { cache: { peek: () => undefined, load: () => Promise.resolve(undefined) }, render: () => undefined },
      showView: () => undefined,
    });
    prompts.refresh();
    await Promise.resolve();
    await Promise.resolve();
    prompts.open(entries.find((e) => e.tick === 239)!.chatTurnId!);
    const code = Array.from(target.querySelectorAll<HTMLDetailsElement>(".bv-pe-section")).find((d) =>
      d.querySelector("summary")?.textContent?.startsWith("Code"),
    )!;
    const shown = Number(/Code · (\d+)/.exec(code.querySelector("summary")!.textContent!)![1]);
    const rows = code.querySelectorAll(".bv-rd-point").length;
    expect({ codeCountInTitle: shown, codeRowsShown: rows }).toEqual({
      codeCountInTitle: rows,
      codeRowsShown: rows,
    });
  });

  test("D: an opened Session in Changes lists no chat prompt or reply rows", () => {
    const item = sessions(withoutQuietGaps(line)).find((s) => s.firstTick <= 239 && s.lastTick >= 239)!;
    const inside = line.filter((e) => e.tick >= item.firstTick && e.tick <= item.lastTick);
    const chatInside = inside.filter((e) => e.kind === "chat_prompt" || e.kind === "chat_reply").length;
    const focus = createFocus("b", () => undefined);
    const session = {
      focus: focus.store,
      view: () => ({ branchId: "b", shown: { tick: 300 } }),
    } as unknown as Session;
    const details = createRowDetails({
      session,
      cache: { peek: () => undefined, load: () => Promise.resolve(undefined) } as unknown as BaseCache,
      render: () => undefined,
      entries: () => line,
    });
    const box = details.detail(item, { redraw: () => undefined, choose: () => undefined } as never)!;
    const kinds = Array.from(box.querySelectorAll(".bv-vl-kind")).map((k) => k.textContent);
    const chatRows = kinds.filter((k) => k === "Prompt" || k === "Reply");
    expect({ sessionHoldsChatEntries: chatInside > 0, chatRowsInSession: chatRows }).toEqual({
      sessionHoldsChatEntries: true,
      chatRowsInSession: [],
    });
  });
});
