import type { RebuiltState } from 'blaym-notebook-types';
import { formatTime } from '../versions';
import type { EdgeNote } from './types';

const GAP_REASONS: Record<string, string> = {
  no_client: 'no editor was open',
  kernel_restart: 'the kernel restarted',
  server_unavailable: 'the server was not available',
  source_closed: 'the source was closed',
  switched_off: 'recording was switched off',
  unknown: 'reason not known'
};

/**
 * The edge notes for `state`. `range` is the shown version item (or the tick
 * alone); `latestChangeTick` is the tick of the latest change to the notebook,
 * and `timeAt` finds the time of a tick.
 */
export function edgeNotes(
  state: RebuiltState,
  range: { firstTick: number; lastTick: number },
  latestChangeTick: number | undefined,
  timeAt: (tick: number) => number | undefined
): EdgeNote[] {
  const notes: EdgeNote[] = [];
  const restart = state.kernel.lastRestart;
  if (restart && state.runs.some(r => r.startedTick < restart.tick)) {
    const what = restart.reason === 'crash' ? 'crashed' : 'restarted';
    notes.push({
      kind: 'kernel_restart',
      text: `kernel ${what} · outputs above are from before the ${restart.reason === 'crash' ? 'crash' : 'restart'}`
    });
  }
  for (const g of state.gaps) {
    // Blaym's own restart, or a closed gap with no change from outside after it: nothing was lost, so no note.
    const quiet =
      g.reason === 'kernel_restart' ||
      (g.endedTick !== undefined &&
        !(
          state.lastOutsideChange &&
          state.lastOutsideChange.tick >= g.startedTick
        ));
    if (
      !quiet &&
      g.startedTick <= range.lastTick &&
      (g.endedTick === undefined || g.endedTick >= range.firstTick)
    ) {
      notes.push({
        kind: 'gap',
        text: `recording gap · ${GAP_REASONS[g.reason] ?? 'reason not known'}`
      });
    }
  }
  const outside = state.lastOutsideChange;
  if (
    outside &&
    (outside.tick === latestChangeTick ||
      (outside.tick >= range.firstTick && outside.tick <= range.lastTick))
  ) {
    const ms = timeAt(outside.tick);
    notes.push({
      kind: 'outside',
      text: `changed outside the editor${ms === undefined ? '' : ` · ${formatTime(ms)}`}`
    });
  }
  return notes;
}
