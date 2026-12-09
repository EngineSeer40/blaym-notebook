/**
 * The conversation pane: the chat as it stood at the shown moment
 * (`RebuiltState.chat`), its tool calls by title and status, and steps to move
 * between turns. A calm placeholder shows when there is no chat. All text is set as text.
 */
import type { ChatMessageState } from "blaym-notebook-types";
import { el } from "./dom";
import { neighbours } from "./turns";

/** How the pane moves: the prompt moments of the viewed line, the shown moment, and the move. */
export interface ConversationNav {
  promptTicks: readonly number[];
  at: number | undefined;
  goto(tick: number): void;
}

export const CHAT_PLACEHOLDER = "AI conversation · coming in 0.1.0";

const role = (m: ChatMessageState): string =>
  m.senderKind === "person" ? "user" : "AI";

function time(ms: number): string {
  return new Date(ms).toISOString().slice(5, 19).replace("T", " ");
}

function message(m: ChatMessageState, nav?: ConversationNav): HTMLElement {
  const row = el("div", "bv-chat-message");
  const head = el("div", "bv-chat-head");
  head.append(
    el(
      "span",
      `bv-chip bv-chip-${m.senderKind === "person" ? "you" : "ai"}`,
      role(m),
    ),
    el("span", "bv-muted", time(m.chatTimeMs)),
  );
  row.append(head, el("div", "bv-chat-text", m.body));
  for (const call of m.toolCalls ?? []) {
    const line = el("div", "bv-chat-call");
    line.append(
      el("span", "bv-chip bv-chip-unknown", call.status.replace("_", " ")),
      el("span", "bv-muted", ` ${call.title}`),
    );
    row.append(line);
  }
  if (nav && m.senderKind === "person") {
    const go = el("button", "bv-link bv-chat-go", "go to this prompt");
    go.type = "button";
    go.addEventListener("click", () => nav.goto(m.addedTick));
    head.append(go);
  }
  return row;
}

/** The conversation as it stood at the shown moment: the messages, or the placeholder. */
export function renderConversation(
  target: HTMLElement,
  chat: readonly ChatMessageState[] | undefined,
  nav?: ConversationNav,
): void {
  target.replaceChildren();
  if (!chat || chat.length === 0) {
    target.append(el("p", "bv-muted bv-chat-placeholder", CHAT_PLACEHOLDER));
    return;
  }
  if (nav) {
    const { prev, next } = neighbours(nav.promptTicks, nav.at);
    const bar = el("div", "bv-chat-steps");
    for (const [label, tick] of [
      ["‹ previous prompt", prev],
      ["next prompt ›", next],
    ] as const) {
      const b = el("button", "bv-link bv-chat-step", label);
      b.type = "button";
      b.disabled = tick === undefined;
      if (tick !== undefined) {
        b.addEventListener("click", () => nav.goto(tick));
      }
      bar.append(b);
    }
    target.append(bar);
  }
  for (const m of chat) {
    target.append(message(m, nav));
  }
}
