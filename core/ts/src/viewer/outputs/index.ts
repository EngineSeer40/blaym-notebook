/**
 * Rich output for the ghost book. Text that fits inline shows from `preview` at
 * once. Anything else shows its preview first and, when it scrolls into view,
 * the full content is fetched once (cached by hash for the life of the page)
 * and drawn by type: images from `blob:` URLs (SVG through `<img>`, which runs
 * no script), a sanitised table for HTML, a labelled placeholder for the rest.
 * Recorded code is never run and no history text is `innerHTML`'d.
 */
import type { OutputItem } from "blaym-notebook-types";
import { crossfade, spinAfter } from "../crossfade";
import { renderOutputText } from "../ghost";
import type { OutputRenderer } from "../ghost";
import { renderIcon } from "../icons";
import { placeholderKind } from "../frames";
import type { SizeMemory } from "../frames";
import { outputKind } from "./kind";
import type { Bundle, OutputKind } from "./kind";
import { plotlyDrawer } from "./plotly";

const PLAIN = "text/plain";

/** What a fetched blob holds: the MIME bundle, or null when it could not be read. */
async function load(
  fetchBlob: (hash: string) => Promise<ArrayBuffer>,
  hash: string,
): Promise<Bundle | null> {
  try {
    const json: unknown = JSON.parse(
      new TextDecoder().decode(await fetchBlob(hash)),
    );
    const data =
      json && typeof json === "object"
        ? (json as { data?: unknown }).data
        : undefined;
    return data && typeof data === "object" ? (data as Bundle) : null;
  } catch {
    return null;
  }
}

function div(className: string, text?: string): HTMLDivElement {
  const e = document.createElement("div");
  e.className = className;
  if (text !== undefined) {
    e.textContent = text;
  }
  return e;
}

function placeholder(
  mime: string,
  title: string | undefined,
  kind: string,
  word?: string,
): HTMLElement {
  const box = div("bv-placeholder bv-out-placeholder");
  box.append(renderIcon(kind, null, null, 14));
  const m = document.createElement("span");
  m.className = "bv-out-mime";
  m.textContent = word ?? mime;
  if (word) {
    box.title = mime;
  }
  box.append(m);
  if (title) {
    const t = document.createElement("span");
    t.textContent = title;
    box.append(t);
  }
  return box;
}

export interface OutputRendererOptions {
  fetchBlob(hash: string): Promise<ArrayBuffer>;
  /** Remembers the height each output was drawn at, so a placeholder can keep it. */
  sizes?: SizeMemory;
}

/**
 * The quick frame's output: no fetch, a box with the kind's icon and the
 * `searchText` title (else the MIME type), at the size last drawn for the hash.
 */
export function createQuickOutputRenderer(sizes: SizeMemory): OutputRenderer {
  return (item, mount) => {
    const kind = placeholderKind(item);
    mount.setAttribute("data-output-type", item.outputType);
    const mimes = item.mimeTypes;
    const word =
      kind === "chart"
        ? mimes.some((m) => m.startsWith("image/"))
          ? "Image"
          : "Chart"
        : kind === "table"
          ? "Table"
          : mimes.length > 0 && mimes.every((m) => m.startsWith("text/"))
            ? "Text"
            : "Output";
    const box = placeholder(
      mimes[0] ?? item.outputType,
      item.searchText || undefined,
      kind === "chart" ? "chart" : "other",
      `${word}${item.searchText ? " ·" : ""}`,
    );
    box.classList.add("bv-out-quick");
    box.style.setProperty(
      "min-height",
      `${sizes.heightOf(item.contentHash, kind)}px`,
    );
    mount.append(box);
  };
}

export function createOutputRenderer(
  options: OutputRendererOptions,
): OutputRenderer {
  const cache = new Map<string, Promise<Bundle | null>>();
  // The blob URLs of the images drawn into each mount, revoked on release.
  const urls = new Map<HTMLElement, string[]>();
  const plots = new WeakMap<HTMLElement, HTMLElement>();
  const released = new WeakSet<HTMLElement>();
  // Mounts drawn as still pictures: they neither read nor teach the size memory.
  const stills = new WeakSet<HTMLElement>();
  let viewer: IntersectionObserver | undefined;
  const waiting = new Map<Element, () => void>();

  // Settles when a mount's content has loaded; resolved too when the mount is released.
  const settle = new Map<HTMLElement, () => void>();
  const readiness = new WeakMap<HTMLElement, Promise<void>>();

  function revoke(mount: HTMLElement): void {
    revokeUrls(urls.get(mount));
    urls.delete(mount);
  }

  function purgePlot(mount: HTMLElement): void {
    const plot = plots.get(mount);
    if (plot) {
      plotlyDrawer.release(plot);
      plots.delete(mount);
    }
  }

  function revokeUrls(list: string[] | undefined): void {
    for (const u of list ?? []) {
      URL.revokeObjectURL(u);
    }
  }

  function image(
    blob: Blob,
    label: string,
    mount: HTMLElement,
  ): HTMLImageElement {
    const img = document.createElement("img");
    img.className = "bv-out-img";
    img.alt = label;
    const url = URL.createObjectURL(blob);
    urls.set(mount, [...(urls.get(mount) ?? []), url]);
    img.src = url;
    return img;
  }

  /** The element for a decided kind. */
  function draw(
    kind: OutputKind,
    item: OutputItem,
    mount: HTMLElement,
  ): HTMLElement {
    const title = item.searchText || undefined;
    switch (kind.kind) {
      case "plotly":
        return draw(kind.fallback, item, mount);
      case "image":
        return image(
          new Blob([kind.bytes], { type: kind.mime }),
          title ?? kind.mime,
          mount,
        );
      case "svg":
        return image(
          new Blob([kind.text], { type: "image/svg+xml" }),
          title ?? "chart",
          mount,
        );
      case "table":
        kind.table.className = "bv-out-table";
        return kind.table;
      case "text": {
        const pre = document.createElement("pre");
        pre.className = "bv-out-text";
        pre.textContent = kind.text;
        return pre;
      }
      case "placeholder":
        return placeholder(kind.mime, title, kind.icon, kind.word);
      case "nothing":
        return div("bv-out-nothing");
    }
  }

  async function fill(
    item: OutputItem,
    mount: HTMLElement,
    still: boolean,
  ): Promise<void> {
    let pending = cache.get(item.contentHash);
    if (!pending) {
      pending = load(options.fetchBlob, item.contentHash);
      cache.set(item.contentHash, pending);
    }
    const data = await pending;
    if (data === null) {
      // A cut or missing blob: the preview stays, and the user is told.
      cache.delete(item.contentHash);
      if (released.has(mount)) {
        return;
      }
      if (mount.querySelector(".bv-out-quick")) {
        // A held placeholder gives way to the preview.
        mount.replaceChildren();
        renderOutputText(item, mount);
      }
      if (!item.truncated) {
        mount.append(div("bv-truncated", "full content unavailable"));
      }
      return;
    }
    if (released.has(mount)) {
      return;
    }
    // The old picture keeps its blob URL until the new one has taken its place.
    const kind = outputKind(item, data);
    const label = item.searchText || "Plotly chart";
    let picture: HTMLImageElement | undefined;
    if (kind.kind === "plotly" && still) {
      picture = await plotlyDrawer.still(kind.figure, label);
      if (released.has(mount)) {
        return;
      }
    }
    if (kind.kind === "plotly" && !still) {
      const chart = plotlyDrawer.box(kind.figure, label);
      const olds = Array.from(mount.children);
      mount.append(chart);
      try {
        await plotlyDrawer.live(chart, kind.figure);
      } catch {
        plotlyDrawer.release(chart);
        chart.remove();
        if (released.has(mount)) {
          return;
        }
        mount.replaceChildren(draw(kind.fallback, item, mount));
        return;
      }
      if (released.has(mount)) {
        plotlyDrawer.release(chart);
        chart.remove();
        return;
      }
      purgePlot(mount);
      plots.set(mount, chart);
      await crossfade(mount, olds, chart, Promise.resolve());
      measure(item, mount);
      return;
    }
    const before = urls.get(mount);
    urls.delete(mount);
    const shown = picture ?? draw(kind, item, mount);
    if (shown instanceof HTMLImageElement) {
      // Decoded off screen: the old content stays until the new one can be drawn at once.
      const stopSpin = spinAfter(mount);
      try {
        await shown.decode();
      } catch {
        // A picture that cannot be decoded is shown as the browser draws it.
      }
      stopSpin();
      if (released.has(mount)) {
        revokeUrls(before);
        return;
      }
    }
    const olds = Array.from(mount.children);
    if (olds.length > 0) {
      mount.append(shown);
      await crossfade(mount, olds, shown, Promise.resolve());
    } else {
      mount.replaceChildren(shown);
    }
    revokeUrls(before);
    measure(item, mount);
  }

  function fadeIn(els: Element[]): void {
    els.forEach((e) => e.classList.add("bv-out-fade"));
    window.requestAnimationFrame(() =>
      els.forEach((e) => e.classList.add("bv-in")),
    );
  }

  function measure(item: OutputItem, mount: HTMLElement): void {
    if (stills.has(mount)) {
      // A thumbnail's height says nothing about the full-size picture.
      return;
    }
    options.sizes?.remember(item.contentHash, mount.offsetHeight);
  }

  function whenVisible(mount: HTMLElement, run: () => void): void {
    if (typeof IntersectionObserver === "undefined") {
      run();
      return;
    }
    viewer ??= new IntersectionObserver((entries) => {
      for (const e of entries) {
        const go = e.isIntersecting ? waiting.get(e.target) : undefined;
        if (go) {
          waiting.delete(e.target);
          viewer?.unobserve(e.target);
          go();
        }
      }
    });
    waiting.set(mount, run);
    viewer.observe(mount);
  }

  const render: OutputRenderer = (item, mount, mode) => {
    const still = mode?.still === true;
    // A mount that holds a quick placeholder keeps its size until the content is in.
    const held = mount.querySelector(".bv-out-quick") !== null;
    const inline =
      item.outputType === "stream" ||
      item.outputType === "error" ||
      (item.preview !== "" && item.mimeTypes.every((m) => m === PLAIN));
    released.delete(mount);
    if (still) {
      stills.add(mount);
      mount.style.removeProperty("min-height");
    } else {
      stills.delete(mount);
    }
    purgePlot(mount);
    readiness.set(
      mount,
      inline
        ? Promise.resolve()
        : new Promise<void>((done) => settle.set(mount, done)),
    );
    if (!held || inline) {
      mount.replaceChildren();
      renderOutputText(item, mount);
      if (held) {
        fadeIn(Array.from(mount.children));
      }
    }
    if (inline) {
      window.requestAnimationFrame(() => measure(item, mount));
    } else {
      // Until the content has loaded the box keeps the height last drawn for it.
      const known = still ? undefined : options.sizes?.known(item.contentHash);
      if (known && !held) {
        mount.style.setProperty("min-height", `${known}px`);
      }
      whenVisible(mount, () => {
        void fill(item, mount, still).finally(() => settle.get(mount)?.());
      });
    }
  };
  render.release = (mount) => {
    released.add(mount);
    waiting.delete(mount);
    viewer?.unobserve(mount);
    settle.get(mount)?.();
    settle.delete(mount);
    purgePlot(mount);
    revoke(mount);
  };
  render.ready = (mount) => readiness.get(mount) ?? Promise.resolve();
  return render;
}
