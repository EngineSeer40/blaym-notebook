import type { OutputItem, RebuiltState } from 'blaym-notebook-types';
import type { CellAuthor } from '../authors';
import type { CellNamer } from '../cellname';
import type { DiffResult } from '../diff';

/** Draws one output item into `mount`. The default shows the preview as text. */
export type OutputRenderer = ((
  item: OutputItem,
  mount: HTMLElement,
  /** `still` asks for a picture instead of an interactive chart (the changes row). */
  mode?: { still?: boolean }
) => void) & {
  /** Frees what the renderer holds for a mount that is dropped (fetches, blob URLs). */
  release?(mount: HTMLElement): void;
  /** Settles when the mount's content has loaded and decoded (or at once when there is nothing to wait for). */
  ready?(mount: HTMLElement): Promise<void>;
};

export interface GhostInput {
  /** The state to show; undefined shows a calm "loading" or "nothing to show" line. */
  state?: RebuiltState;
  /** Why there is no state, when there is none. */
  unavailable?: string;
  /** One line over the cells, for example "notebook at 11-12 14:03:20". */
  header: string;
  /** The tick shown, kept on the header label as `data-tick` (not displayed). */
  tick?: number;
  /** A newer state is on its way; the cells shown are the previous ones. */
  loading: boolean;
  focusedCell: string | null;
  onFocus(cellId: string): void;
  /** Absent when the host cannot scroll its notebook (the direct page). */
  onShow?: (cellId: string) => void;
  renderOutput?: OutputRenderer;
  /** The diff against a base state, drawn over the cells. Absent: no marks. */
  diff?: GhostDiff;
  /** Who made each cell's latest change; a cell not in it is unknown. */
  authors?: ReadonlyMap<string, CellAuthor>;
  /** Present while looking back: the header's "back to now" button calls it. */
  onBackToNow?: () => void;
  /** Where the "back to now" button goes (the shell's tab row); absent: the book's head. */
  nowSlot?: HTMLElement;
  /** Calm notes over the cells: a restart, a gap, a change from outside. */
  banners?: readonly EdgeNote[];
  /** "prompt ↗": move to the prompt of the turn that made a cell's change. */
  onPrompt?: (turnId: string) => void;
  /** The same cell names the Changes rows use, shown small beside `In [n]`. */
  cellName?: CellNamer;
  /** A quick frame: the code to show per cell (typing in), and no author chips. */
  quick?: { code: ReadonlyMap<string, string> };
}

export interface EdgeNote {
  /** The icon kind (see `icons.ts`). */
  kind: string;
  text: string;
}

/** The marks over the shown cells: the shown notebook is the newer one, the base the state just before the change. */
export interface GhostDiff {
  result: DiffResult;
}
