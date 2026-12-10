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
  /** The moment of a selected event's first prompt: that message is marked and scrolled into view. */
  focusTick?: number;
}

export const CHAT_PLACEHOLDER = "AI conversation · coming in 0.1.0";

const role = (m: ChatMessageState): string =>
  m.senderKind === "person" ? "user" : "AI";

function time(ms: number): string {
  return new Date(ms).toISOString().slice(5, 19).replace("T", " ");
}

function message(m: ChatMessageState, nav?: ConversationNav): HTMLElement {
  const row = el("div", "bv-chat-message");
  row.setAttribute("data-tick", String(m.addedTick));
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
        b.addEventListener("click", () => nav.goto(tick));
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
    const row = message(m, nav);
    if (
      nav?.focusTick !== undefined &&
      m.senderKind === "person" &&
      m.addedTick === nav.focusTick
    ) {
      row.classList.add("bv-chat-focus");
      focused = row;
    }
    target.append(row);
  }
  focused?.scrollIntoView?.({ block: "nearest" });
}
