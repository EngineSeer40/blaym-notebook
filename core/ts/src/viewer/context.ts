/** The timeline index entry the history views share, its kind labels and the chip. */
import type {
  AuthorConfidence,
  AuthorHint,
  TimelineIndexResponse
} from 'blaym-notebook-types';

/** One row of the timeline index. `kind` is a string: it may be one this viewer does not know. */
export interface ContextEntry {
  tick: number;
  timeMs: number;
  kind: string;
  author: AuthorHint;
  confidence: AuthorConfidence | null;
  cellId: string | null;
  runId: string | null;
  /** The cell's place in the notebook's cell order and the cell count, when the answer has them. */
  cellIndex?: number | null;
  cellCount?: number;
}

export function entryAt(index: TimelineIndexResponse, i: number): ContextEntry {
  return {
    tick: index.ticks[i],
    timeMs: index.timesMs[i],
    kind: index.kinds[i],
    author: index.authors[i],
    confidence: index.confidences[i],
    cellId: index.cellIds[i],
    runId: index.runIds[i],
    ...(index.cellIndexes && index.cellCounts
      ? {
          cellIndex: index.cellIndexes[i],
          cellCount: index.cellCounts[i]
        }
      : {})
  };
}

export const LABELS: Record<string, string> = {
  edit: 'Code edit',
  insert: 'Cell added',
  delete: 'Cell deleted',
  move: 'Cell moved',
  type: 'Cell type changed',
  run_started: 'Run started',
  run_ok: 'Run finished',
  run_error: 'Run failed',
  run_interrupted: 'Run interrupted',
  chart: 'Chart',
  table: 'Table',
  text_output: 'Text output',
  chat_prompt: 'Chat prompt',
  chat_reply: 'Chat reply',
  kernel_start: 'Kernel started',
  kernel_restart: 'Kernel restarted',
  outside: 'Changed outside Jupyter',
  gap: 'Recording gap',
  branch_point: 'Branch point',
  snapshot: 'Snapshot',
  other: 'Other change'
};

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string
): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (className) {
    e.className = className;
  }
  if (text !== undefined) {
    e.textContent = text;
  }
  return e;
}

export function chip(text: string, tone: string): HTMLElement {
  return el('span', `bv-chip bv-chip-${tone}`, text);
}
