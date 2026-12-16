/**
 * Chat turns as steps to move between: pure, from the timeline index. A turn is
 * its prompt and what follows up to the next prompt; the prompt's entry carries
 * its own turn id (the prompt's message id), so the turn's moment is that entry.
 */
import type { ChatMessageState } from "blaym-notebook-types";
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

/** A pause this long between the last message and a prompt starts a new Prompt > Code event. */
export const EVENT_PAUSE_MS = 3 * 60 * 1000;

const CODE_KINDS = new Set(["edit", "insert", "delete", "move", "type", "outside"]);
const RUN_KINDS = new Set(["run_ok", "run_error", "run_interrupted"]);

/** One Prompt > Code event: the chat up to the code, then the code that followed. */
export interface PromptEvent {
  /** The turn ids (prompt message ids) it holds, in order. */
  turnIds: string[];
  /** Its first prompt's moment. */
  firstTick: number;
  /** The event's last entry (before a pause in the code, or the next prompt). */
  lastTick: number;
  /** Prompts and replies in order, without tool calls. */
  chat: Omit<ChatMessageState, "toolCalls">[];
  /** The code changes and finished runs in the range, each entry with its author. */
  code: ContextEntry[];
  counts: { messages: number; cellsChanged: number; runs: number; failedRuns: number };
}

/**
 * The Prompt > Code events of a line, from its timeline entries (in tick order) and
 * the chat as it stood at the line's last moment. A prompt starts a new event when code
 * was changed or run since the current event's first prompt, or when `EVENT_PAUSE_MS` or
 * more passed since the last message. An event's code ends at a pause: a change or run
 * `EVENT_PAUSE_MS` or more after the event's previous entry, and everything after it up
 * to the next prompt, is in no event (it stays in Changes). Display grouping only.
 */
export function promptEvents(
  entries: readonly ContextEntry[],
  chat: readonly ChatMessageState[],
): PromptEvent[] {
  const groups: ContextEntry[][] = [];
  let lastMessageMs = 0;
  let codeSeen = false;
  let closed = false; // a pause in the code ended the current event
  let prevMs = 0;
  const startMs = new Map<string, number>(); // run id -> its run_started time
  // A code entry stored before the prompt it carries the turn of (the chat file was read
  // after the edit landed) belongs to that prompt's event, and nowhere else.
  const promptTick = new Map<string, number>();
  for (const e of entries) {
    if (e.kind === "chat_prompt" && e.chatTurnId) promptTick.set(e.chatTurnId, e.tick);
  }
  const early = new Map<string, ContextEntry[]>(); // turn id -> its early code entries
  for (const e of entries) {
    if (e.kind === "chat_prompt") {
      continue;
    }
    if (!(CODE_KINDS.has(e.kind) || RUN_KINDS.has(e.kind)) || !e.chatTurnId) continue;
    if ((promptTick.get(e.chatTurnId) ?? -Infinity) > e.tick) {
      early.set(e.chatTurnId, [...(early.get(e.chatTurnId) ?? []), e]);
    }
  }
  const earlySet = new Set<ContextEntry>();
  early.forEach((list) => list.forEach((e) => earlySet.add(e)));
  for (const e of entries) {
    if (earlySet.has(e)) continue;
    if (e.kind === "chat_prompt") {
      if (
        groups.length === 0 ||
        codeSeen ||
        e.timeMs - lastMessageMs >= EVENT_PAUSE_MS
      ) {
        groups.push([]);
        codeSeen = false;
        closed = false;
      }
    }
    if (groups.length === 0) continue;
    if (e.runId && e.kind === "run_started") startMs.set(e.runId, e.timeMs);
    // Only activity moves the clocks or joins an event: Blaym's own entries (kernel start,
    // snapshot, gap, branch point, outputs) and a reply of a turn this event does not hold
    // (chat re-read after a gap) never do.
    const isCode = CODE_KINDS.has(e.kind) || RUN_KINDS.has(e.kind) || e.kind === "run_started";
    if (e.kind === "chat_reply") {
      const turns = groups[groups.length - 1].map((g) => g.chatTurnId);
      if (e.chatTurnId && !turns.includes(e.chatTurnId)) continue;
    } else if (e.kind !== "chat_prompt" && !isCode) continue;
    if (closed && e.kind !== "chat_prompt") continue;
    if (e.kind !== "chat_prompt" && isCode) {
      // A run's start is timed like a change; its end from its start, so a long run stays in.
      const from = (RUN_KINDS.has(e.kind) && e.runId && startMs.get(e.runId)) || prevMs;
      if (e.timeMs - from >= EVENT_PAUSE_MS) {
        closed = true;
        continue;
      }
    }
    prevMs = e.timeMs;
    groups[groups.length - 1].push(e);
    if (e.kind === "chat_prompt" || e.kind === "chat_reply") lastMessageMs = e.timeMs;
    else if (CODE_KINDS.has(e.kind) || RUN_KINDS.has(e.kind)) codeSeen = true;
  }
  return groups.map((g) => {
    const firstTick = g[0].tick;
    const lastTick = g[g.length - 1].tick;
    const ownTurns = g.filter((e) => e.kind === "chat_prompt" && e.chatTurnId);
    const earlyCode: ContextEntry[] = [];
    for (const p of ownTurns) earlyCode.push(...(early.get(p.chatTurnId as string) ?? []));
    // Only what the prompt led to: a run whose output did not change is not shown (the
    // Changes rule; unknown passes). Grouping above still saw every entry.
    const code = [
      ...earlyCode,
      ...g.filter((e) => CODE_KINDS.has(e.kind) || RUN_KINDS.has(e.kind)),
    ].filter((e) => !(RUN_KINDS.has(e.kind) && e.outputsChanged === false));
    const messages = chat
      .filter((m) => m.addedTick >= firstTick && m.addedTick <= lastTick)
      .filter((m) => m.body.trim() !== "") // tool-call-only messages are noise
      .sort((a, b) => a.addedTick - b.addedTick)
      .map(({ toolCalls: _calls, ...m }) => m);
    const changes = code.filter((e) => CODE_KINDS.has(e.kind));
    const runs = code.filter((e) => RUN_KINDS.has(e.kind));
    return {
      turnIds: g
        .filter((e) => e.kind === "chat_prompt" && e.chatTurnId)
        .map((e) => e.chatTurnId as string),
      firstTick,
      lastTick,
      chat: messages,
      code,
      counts: {
        messages: messages.length,
        cellsChanged: new Set(changes.map((e) => e.cellId ?? `t${e.tick}`)).size,
        runs: runs.length,
        failedRuns: runs.filter((e) => e.kind === "run_error").length,
      },
    };
  });
}

/**
 * The Prompt > Code event a selection stands for, so every tab shows the nearest thing to
 * the one selection. `exact` when the selection is in the event (between its first and last
 * moment, or one of its code entries, which may be stored before its prompt); otherwise the
 * last event that began before it, `exact: false`. Undefined before the first event.
 * `events` are in tick order, as `promptEvents` gives them.
 */
export function nearestEvent(
  events: readonly PromptEvent[],
  at: { firstTick: number },
): { event: PromptEvent; exact: boolean } | undefined {
  const t = at.firstTick;
  const inside = events.find(
    (ev) =>
      (t >= ev.firstTick && t <= ev.lastTick) || ev.code.some((c) => c.tick === t),
  );
  if (inside) return { event: inside, exact: true };
  const before = events.filter((ev) => ev.firstTick < t).pop();
  return before ? { event: before, exact: false } : undefined;
}
