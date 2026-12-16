/**
 * The conversation pane: the full chat of the viewed line, its tool calls by title and status, and steps to move
 * between turns. A calm placeholder shows when there is no chat. All text is set as text.
 */
import type { ChatMessageState } from "blaym-notebook-types";
import { chatMessage } from "./chatmessage";
import { el } from "./dom";
import { neighbours } from "./turns";

/** How the pane moves: the prompt moments of the viewed line, the shown moment, and the move to a prompt. */
export interface ConversationNav {
  promptTicks: readonly number[];
  at: number | undefined;
  /** Goes to the prompt of this turn (ghost book and Prompts tab together). */
  goto(turnId: string): void;
  /** The turn whose prompt is at this moment. */
  turnAt(tick: number): string | undefined;
  /** The moment of the prompt to mark and scroll into view (the shown moment's, or a selected event's). */
  focusTick?: number;
}

export const CHAT_PLACEHOLDER = "No AI conversation recorded";

/** Messages the user opened (long entries and error tracebacks), kept across redraws. */
const opened = new Set<string>();

/** The collapsible bar's parts: the title, and where the previous / next prompt steps go. */
export interface ConversationBar {
  title: HTMLElement;
  steps: HTMLElement;
}

/**
 * The conversation as it stood at the shown moment: the messages, or the placeholder.
 * With a `bar`, the title ("Conversation · N prompts") and the steps go there, not into `target`.
 */
export function renderConversation(
  target: HTMLElement,
  chat: readonly ChatMessageState[] | undefined,
  nav?: ConversationNav,
  bar?: ConversationBar,
): void {
  target.replaceChildren();
  // Messages with no text (tool calls only) are noise in the conversation.
  chat = chat?.filter((m) => m.body.trim() !== "");
  bar?.steps.replaceChildren();
  if (bar) {
    const n = nav?.promptTicks.length ?? 0;
    bar.title.textContent =
      chat && chat.length > 0
        ? `Conversation · ${n} ${n === 1 ? "prompt" : "prompts"}`
        : "Conversation";
  }
  if (!chat || chat.length === 0) {
    target.append(el("p", "bv-muted bv-chat-placeholder", CHAT_PLACEHOLDER));
    return;
  }
  if (nav) {
    const { prev, next } = neighbours(nav.promptTicks, nav.at);
    const steps = bar?.steps ?? el("div", "bv-chat-steps");
    for (const [label, tick] of [
      ["‹ previous prompt", prev],
      ["next prompt ›", next],
    ] as const) {
      const b = el("button", "bv-link bv-chat-step", label);
      b.type = "button";
      b.disabled = tick === undefined;
      if (tick !== undefined) {
        b.addEventListener("click", () => {
          const turn = nav.turnAt(tick);
          if (turn !== undefined) nav.goto(turn);
        });
      }
      if (bar) {
        // A button inside <summary> must not toggle the bar.
        b.addEventListener("click", (e) => e.stopPropagation());
      }
      steps.append(b);
    }
    if (!bar) {
      target.append(steps);
    }
  }
  let focused: HTMLElement | undefined;
  for (const m of chat) {
    const focus =
      nav?.focusTick !== undefined &&
      m.senderKind === "person" &&
      m.addedTick === nav.focusTick;
    const row = chatMessage(m, { goto: nav?.goto, opened, focus });
    if (focus) focused = row;
    target.append(row);
  }
  focused?.scrollIntoView?.({ block: "nearest" });
}
