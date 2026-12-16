/**
 * @jest-environment jsdom
 */
import type { ChatMessageState } from "blaym-notebook-types";
import {
  renderConversation,
  CHAT_PLACEHOLDER,
} from "../../viewer/conversation";
import { promptTicks } from "../../viewer/turns";
import type { ContextEntry } from "../../viewer/context";

const msg = (
  messageId: string,
  senderKind: "person" | "agent",
  body: string,
  addedTick: number,
  extra: Partial<ChatMessageState> = {},
): ChatMessageState => ({
  chatSource: "c",
  messageId,
  sender: senderKind,
  senderKind,
  body,
  chatTimeMs: addedTick * 1000,
  addedTick,
  ...extra,
});

const entry = (
  tick: number,
  kind: string,
  chatTurnId: string | null = null,
): ContextEntry => ({
  tick,
  timeMs: tick * 1000,
  kind,
  author: "ai",
  confidence: "known",
  cellId: null,
  runId: null,
  chatTurnId,
});

describe("viewer conversation", () => {
  test("the conversation shows the full chat of the line and marks the prompt the shown moment is in", () => {
    const all = [
      msg("p1", "person", "first ask", 2),
      msg("r1", "agent", "on it", 3, {
        toolCalls: [
          {
            toolCallId: "t",
            title: "Edit cell",
            status: "completed",
            action: "edited",
          },
        ],
      }),
      msg("t1", "agent", "", 4, {
        toolCalls: [
          { toolCallId: "u", title: "Only call", status: "completed", action: "edited" },
        ],
      }),
      msg("p2", "person", "second ask", 8),
    ];
    const index = [
      entry(2, "chat_prompt", "p1"),
      entry(8, "chat_prompt", "p2"),
    ];
    const went: string[] = [];
    const nav = (at: number) => ({
      promptTicks: promptTicks(index),
      at,
      goto: (t: string) => went.push(t),
      turnAt: (tick: number) =>
        index.find((e) => e.tick === tick)?.chatTurnId ?? undefined,
      focusTick: promptTicks(index).filter((t) => t <= at).pop(),
    });
    const target = document.createElement("div");
    // shown at tick 3, the whole line is still there; the tool-call-only message is not
    renderConversation(target, all, nav(3));
    expect(target.textContent).toContain("first ask");
    expect(target.textContent).toContain("Edit cell");
    expect(target.textContent).toContain("completed");
    expect(target.textContent).toContain("second ask");
    expect(target.textContent).not.toContain("Only call");
    expect(target.querySelectorAll(".bv-chat-message")).toHaveLength(3);
    expect(target.querySelector(".bv-chat-focus")?.textContent).toContain("first ask");
    const steps = target.querySelectorAll<HTMLButtonElement>(".bv-chat-step");
    expect(steps[0].disabled).toBe(false);
    steps[1].click();
    target.querySelector<HTMLButtonElement>(".bv-chat-go")?.click();
    expect(went).toEqual(["p2", "p1"]);
    // no chat: the placeholder stays
    renderConversation(target, []);
    expect(target.textContent).toBe(CHAT_PLACEHOLDER);
  });
});
