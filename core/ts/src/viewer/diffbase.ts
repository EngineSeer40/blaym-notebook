/**
 * What the diff compares against: which tick the base is, and the base state
 * read for display. The read goes through `client.state` and is cached by
 * `(branch, tick)`; it is not a navigator position, so it never moves the view.
 */
import type { RebuiltState } from 'blaym-notebook-types';
import type { Client } from './client';
import type { ContextEntry } from './context';

/**
 * The tick of the entry just before `firstTick` in the viewed branch's entries:
 * a change is compared with the state just before it. Undefined for the first
 * entry (the base is then an empty notebook).
 */
export function baseTick(
  entries: readonly ContextEntry[],
  firstTick: number
): number | undefined {
  let before: number | undefined;
  for (const e of entries) {
    if (e.tick >= firstTick) {
      break;
    }
    before = e.tick;
  }
  return before;
}

export interface BaseCache {
  /** The cached state, if read already. */
  peek(branchId: string, tick: number): RebuiltState | undefined;
  /** Reads it (once) and resolves to it; undefined when it could not be built. */
  load(branchId: string, tick: number): Promise<RebuiltState | undefined>;
}

const MAX_CACHED = 8;

export function createBaseCache(
  client: Pick<Client, 'state'>,
  explorationId: string
): BaseCache {
  const states = new Map<string, RebuiltState>();
  const loading = new Map<string, Promise<RebuiltState | undefined>>();
  const key = (b: string, t: number) => `${b}:${t}`;
  return {
    peek: (b, t) => states.get(key(b, t)),
    load(branchId, tick) {
      const k = key(branchId, tick);
      const have = states.get(k);
      if (have) {
        return Promise.resolve(have);
      }
      let p = loading.get(k);
      if (!p) {
        p = client
          .state({ explorationId, branchId, tick })
          .then(result => {
            if (result.status !== 'ok') {
              return undefined;
            }
            states.set(k, result.state);
            if (states.size > MAX_CACHED) {
              states.delete(states.keys().next().value as string);
            }
            return result.state;
          })
          .catch(() => undefined)
          .finally(() => loading.delete(k));
        loading.set(k, p);
      }
      return p;
    }
  };
}
