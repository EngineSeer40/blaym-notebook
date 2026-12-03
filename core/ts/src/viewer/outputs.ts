/**
 * Rich output for the ghost book. Text that fits inline shows from `preview` at
 * once. Anything else shows its preview first and, when it scrolls into view,
 * the full content is fetched once (cached by hash for the life of the page)
 * and drawn by type: images from `blob:` URLs (SVG through `<img>`, which runs
 * no script), a sanitised table for HTML, a labelled placeholder for the rest.
 * Recorded code is never run and no history text is `innerHTML`'d.
 */
import type { OutputItem } from 'blaym-notebook-types';
import Plotly from 'plotly.js-dist-min';
import { crossfade, spinAfter } from './crossfade';
import { renderOutputText } from './ghost';
import type { OutputRenderer } from './ghost';
import { renderIcon } from './icons';
import { sanitizeTable } from './sanitize';
import { placeholderKind } from './frames';
import type { SizeMemory } from './frames';

const IMAGES = ['image/png', 'image/jpeg', 'image/gif'];
const SVG = 'image/svg+xml';
const PLAIN = 'text/plain';
const HTML = 'text/html';
const PLOTLY = 'application/vnd.plotly.v1+json';

type Bundle = Record<string, unknown>;

interface PlotlyFigure {
  data: Plotly.Data[];
  layout: Partial<Plotly.Layout>;
}

function plotlyFigure(value: unknown): PlotlyFigure | undefined {
  if (!value || typeof value !== 'object') {
    return undefined;
  }
  const figure = value as { data?: unknown; layout?: unknown };
  if (!Array.isArray(figure.data)) {
    return undefined;
  }
  return {
    data: figure.data as Plotly.Data[],
    layout:
      figure.layout && typeof figure.layout === 'object'
        ? (figure.layout as Partial<Plotly.Layout>)
        : {}
  };
}

/** What a fetched blob holds: the MIME bundle, or null when it could not be read. */
async function load(
  fetchBlob: (hash: string) => Promise<ArrayBuffer>,
  hash: string
): Promise<Bundle | null> {
  try {
    const json: unknown = JSON.parse(
      new TextDecoder().decode(await fetchBlob(hash))
    );
    const data =
      json && typeof json === 'object'
        ? (json as { data?: unknown }).data
        : undefined;
    return data && typeof data === 'object' ? (data as Bundle) : null;
  } catch {
    return null;
  }
}

/** A text value: a string, or nbformat's list of lines. */
function textOf(v: unknown): string | undefined {
  if (typeof v === 'string') {
    return v;
  }
  return Array.isArray(v) && v.every(x => typeof x === 'string')
    ? v.join('')
    : undefined;
}

function bytesOf(base64: string): Uint8Array {
  const bin = atob(base64.replace(/\s/g, ''));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}

function div(className: string, text?: string): HTMLDivElement {
  const e = document.createElement('div');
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
  word?: string
): HTMLElement {
  const box = div('bv-placeholder bv-out-placeholder');
  box.append(renderIcon(kind, null, null, 14));
  const m = document.createElement('span');
  m.className = 'bv-out-mime';
  m.textContent = word ?? mime;
  if (word) {
    box.title = mime;
  }
  box.append(m);
  if (title) {
    const t = document.createElement('span');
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
    mount.setAttribute('data-output-type', item.outputType);
    const mimes = item.mimeTypes;
    const word =
      kind === 'chart'
        ? mimes.some(m => m.startsWith('image/'))
          ? 'Image'
          : 'Chart'
        : kind === 'table'
          ? 'Table'
          : mimes.length > 0 && mimes.every(m => m.startsWith('text/'))
            ? 'Text'
            : 'Output';
    const box = placeholder(
      mimes[0] ?? item.outputType,
      item.searchText || undefined,
      kind === 'chart' ? 'chart' : 'other',
      `${word}${item.searchText ? ' ·' : ''}`
    );
    box.classList.add('bv-out-quick');
    box.style.setProperty(
      'min-height',
      `${sizes.heightOf(item.contentHash, kind)}px`
    );
    mount.append(box);
  };
}

export function createOutputRenderer(
  options: OutputRendererOptions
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
      Plotly.purge(plot);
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
    mount: HTMLElement
  ): HTMLImageElement {
    const img = document.createElement('img');
    img.className = 'bv-out-img';
    img.alt = label;
    const url = URL.createObjectURL(blob);
    urls.set(mount, [...(urls.get(mount) ?? []), url]);
    img.src = url;
    return img;
  }

  /** The element for a loaded bundle, or null to keep the preview. */
  function draw(
    item: OutputItem,
    data: Bundle,
    mount: HTMLElement
  ): HTMLElement | null {
    const title = item.searchText || undefined;
    for (const mime of IMAGES) {
      const v = textOf(data[mime]);
      if (v !== undefined) {
        try {
          return image(
            new Blob([bytesOf(v)], { type: mime }),
            title ?? mime,
            mount
          );
        } catch {
          return placeholder(mime, title, 'chart');
        }
      }
    }
    const svg = textOf(data[SVG]);
    if (svg !== undefined) {
      return image(new Blob([svg], { type: SVG }), title ?? 'chart', mount);
    }
    const plain = textOf(data[PLAIN]);
    const html = textOf(data[HTML]);
    if (html !== undefined) {
      const table = sanitizeTable(html);
      if (table) {
        table.className = 'bv-out-table';
        return table;
      }
    }
    const other = Object.keys(data).find(k => k !== PLAIN && k !== HTML);
    if (other !== undefined && !(html !== undefined && plain !== undefined)) {
      return placeholder(
        other,
        title,
        /plotly|chart/.test(other) ? 'chart' : 'other'
      );
    }
    if (plain !== undefined) {
      const pre = document.createElement('pre');
      pre.className = 'bv-out-text';
      pre.textContent = plain;
      return pre;
    }
    const mime =
      other ?? (html !== undefined ? HTML : (item.mimeTypes[0] ?? 'unknown'));
    return placeholder(mime, title, 'other');
  }

  async function fill(
    item: OutputItem,
    mount: HTMLElement,
    still: boolean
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
      if (mount.querySelector('.bv-out-quick')) {
        // A held placeholder gives way to the preview.
        mount.replaceChildren();
        renderOutputText(item, mount);
      }
      if (!item.truncated) {
        mount.append(div('bv-truncated', 'full content unavailable'));
      }
      return;
    }
    if (released.has(mount)) {
      return;
    }
    // The old picture keeps its blob URL until the new one has taken its place.
    const figure = plotlyFigure(data[PLOTLY]);
    let picture: HTMLImageElement | undefined;
    if (figure && still) {
      // A still picture of the whole figure at its own size; the box scales it down.
      try {
        const { width, height } = figure.layout;
        const src = await Plotly.toImage(
          { data: figure.data, layout: figure.layout },
          {
            format: 'svg',
            width: typeof width === 'number' ? width : 700,
            height: typeof height === 'number' ? height : 450
          }
        );
        picture = document.createElement('img');
        picture.className = 'bv-out-img bv-out-plotly-still';
        picture.alt = item.searchText || 'Plotly chart';
        picture.setAttribute('role', 'img');
        picture.setAttribute('aria-label', item.searchText || 'Plotly chart');
        picture.src = src;
      } catch {
        picture = undefined;
      }
      if (released.has(mount)) {
        return;
      }
    }
    if (figure && !still) {
      const chart = div('bv-out-plotly');
      // A fixed box: the width follows the panel, the height is the figure's own.
      const height =
        typeof figure.layout.height === 'number' ? figure.layout.height : 450;
      chart.style.height = `${height}px`;
      chart.setAttribute('role', 'img');
      chart.setAttribute('aria-label', item.searchText || 'Plotly chart');
      const olds = Array.from(mount.children);
      mount.append(chart);
      try {
        await Plotly.newPlot(
          chart,
          figure.data,
          { ...figure.layout, height },
          {
            responsive: true,
            displayModeBar: false
          }
        );
      } catch {
        Plotly.purge(chart);
        chart.remove();
        if (released.has(mount)) {
          return;
        }
        const fallback = draw(item, data, mount);
        if (fallback) {
          mount.replaceChildren(fallback);
        }
        return;
      }
      if (released.has(mount)) {
        Plotly.purge(chart);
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
    const shown = picture ?? draw(item, data, mount);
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
    if (shown) {
      const olds = Array.from(mount.children);
      if (olds.length > 0) {
        mount.append(shown);
        await crossfade(mount, olds, shown, Promise.resolve());
      } else {
        mount.replaceChildren(shown);
      }
      revokeUrls(before);
      measure(item, mount);
    } else {
      revokeUrls(before);
    }
  }

  function fadeIn(els: Element[]): void {
    els.forEach(e => e.classList.add('bv-out-fade'));
    window.requestAnimationFrame(() =>
      els.forEach(e => e.classList.add('bv-in'))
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
    if (typeof IntersectionObserver === 'undefined') {
      run();
      return;
    }
    viewer ??= new IntersectionObserver(entries => {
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
    const held = mount.querySelector('.bv-out-quick') !== null;
    const inline =
      item.outputType === 'stream' ||
      item.outputType === 'error' ||
      (item.preview !== '' && item.mimeTypes.every(m => m === PLAIN));
    released.delete(mount);
    if (still) {
      stills.add(mount);
      mount.style.removeProperty('min-height');
    } else {
      stills.delete(mount);
    }
    purgePlot(mount);
    readiness.set(
      mount,
      inline
        ? Promise.resolve()
        : new Promise<void>(done => settle.set(mount, done))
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
        mount.style.setProperty('min-height', `${known}px`);
      }
      whenVisible(mount, () => {
        void fill(item, mount, still).finally(() => settle.get(mount)?.());
      });
    }
  };
  render.release = mount => {
    released.add(mount);
    waiting.delete(mount);
    viewer?.unobserve(mount);
    settle.get(mount)?.();
    settle.delete(mount);
    purgePlot(mount);
    revoke(mount);
  };
  render.ready = mount => readiness.get(mount) ?? Promise.resolve();
  return render;
}
