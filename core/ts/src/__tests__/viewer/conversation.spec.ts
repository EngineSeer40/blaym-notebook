/**
 * @jest-environment jsdom
 */
import type { ChatMessageState } from "blaym-notebook-types";
import {
  renderConversation,
  CHAT_PLACEHOLDER,
} from "../../viewer/conversation";
import { renderGhostBook } from "../../viewer/ghost";
import { promptTick, promptTicks } from "../../viewer/turns";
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
  test("the pane at a moment shows only the messages up to it, with tool calls, and steps between prompts", () => {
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
      msg("p2", "person", "second ask", 8),
    ];
    const index = [
      entry(2, "chat_prompt", "p1"),
      entry(8, "chat_prompt", "p2"),
    ];
    const moved: number[] = [];
    const nav = (at: number) => ({
      promptTicks: promptTicks(index),
      at,
      goto: (t: number) => moved.push(t),
    });
    const target = document.createElement("div");
    // the rebuilt state at tick 3 holds the first two messages only
    renderConversation(target, all.slice(0, 2), nav(3));
    expect(target.textContent).toContain("first ask");
    expect(target.textContent).toContain("Edit cell");
    expect(target.textContent).toContain("completed");
    expect(target.textContent).not.toContain("second ask");
    const steps = target.querySelectorAll<HTMLButtonElement>(".bv-chat-step");
    expect(steps[0].disabled).toBe(false);
    steps[1].click();
    expect(moved).toEqual([8]);
    // no chat: the placeholder stays
    renderConversation(target, []);
    expect(target.textContent).toBe(CHAT_PLACEHOLDER);
  });

  test('"prompt ↗" on an AI cell moves to the turn\'s prompt', () => {
    const index = [entry(2, "chat_prompt", "p1"), entry(5, "edit", "p1")];
    const moved: number[] = [];
    const target = document.createElement("div");
    renderGhostBook(target, {
      state: {
        schemaVersion: 2,
        position: { branchId: "b", tick: 5, lastEventTick: 5, branchCount: 1 },
        notebook: {
          path: "n.ipynb",
          metadata: {},
          cells: [
            {
              cellId: "c1",
              cellType: "code",
              code: "x = 1",
              revision: 1,
              metadata: {},
              outputs: [],
            },
          ],
        },
        runs: [],
      } as never,
      header: "h",
      loading: false,
      focusedCell: null,
      onFocus: () => undefined,
      authors: new Map([
        ["c1", { author: "ai", confidence: "known", chatTurnId: "p1" }],
      ]),
      onPrompt: (turnId) => {
        const at = promptTick(index, turnId);
        if (at !== undefined) {
          moved.push(at);
        }
      },
    });
    target.querySelector<HTMLButtonElement>(".bv-prompt-link")?.click();
    expect(moved).toEqual([2]);
  });
});
