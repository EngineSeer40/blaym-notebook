/**
 * Chat turns as steps to move between: pure, from the timeline index. A turn is
 * its prompt and what follows up to the next prompt; the prompt's entry carries
 * its own turn id (the prompt's message id), so the turn's moment is that entry.
 */
import type { ContextEntry } from "./context";
import { el } from "./dom";

/** The ticks of the chat prompts, in order. */
export function promptTicks(entries: readonly ContextEntry[]): number[] {
  return entries.filter((e) => e.kind === "chat_prompt").map((e) => e.tick);
}

/** The moment of the prompt that starts `turnId`, or undefined when it is not on this line. */
export function promptTick(
  entries: readonly ContextEntry[],
  turnId: string,
): number | undefined {
  return entries.find(
    (e) => e.kind === "chat_prompt" && e.chatTurnId === turnId,
  )?.tick;
}

/** The prompt moments just before and just after `at`, for the previous and next turn buttons. */
export function neighbours(
  ticks: readonly number[],
  at: number | undefined,
): { prev?: number; next?: number } {
  const here = at ?? Infinity;
  const prev = ticks.filter((t) => t < here).pop();
  const next = ticks.find((t) => t > here);
  return { prev, next };
}

/** The "prompt ↗" button on an AI-made cell: moves to the turn's prompt. */
export function promptLink(
  turnId: string,
  onPrompt: (turnId: string) => void,
): HTMLButtonElement {
  const b = el("button", "bv-link bv-prompt-link", "prompt ↗");
  b.type = "button";
  b.title = "The prompt that made this change";
  b.addEventListener("click", (ev) => {
    ev.stopPropagation();
    onPrompt(turnId);
  });
  return b;
}
