/**
 * What a loaded output is, decided in one place. `outputKind` tries a plain
 * ordered list of recognisers, first answer wins; the order is the policy
 * (drawable data first, then images, tables, text, a placeholder). A new
 * format is one function in the list. Nothing here draws or runs recorded
 * code; only the table recogniser touches the DOM, through `sanitizeTable`.
 */
import type { OutputItem } from "blaym-notebook-types";
import type { Data, Layout } from "plotly.js-dist-min";
import { sanitizeTable } from "../sanitize";

export type Bundle = Record<string, unknown>;

export interface PlotlyFigure {
  data: Data[];
  layout: Partial<Layout>;
}

export type OutputKind =
  /** A Plotly figure; `fallback` is what to show when drawing it fails. */
  | { kind: "plotly"; figure: PlotlyFigure; fallback: OutputKind }
  | { kind: "image"; mime: string; bytes: Uint8Array }
  | { kind: "svg"; text: string }
  /** The sanitised table. */
  | { kind: "table"; table: HTMLTableElement }
  | { kind: "text"; text: string }
  /** `word` replaces the MIME as the label (the MIME is then the tooltip). */
  | {
      kind: "placeholder";
      mime: string;
      icon: "chart" | "other";
      word?: string;
    }
  /** Scripted HTML with nothing to see (Plotly's library loader): draws nothing. */
  | { kind: "nothing" };

type Recogniser = (item: OutputItem, bundle: Bundle) => OutputKind | undefined;

const IMAGES = ["image/png", "image/jpeg", "image/gif"];
const SVG = "image/svg+xml";
const PLAIN = "text/plain";
const HTML = "text/html";
export const PLOTLY = "application/vnd.plotly.v1+json";

export function plotlyFigure(value: unknown): PlotlyFigure | undefined {
  if (!value || typeof value !== "object") {
    return undefined;
  }
  const figure = value as { data?: unknown; layout?: unknown };
  if (!Array.isArray(figure.data)) {
    return undefined;
  }
  return {
    data: figure.data as Data[],
    layout:
      figure.layout && typeof figure.layout === "object"
        ? (figure.layout as Partial<Layout>)
        : {},
  };
}

/** A text value: a string, or nbformat's list of lines. */
export function textOf(v: unknown): string | undefined {
  if (typeof v === "string") {
    return v;
  }
  return Array.isArray(v) && v.every((x) => typeof x === "string")
    ? v.join("")
    : undefined;
}

export function bytesOf(base64: string): Uint8Array {
  const bin = atob(base64.replace(/\s/g, ""));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}

const image: Recogniser = (_item, bundle) => {
  for (const mime of IMAGES) {
    const v = textOf(bundle[mime]);
    if (v !== undefined) {
      try {
        return { kind: "image", mime, bytes: bytesOf(v) };
      } catch {
        return { kind: "placeholder", mime, icon: "chart" };
      }
    }
  }
  return undefined;
};

const svg: Recogniser = (_item, bundle) => {
  const text = textOf(bundle[SVG]);
  return text !== undefined ? { kind: "svg", text } : undefined;
};

const table: Recogniser = (_item, bundle) => {
  const html = textOf(bundle[HTML]);
  const made = html !== undefined ? sanitizeTable(html) : null;
  return made ? { kind: "table", table: made } : undefined;
};

/** The first MIME that is neither plain text nor HTML, unless HTML and plain text both stand. */
const otherMime: Recogniser = (_item, bundle) => {
  const other = Object.keys(bundle).find((k) => k !== PLAIN && k !== HTML);
  const both =
    textOf(bundle[HTML]) !== undefined && textOf(bundle[PLAIN]) !== undefined;
  return other !== undefined && !both
    ? {
        kind: "placeholder",
        mime: other,
        icon: /plotly|chart/.test(other) ? "chart" : "other",
      }
    : undefined;
};

const text: Recogniser = (_item, bundle) => {
  const plain = textOf(bundle[PLAIN]);
  return plain !== undefined ? { kind: "text", text: plain } : undefined;
};

/** The last word: always answers. */
const anything: Recogniser = (item, bundle) => {
  const other = Object.keys(bundle).find((k) => k !== PLAIN && k !== HTML);
  const mime =
    other ??
    (textOf(bundle[HTML]) !== undefined
      ? HTML
      : (item.mimeTypes[0] ?? "unknown"));
  return { kind: "placeholder", mime, icon: "other" };
};

const SCRIPTED_WORD = "interactive output · not shown in history";
const NEW_PLOT = "Plotly.newPlot(";

/** The end of the JSON-like value starting at `from` (after blanks), respecting strings and escapes; -1 if none. */
function valueEnd(s: string, from: number): number {
  let i = from;
  while (i < s.length && /\s/.test(s[i])) {
    i++;
  }
  let depth = 0;
  let quoted = false;
  for (; i < s.length; i++) {
    const c = s[i];
    if (quoted) {
      if (c === "\\") {
        i++;
      } else if (c === '"') {
        quoted = false;
        if (depth === 0) {
          return i + 1;
        }
      }
    } else if (c === '"') {
      quoted = true;
    } else if (c === "[" || c === "{") {
      depth++;
    } else if (c === "]" || c === "}") {
      depth--;
      if (depth === 0) {
        return i + 1;
      }
      if (depth < 0) {
        return -1;
      }
    } else if (depth === 0 && (c === "," || c === ")")) {
      return i;
    }
  }
  return -1;
}

/** The figure in the first `Plotly.newPlot(id, data, layout, …)` call of `html`, read as data and never run. */
export function plotlyFigureInHtml(html: string): PlotlyFigure | undefined {
  const at = html.indexOf(NEW_PLOT);
  if (at < 0) {
    return undefined;
  }
  try {
    const args: string[] = [];
    let i = at + NEW_PLOT.length;
    for (let n = 0; n < 3; n++) {
      const end = valueEnd(html, i);
      if (end < 0) {
        return undefined;
      }
      args.push(html.slice(i, end));
      i = end;
      while (i < html.length && /\s/.test(html[i])) {
        i++;
      }
      if (n < 2) {
        if (html[i] !== ",") {
          return undefined;
        }
        i++;
      }
    }
    // args[0] is the element id; the config is not used.
    const data = JSON.parse(args[1]);
    const layout = JSON.parse(args[2]);
    return Array.isArray(data) && layout && typeof layout === "object"
      ? plotlyFigure({ data, layout })
      : undefined;
  } catch {
    return undefined;
  }
}

/** Whether `html` shows any text once scripts and styles are left out. */
function hasVisibleText(html: string): boolean {
  const doc = new DOMParser().parseFromString(html, "text/html");
  doc
    .querySelectorAll("script, style, template, noscript")
    .forEach((e) => e.remove());
  return (doc.body?.textContent ?? "").trim() !== "";
}

const plotlyHtml: Recogniser = (item, bundle) => {
  const html = textOf(bundle[HTML]);
  const figure = html !== undefined ? plotlyFigureInHtml(html) : undefined;
  return figure
    ? {
        kind: "plotly",
        figure,
        fallback: firstAnswer(
          DRAWINGS.filter((r) => r !== plotlyHtml),
          item,
          bundle,
        ) as OutputKind,
      }
    : undefined;
};

/** HTML left over with no plain text beside it: nothing to see, or scripted and not drawable. */
const scriptedHtml: Recogniser = (_item, bundle) => {
  const html = textOf(bundle[HTML]);
  if (html === undefined) {
    return undefined;
  }
  return hasVisibleText(html)
    ? { kind: "placeholder", mime: HTML, icon: "other", word: SCRIPTED_WORD }
    : { kind: "nothing" };
};

/** How a bundle is drawn once charts from MIME data are ruled out. */
const DRAWINGS: Recogniser[] = [
  image,
  svg,
  table,
  plotlyHtml,
  otherMime,
  text,
  scriptedHtml,
  anything,
];

const plotlyMime: Recogniser = (item, bundle) => {
  const figure = plotlyFigure(bundle[PLOTLY]);
  return figure
    ? {
        kind: "plotly",
        figure,
        fallback: firstAnswer(DRAWINGS, item, bundle) as OutputKind,
      }
    : undefined;
};

/** In order: first answer wins. */
const RECOGNISERS: Recogniser[] = [plotlyMime, ...DRAWINGS];

function firstAnswer(
  list: Recogniser[],
  item: OutputItem,
  bundle: Bundle,
): OutputKind | undefined {
  for (const recognise of list) {
    const answer = recognise(item, bundle);
    if (answer) {
      return answer;
    }
  }
  return undefined;
}

export function outputKind(item: OutputItem, bundle: Bundle): OutputKind {
  // `anything` always answers, so the list always does.
  return firstAnswer(RECOGNISERS, item, bundle) as OutputKind;
}
