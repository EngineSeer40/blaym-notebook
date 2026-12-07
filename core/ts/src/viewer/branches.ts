/**
 * The branch dropdown in the toolbar: lists every branch, views one (looking),
 * switches the notebook to it, and renames. The viewed branch is the one
 * selection (`session.view().branchId`), shared with the tree. Reads the
 * timelines; changes nothing but through the session and the client.
 */
import type { HistoryOutline } from 'blaym-notebook-types';
import type { Client } from './client';
import type { ContextEntry } from './context';
import type { Session } from './session';
import type { Timelines } from './timelines';
import { formatTime } from './versions';
import { branchLabel } from './tree/layout';
import { TEST_IDS } from './testids';
import { el } from './dom';

export interface BranchRow {
  branchId: string;
  label: string;
  /** "from <parent> at <time>"; absent for the root. */
  from?: string;
  /** The time of the branch's last own entry. */
  latestMs?: number;
  /** True for the branch recording goes to. */
  recording: boolean;
}

/** One row per branch: the root first, then by branch-point tick. */
export function branchRows(
  branches: HistoryOutline['branches'],
  activeBranchId: string,
  ownEntries: (branchId: string) => readonly ContextEntry[]
): BranchRow[] {
  const labelOf = (id: string | null | undefined) => {
    const b = branches.find(x => x.branchId === id);
    return b ? branchLabel(b) : String(id ?? '');
  };
  const timeOf = (tick: number): number | undefined => {
    for (const b of branches) {
      const e = ownEntries(b.branchId).find(x => x.tick === tick);
      if (e) {
        return e.timeMs;
      }
    }
    return undefined;
  };
  const order = (b: HistoryOutline['branches'][number]) =>
    b.parentBranchId ? (b.parentTick ?? 0) : -1;
  return [...branches]
    .sort((a, b) => order(a) - order(b))
    .map(b => {
      const at =
        b.parentTick == null ? undefined : timeOf(b.parentTick as number);
      const own = ownEntries(b.branchId);
      return {
        branchId: b.branchId,
        label: branchLabel(b),
        from: b.parentBranchId
          ? `from ${labelOf(b.parentBranchId)}${at === undefined ? '' : ` at ${formatTime(at)}`}`
          : undefined,
        latestMs: own.length ? own[own.length - 1].timeMs : undefined,
        recording: b.branchId === activeBranchId
      };
    });
}

/** Draws the control into `slot` (the toolbar's branch slot). `open` starts it with the dropdown shown. */
export function createBranchControl(
  slot: HTMLElement,
  session: Session,
  timelines: Timelines,
  client: Pick<Client, 'renameBranch'>,
  explorationId: string,
  open = false
): void {
  const box = el('div', 'bv-branches');
  const button = el('button', 'bv-button bv-branch-button');
  button.type = 'button';
  button.setAttribute('data-testid', TEST_IDS.branchButton);
  button.setAttribute('aria-haspopup', 'listbox');
  const menu = el('div', 'bv-branch-menu');
  menu.setAttribute('role', 'listbox');
  menu.setAttribute('data-testid', TEST_IDS.branchMenu);
  menu.hidden = true;
  const switchBtn = el('button', 'bv-button bv-branch-switch');
  switchBtn.type = 'button';
  switchBtn.setAttribute('data-testid', TEST_IDS.branchSwitch);
  switchBtn.textContent = 'switch to this branch';
  switchBtn.title = "Switch the notebook to this branch's latest state";
  switchBtn.addEventListener('click', () =>
    session.switchTo(session.view().branchId)
  );
  const editBtn = el('button', 'bv-button bv-branch-edit', '✎');
  editBtn.type = 'button';
  editBtn.setAttribute('aria-label', 'rename this branch');
  editBtn.setAttribute('data-testid', TEST_IDS.branchRename);
  editBtn.title = 'Rename this branch';
  // "branch from here": a button that opens an inline name field in its place.
  const fromBtn = el('button', 'bv-button bv-continue', 'branch from here');
  fromBtn.type = 'button';
  fromBtn.setAttribute('data-testid', TEST_IDS.branchFromHere);
  const nameInput = el('input', 'bv-continue-name');
  nameInput.type = 'text';
  nameInput.setAttribute('data-testid', TEST_IDS.branchNameField);
  nameInput.setAttribute('aria-label', 'Branch name');
  box.append(button, editBtn, menu, switchBtn, fromBtn);
  slot.replaceChildren(box);

  /** The plain reason "branch from here" is off right now; undefined when it can go ahead. */
  const fromBlocked = (): string | undefined => {
    const view = session.view();
    if (session.switching()) {
      return 'switching…';
    }
    if (view.shown?.result.status !== 'ok') {
      return 'Loading the notebook…';
    }
    return session.continueBlocked();
  };
  fromBtn.addEventListener('click', () => {
    nameInput.value = session.defaultBranchName();
    fromBtn.replaceWith(nameInput);
    nameInput.focus();
    nameInput.select();
  });
  // Removing the focused field fires blur at once, so closing is guarded against re-entry.
  let closing = false;
  const closeName = () => {
    if (closing) {
      return;
    }
    closing = true;
    if (nameInput.isConnected) {
      nameInput.replaceWith(fromBtn);
    }
    closing = false;
  };
  nameInput.addEventListener('keydown', e => {
    e.stopPropagation();
    if (e.key === 'Enter') {
      e.preventDefault();
      const name = nameInput.value.trim() || session.defaultBranchName();
      closeName();
      session.continueFromHere(name);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      closeName();
    }
  });
  nameInput.addEventListener('blur', closeName);

  let renaming: { branchId: string; problem?: string } | undefined;

  const rows = (): BranchRow[] => {
    return branchRows(timelines.branches(), session.activeBranchId(), id =>
      timelines.own(id)
    );
  };

  const close = () => {
    menu.hidden = true;
    renaming = undefined;
    button.setAttribute('aria-expanded', 'false');
  };

  async function rename(row: BranchRow, name: string): Promise<void> {
    try {
      const answer = await client.renameBranch({
        explorationId,
        branchId: row.branchId,
        name
      });
      if (answer.status === 'ok') {
        await Promise.all([
          session.refreshOutline(),
          timelines.refreshOutline()
        ]);
        renaming = undefined;
      } else {
        renaming = { branchId: row.branchId, problem: answer.detail };
      }
    } catch {
      renaming = {
        branchId: row.branchId,
        problem: 'Blaym could not be reached; nothing was changed'
      };
    }
    draw();
  }

  function renameRow(row: BranchRow): HTMLElement {
    const wrap = el('div', 'bv-branch-row bv-branch-editing');
    const input = el('input', 'bv-branch-input');
    input.value = row.label;
    input.setAttribute('aria-label', 'branch name');
    input.addEventListener('keydown', ev => {
      ev.stopPropagation();
      if (ev.key === 'Enter') {
        ev.preventDefault();
        void rename(row, input.value);
      } else if (ev.key === 'Escape') {
        ev.preventDefault();
        renaming = undefined;
        draw();
      }
    });
    wrap.append(input);
    if (renaming?.problem) {
      const why = el('div', 'bv-muted bv-branch-why', renaming.problem);
      why.setAttribute('role', 'status');
      wrap.append(why);
    }
    queueMicrotask(() => input.focus());
    return wrap;
  }

  function draw(): void {
    const all = rows();
    const viewed = all.find(r => r.branchId === session.view().branchId);
    button.textContent = `${viewed ? viewed.label : 'branch'}${viewed?.recording ? ' ●' : ''} ▾`;
    button.title = viewed?.recording
      ? 'The branch being recorded. Choose another branch'
      : 'Choose a branch to look at';
    // The toolbar section's caption names the viewed branch (the section wraps `slot`).
    const caption = slot
      .closest('.bv-section')
      ?.querySelector('.bv-section-caption');
    if (caption) {
      caption.textContent = viewed
        ? `${viewed.recording ? 'On branch' : 'Previewing branch'}: ${viewed.label}`
        : 'Branch';
    }
    switchBtn.hidden = !viewed || viewed.recording;
    switchBtn.disabled = session.switching();
    editBtn.hidden = !viewed;
    const reason = fromBlocked();
    fromBtn.disabled = reason !== undefined;
    fromBtn.title =
      reason ??
      'Start a new branch from this moment and switch the notebook to it';
    if (reason !== undefined) {
      closeName();
    }
    if (menu.hidden) {
      return;
    }
    // While a name is typed the menu is not rebuilt; a new refusal is written in place.
    const typing = menu.querySelector('.bv-branch-input');
    if (typing && renaming) {
      const wrap = typing.parentElement as HTMLElement;
      let why = wrap.querySelector('.bv-branch-why');
      if (renaming.problem && !why) {
        why = el('div', 'bv-muted bv-branch-why');
        why.setAttribute('role', 'status');
        wrap.append(why);
      }
      if (why) {
        why.textContent = renaming.problem ?? '';
      }
      return;
    }
    menu.replaceChildren(
      ...all.map(r => {
        if (renaming?.branchId === r.branchId) {
          return renameRow(r);
        }
        const row = el('div', 'bv-branch-row');
        row.setAttribute('data-testid', TEST_IDS.branchRow);
        row.setAttribute('role', 'option');
        row.setAttribute(
          'aria-selected',
          String(r.branchId === session.view().branchId)
        );
        const text = el('div', 'bv-branch-text');
        text.append(
          el(
            'div',
            'bv-branch-name',
            `${r.label}${r.recording ? ' ● recording' : ''}`
          ),
          el(
            'div',
            'bv-muted bv-branch-note',
            [
              r.from,
              r.latestMs === undefined
                ? undefined
                : `latest ${formatTime(r.latestMs)}`
            ]
              .filter(Boolean)
              .join(' · ')
          )
        );
        const edit = el('button', 'bv-branch-rename', 'rename');
        edit.type = 'button';
        edit.title = 'Rename this branch';
        edit.addEventListener('click', ev => {
          ev.stopPropagation();
          renaming = { branchId: r.branchId };
          draw();
        });
        row.append(text, edit);
        row.addEventListener('click', () => {
          close();
          session.selectBranch(r.branchId);
        });
        return row;
      })
    );
  }

  editBtn.addEventListener('click', () => {
    menu.hidden = false;
    button.setAttribute('aria-expanded', 'true');
    renaming = { branchId: session.view().branchId };
    draw();
  });
  button.addEventListener('click', () => {
    menu.hidden = !menu.hidden;
    button.setAttribute('aria-expanded', String(!menu.hidden));
    renaming = undefined;
    draw();
  });
  document.addEventListener('pointerdown', ev => {
    if (!menu.hidden && !box.contains(ev.target as Node)) {
      close();
    }
  });
  box.addEventListener('keydown', ev => {
    if (ev.key === 'Escape' && !menu.hidden) {
      close();
      button.focus();
    }
  });
  session.subscribe(draw);
  menu.hidden = !open;
  draw();
  // The outline arrives after the page starts: draw again once the timelines have it.
  void timelines.sync().then(draw);
}
