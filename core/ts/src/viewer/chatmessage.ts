/**
 * One chat message, drawn the same way in the conversation bar and the Prompts tab's Chat dropdown
 * (look B: a gutter with the role and the time, the text to the right). Long entries fold; a Jupyter AI
 * error reply shows its sentence and a closed fold for the traceback. Every piece of text is set as text:
 * a chat body is never inserted as HTML (the error block is parsed in an inert document and read with
 * `textContent`).
 */
import type { ChatMessageState } from "blaym-notebook-types";
import { el } from "./dom";

/** An entry longer than this many lines starts folded. */
const FOLD_OVER = 8;
/** How many lines a folded entry still shows. */
const FOLD_SHOW = 4;

export interface ChatMessageOptions {
  /** Draws "go to this prompt" on person messages; called with the message's turn id. */
  goto?: (turnId: string) => void;
  /** Messages the user opened (by message id), kept by the caller across redraws. */
  opened: Set<string>;
  /** Marks the message as the current prompt (accent bar). */
  focus?: boolean;
}

export interface ParsedError {
  sentence: string;
  summary: string;
  traceback: string;
}

/**
 * Reads Jupyter AI's error reply: the text, then a `<details>` block with a `<summary>` and a `<pre>`.
 * Returns undefined for any other body. Nothing is inserted into the page.
 */
export function parseError(body: string): ParsedError | undefined {
  const at = body.indexOf("<details");
  if (at < 0) return undefined;
  const doc = new DOMParser().parseFromString(body.slice(at), "text/html");
  const summary = doc.querySelector("details > summary")?.textContent;
  const pre = doc.querySelector("details pre")?.textContent;
  if (summary == null || pre == null) return undefined;
  return { sentence: body.slice(0, at).trim(), summary, traceback: pre };
}

const clock = (ms: number): string => new Date(ms).toISOString().slice(11, 16);

function foldable(
  text: string,
  key: string,
  opts: ChatMessageOptions,
): HTMLElement {
  const box = el("div", "bv-chat-body");
  const lines = text.split("\n");
  if (lines.length <= FOLD_OVER) {
    box.append(el("div", "bv-chat-text", text));
    return box;
  }
  const body = el("div", "bv-chat-text");
  const toggle = el("button", "bv-link bv-chat-fold");
  toggle.type = "button";
  const draw = (): void => {
    const open = opts.opened.has(key);
    body.textContent = open
      ? text
      : `${lines.slice(0, FOLD_SHOW).join("\n")}\n…`;
    toggle.textContent = open
      ? "Show less"
      : `Show ${lines.length - FOLD_SHOW} more lines`;
    toggle.setAttribute("aria-expanded", String(open));
  };
  toggle.addEventListener("click", () => {
    if (opts.opened.has(key)) opts.opened.delete(key);
    else opts.opened.add(key);
    draw();
  });
  draw();
  box.append(body, toggle);
  return box;
}

function errorBlock(
  e: ParsedError,
  key: string,
  opts: ChatMessageOptions,
): HTMLElement {
  const box = el("div");
  if (e.sentence) box.append(el("div", "bv-chat-text", e.sentence));
  const toggle = el("button", "bv-chat-error");
  toggle.type = "button";
  const trace = el("pre", "bv-chat-trace", e.traceback);
  const draw = (): void => {
    const open = opts.opened.has(key);
    toggle.textContent = `${open ? "▾" : "▸"} ${e.summary}`;
    toggle.setAttribute("aria-expanded", String(open));
    trace.hidden = !open;
  };
  toggle.addEventListener("click", () => {
    if (opts.opened.has(key)) opts.opened.delete(key);
    else opts.opened.add(key);
    draw();
  });
  draw();
  box.append(toggle, trace);
  return box;
}

export function chatMessage(
  m: Omit<ChatMessageState, "toolCalls"> &
    Partial<Pick<ChatMessageState, "toolCalls">>,
  opts: ChatMessageOptions,
): HTMLElement {
  const person = m.senderKind === "person";
  const row = el("div", "bv-chat-message");
  row.setAttribute("data-tick", String(m.addedTick));
  if (opts.focus) row.classList.add("bv-chat-focus");
  const gutter = el("div", "bv-chat-gutter");
  gutter.append(
    el(
      "span",
      `bv-chip bv-chip-${person ? "you" : "ai"}`,
      person ? "user" : "AI",
    ),
    el("span", "bv-muted bv-chat-time", clock(m.chatTimeMs)),
  );
  const main = el("div", "bv-chat-main");
  const error = person ? undefined : parseError(m.body);
  main.append(
    error
      ? errorBlock(error, `${m.messageId}:error`, opts)
      : foldable(m.body, m.messageId, opts),
  );
  if (person && opts.goto) {
    const go = el("button", "bv-link bv-chat-go", "go to this prompt");
    go.type = "button";
    const goto = opts.goto;
    go.addEventListener("click", () => goto(m.messageId));
    main.append(go);
  }
  for (const call of m.toolCalls ?? []) {
    const line = el("div", "bv-chat-call");
    line.append(
      el("span", "bv-chip bv-chip-unknown", call.status.replace("_", " ")),
      el("span", "bv-muted", call.title),
    );
    main.append(line);
  }
  row.append(gutter, main);
  return row;
}
