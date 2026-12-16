/** Small helpers for swapping one output in place of another without a jump. */

const FADE_MS = 150;
const SPINNER_MS = 300;

/**
 * Shows `next` over `olds` inside `stack` (a grid that stacks its children)
 * once `ready` has settled: `next` fades in as `olds` fade out, then `olds` go.
 * `next` must already be in `stack`.
 */
export async function crossfade(
  stack: HTMLElement,
  olds: Element[],
  next: Element,
  ready: Promise<unknown>
): Promise<void> {
  stack.classList.add('bv-xf-stack');
  olds.forEach(o => o.classList.add('bv-xf-old'));
  next.classList.add('bv-xf-new');
  await ready;
  void (next as HTMLElement).offsetWidth;
  next.classList.add('bv-in');
  olds.forEach(o => o.classList.add('bv-xf-gone'));
  await new Promise(done => window.setTimeout(done, FADE_MS));
  olds.forEach(o => o.remove());
  next.classList.remove('bv-xf-new', 'bv-in');
  stack.classList.remove('bv-xf-stack');
}

/** A small spinner in `host`, only if it is still wanted after 300 ms; the returned function stops it. */
export function spinAfter(host: HTMLElement): () => void {
  let spinner: HTMLElement | undefined;
  const timer = window.setTimeout(() => {
    spinner = document.createElement('span');
    spinner.className = 'bv-out-spin';
    spinner.setAttribute('role', 'status');
    spinner.setAttribute('aria-label', 'loading');
    host.append(spinner);
  }, SPINNER_MS);
  return () => {
    window.clearTimeout(timer);
    spinner?.remove();
  };
}
