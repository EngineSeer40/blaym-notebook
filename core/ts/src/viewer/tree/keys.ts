/** Keys, anywhere on the page but in a text field. */
import type { Session } from '../session';
import { KEY_RATE, KEY_REPEAT_DELAY_MS } from './constants';

export interface KeyHost {
  session: Pick<Session, 'view' | 'backToNow'> & {
    focus: Pick<Session['focus'], 'goto'>;
  };
  root: HTMLElement;
  /** Whether the tree has anything to show. */
  hasLayout(): boolean;
  stepTick(dir: 1 | -1): boolean;
  lineTicks(): number[];
  now(): number;
  /** Asks the view to scroll to the playhead. */
  reveal(): void;
  setRequested(r: { tick: number; at: number }): void;
}

/** Wires the keys; returns `stopKey`, which ends a held key. */
export function bindKeys({
  session,
  root,
  hasLayout,
  stepTick,
  lineTicks,
  now,
  reveal,
  setRequested
}: KeyHost): () => void {
  // Keys, anywhere on the page but in a text field: Up and Down one point on the viewed line (a held key repeats on the tree's own timer), Home and End its ends, Escape back to now.
  let keyDir: 1 | -1 | 0 = 0;
  let keyTimer = 0;
  let keyDelay = 0;
  const stopKey = () => {
    keyDir = 0;
    window.clearTimeout(keyDelay);
    window.clearInterval(keyTimer);
  };
  const inField = (t: EventTarget | null) =>
    t instanceof HTMLElement &&
    (/^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName) || t.isContentEditable);
  document.addEventListener('keydown', ev => {
    if (
      !hasLayout() ||
      !root.isConnected ||
      root.offsetParent === null ||
      ev.defaultPrevented ||
      ev.ctrlKey ||
      ev.metaKey ||
      ev.altKey ||
      inField(ev.target)
    ) {
      return;
    }
    const view = session.view();
    const ticks = lineTicks();
    if (ev.key === 'ArrowUp' || ev.key === 'ArrowDown') {
      ev.preventDefault();
      const dir = ev.key === 'ArrowUp' ? 1 : -1;
      if (ev.repeat || keyDir === dir) {
        return;
      }
      stopKey();
      keyDir = dir;
      stepTick(dir);
      keyDelay = window.setTimeout(() => {
        keyTimer = window.setInterval(() => stepTick(dir), 1000 / KEY_RATE);
      }, KEY_REPEAT_DELAY_MS);
    } else if (ev.key === 'Home' || ev.key === 'End') {
      ev.preventDefault();
      const tick = ev.key === 'Home' ? ticks[ticks.length - 1] : ticks[0];
      reveal();
      if (tick !== undefined) {
        setRequested({ tick, at: now() });
        session.focus.goto(view.branchId, tick);
      }
    } else if (ev.key === 'Escape') {
      ev.preventDefault();
      reveal();
      session.backToNow();
    }
  });
  document.addEventListener('keyup', stopKey);
  window.addEventListener('blur', stopKey);
  return stopKey;
}
