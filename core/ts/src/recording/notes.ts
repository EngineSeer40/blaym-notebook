import type { AuthorAction, EventDraft } from './types';

/** The `author_noted` draft for something the person or the AI did, stamped with when the signal was seen. */
export function authorNote(
  action: AuthorAction,
  cellId: string | undefined,
  atMs: number
): EventDraft {
  return {
    type: 'author_noted',
    payload: {
      action: action.kind,
      ...(cellId === undefined ? {} : { cellId }),
      ...(action.code === undefined ? {} : { code: action.code })
    },
    ...(cellId === undefined ? {} : { cellId }),
    atMs
  };
}
