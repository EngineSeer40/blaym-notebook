/**
 * "Bind records": a popup that lists the histories that could be this
 * notebook's and lets the user bind to one or start fresh, each choice
 * confirmed. Shown by the "Bind records" button in the toolbar's History
 * section, only while other histories share this notebook's cells. Reads
 * through the client; the page reloads on success.
 */
import type { HistoryCandidate } from 'blaym-notebook-types';
import type { Client } from './client';
import { el } from './dom';
import { TEST_IDS } from './testids';

export type BindAction = 'bind' | 'duplicate' | 'fresh';

export interface ChooserRow {
  notebookId: string;
  label: string;
  date: string;
  eventCount: number;
  action: 'bind' | 'duplicate';
}

/** One row per history, in the server's order. */
export function chooserRows(candidates: HistoryCandidate[]): ChooserRow[] {
  return candidates.map(c => ({
    notebookId: c.notebookId,
    label: c.lastPath
      ? (c.lastPath.split('/').pop() ?? c.lastPath)
      : c.notebookId.slice(0, 8),
    date:
      c.lastActiveMs === null
        ? 'unknown'
        : new Date(c.lastActiveMs).toLocaleString(),
    eventCount: c.eventCount,
    action: c.held ? 'duplicate' : 'bind'
  }));
}

export function confirmText(action: BindAction, label: string): string {
  if (action === 'bind') {
    return `Bind this notebook to the history of ${label}? The history continues from this file as it is now. The history this notebook had until now is kept, but no longer linked to it.`;
  }
  if (action === 'duplicate') {
    return `${label} still uses this history. Make a copy of it for this notebook? From here on, the two histories continue separately.`;
  }
  return 'Start a new, empty history for this notebook? Its current history is kept, but no longer linked to it. Recording stays off until you switch it on.';
}

const REFUSED: Record<string, string> = {
  not_active_recorder:
    'Only the tab that records this notebook can change its history.',
  busy: 'A run is still going. Try again when it finishes.',
  held: 'The list changed. Open it again.',
  unknown_history: 'The list changed. Open it again.'
};

/** Opens the popup in `slot` for the notebook `explorationId`, held by the recorder `instanceId`. */
export function openBind(
  slot: HTMLElement,
  client: Pick<Client, 'candidates' | 'bindHistory' | 'startFresh'>,
  explorationId: string,
  instanceId: string
): void {
  const box = el('div', 'bv-bind-box');
  const popup = el('div', 'bv-bind-popup');
  popup.append(box);
  slot.replaceChildren(popup);
  const close = () => slot.replaceChildren();
  const problem = el('div', 'bv-bind-problem');
  const button = (
    text: string,
    testId: string,
    on: () => void,
    title: string
  ) => {
    const b = el('button', 'bv-button', text);
    b.type = 'button';
    b.title = title;
    b.setAttribute('data-testid', testId);
    b.addEventListener('click', on);
    return b;
  };

  const reload = (notebookId: string) => {
    const fragment = new URLSearchParams(
      window.location.hash.replace(/^#/, '')
    );
    fragment.set('explorationId', notebookId);
    window.location.hash = fragment.toString();
    window.location.reload();
  };

  const confirm = (action: BindAction, label: string, row?: ChooserRow) => {
    const no = button(
      'No',
      TEST_IDS.bindNo,
      () => void list(),
      'Go back to the list'
    );
    const yes = button('Yes', TEST_IDS.bindYes, () => {
      void (async () => {
        try {
          const answer =
            action === 'fresh'
              ? await client.startFresh({
                  notebookId: explorationId,
                  instanceId
                })
              : await client.bindHistory({
                  notebookId: explorationId,
                  instanceId,
                  historyId: row?.notebookId ?? '',
                  mode: action
                });
          if (answer.status === 'refused') {
            problem.textContent = REFUSED[answer.reason] ?? 'Refused.';
            return;
          }
          reload(answer.notebookId);
        } catch {
          problem.textContent = 'Blaym could not reach the service. Try again.';
        }
      })();
    }, 'Confirm and continue');
    box.replaceChildren(
      el('div', 'bv-bind-title', 'Bind records'),
      el('div', undefined, confirmText(action, label)),
      problem,
      el('div', 'bv-bind-buttons')
    );
    box.lastElementChild?.append(no, yes);
  };

  const list = async () => {
    problem.textContent = '';
    box.replaceChildren(el('div', 'bv-bind-title', 'Bind records'), problem);
    let rows: ChooserRow[] = [];
    try {
      rows = chooserRows(
        (await client.candidates({ notebookId: explorationId })).candidates
      );
    } catch {
      problem.textContent = 'Blaym could not reach the service. Try again.';
    }
    const listEl = el('div', 'bv-bind-list');
    listEl.setAttribute('role', 'listbox');
    listEl.setAttribute('data-testid', TEST_IDS.bindList);
    let selected: ChooserRow | undefined;
    const bind = button(
      'Bind',
      TEST_IDS.bindBind,
      () =>
        selected
          ? confirm(selected.action, selected.label, selected)
          : undefined,
      'Use the chosen history for this notebook'
    );
    bind.disabled = true;
    for (const row of rows) {
      const r = el('div', 'bv-bind-row');
      r.setAttribute('role', 'option');
      r.setAttribute('aria-selected', 'false');
      r.setAttribute('data-testid', TEST_IDS.bindRow);
      r.append(
        el('span', undefined, row.label),
        el('span', 'bv-bind-detail', `${row.date} · ${row.eventCount} events`)
      );
      r.addEventListener('click', () => {
        selected = row;
        listEl
          .querySelectorAll('[role=option]')
          .forEach(o => o.setAttribute('aria-selected', String(o === r)));
        bind.textContent = row.action === 'duplicate' ? 'Duplicate' : 'Bind';
        bind.disabled = false;
      });
      listEl.append(r);
    }
    const cancelBtn = el('button', 'bv-button', 'Cancel');
    cancelBtn.type = 'button';
    cancelBtn.title = 'Close without changing anything';
    cancelBtn.addEventListener('click', close);
    const buttons = el('div', 'bv-bind-buttons');
    buttons.append(
      cancelBtn,
      button(
        'Start fresh',
        TEST_IDS.bindStartFresh,
        () => confirm('fresh', ''),
        'Start a new, empty history for this notebook'
      )
    );
    if (rows.length > 0) {
      buttons.append(bind);
    }
    box.append(
      rows.length > 0
        ? listEl
        : el(
            'div',
            'bv-bind-detail',
            'No other history shares cells with this notebook'
          ),
      buttons
    );
  };
  void list();
}
