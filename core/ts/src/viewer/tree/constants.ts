/** Module constants and small helpers of the tree view. */
import type { IFocusItem } from '../focus';
import { iconKey } from './layout';
import type { TreeMarker } from './layout';

/** The icon a marker is drawn with: its key (most notable kind in the item), not its last entry. */
export const markIcon = (key: string) =>
  key === 'branch' ? 'branch_point' : key === 'ai_edit' ? 'edit' : iconKey(key);

/** The zoom the tree opens at, in pixels per position. */
export const START_STEP = 12;
/** The far-jump animation, in milliseconds. */
export const ANIMATE_MS = 250;
/** A far jump is animated only when it is longer than this, in pixels. */
export const FAR = 40;
/** One zoom button press, as a factor. */
export const ZOOM_BUTTON = 1.5;
/** A held arrow steps this many times a second. */
export const KEY_RATE = 30;
/** A held arrow waits this long (milliseconds) before it starts repeating, like OS key repeat. */
export const KEY_REPEAT_DELAY_MS = 400;
export const LEGEND_ICON = 22;
/** A requested step counts as in flight for this long, in milliseconds. */
export const IN_FLIGHT = 600;
/** The window drag speed is measured over, and how long after a crossing the view counts as moving. */
export const DRAG_WINDOW_MS = 300;
export const DRAG_HOLD_MS = 1000;
/** A press that moves further than this is a drag. */
export const DRAG_PX = 4;
export const PAD = 20;
export const LANE_ORIGIN = 26;
export const LANE_GAP = 32;
/** The icon's box; its badge is two thirds of it, about 22 px. */
export const ICON = 33;
export const ROW_ICON = 21;
/** The section drawn beyond the visible part, in pixels. */
export const MARGIN = 240;
/** How near a pointer must be to a badge or a lane, in pixels. */
export const REACH = 12;
export const CHAR_PX = 6.6;
export const EMPTY_WIDTH = 280;

export const itemOf = (m: TreeMarker): IFocusItem => ({
  firstTick: m.firstTick,
  lastTick: m.tick,
  kind: m.entry.kind
});
