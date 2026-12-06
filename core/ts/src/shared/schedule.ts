/** Timers the recorder and the viewer share; the editor's adapter supplies the real ones. */
export type Cancel = () => void;

export interface Scheduler {
  setTimeout(fn: () => void, ms: number): Cancel;
}
