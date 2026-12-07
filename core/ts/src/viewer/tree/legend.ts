/** The Legend of the tree: one checkbox per drawn kind and the author key. */
import { SHOW_AUTHORS } from '../authors';
import { LABELS } from '../context';
import { renderIcon } from '../icons';
import { LEGEND_ICON } from './constants';
import { DRAWN_KINDS } from './layout';

/** Builds the Legend into `legend`; `hidden` is the set of switched-off kinds, changed in place. `onChange` runs after each change. */
export function buildLegend(
  legend: HTMLElement,
  legendBtn: HTMLElement,
  hidden: Set<string>,
  onHiddenChange: ((hidden: string[]) => void) | undefined,
  onChange: () => void
): void {
  // The Legend: one checkbox per drawn kind and the author key.
  const kindIcon = (kind: string, ai = false, guess = false) =>
    renderIcon(
      kind === 'ai_edit' ? 'edit' : kind === 'branch' ? 'branch_point' : kind,
      ai || kind === 'ai_edit' ? 'ai' : null,
      guess ? 'guess' : ai || kind === 'ai_edit' ? 'known' : null,
      LEGEND_ICON
    );
  const heading = (text: string) => {
    const h = document.createElement('h4');
    h.textContent = text;
    return h;
  };
  const boxes = new Map<string, HTMLInputElement>();
  const changed = () => {
    onHiddenChange?.([...hidden]);
    onChange();
  };
  const setAll = (show: boolean) => {
    for (const [kind, box] of boxes) {
      box.checked = show;
      if (show) {
        hidden.delete(kind);
      } else {
        hidden.add(kind);
      }
    }
    changed();
  };
  const kindsHead = document.createElement('div');
  kindsHead.className = 'bv-tree-legend-head';
  const kindsTitle = heading('Marker kinds');
  kindsHead.append(kindsTitle);
  for (const [text, show] of [
    ['Show all', true],
    ['Hide all', false]
  ] as const) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.textContent = text;
    btn.title = show
      ? 'Show every kind of marker in the tree'
      : 'Hide every kind of marker in the tree';
    btn.addEventListener('click', () => setAll(show));
    kindsHead.append(btn);
  }
  legend.append(kindsHead);
  for (const kind of DRAWN_KINDS) {
    const label = document.createElement('label');
    const box = document.createElement('input');
    box.type = 'checkbox';
    box.checked = !hidden.has(kind);
    box.addEventListener('change', () => {
      if (box.checked) {
        hidden.delete(kind);
      } else {
        hidden.add(kind);
      }
      changed();
    });
    boxes.set(kind, box);
    const text = document.createElement('span');
    text.textContent =
      kind === 'ai_edit'
        ? 'AI code change'
        : kind === 'branch'
          ? 'Branch'
          : (LABELS[kind] ?? kind);
    label.append(box, kindIcon(kind), text);
    legend.append(label);
  }
  if (SHOW_AUTHORS) {
    legend.append(heading('Author'));
    for (const [text, icon] of [
      ['User or unknown: nothing added', kindIcon('insert')],
      ['AI, known: sparkle corner', kindIcon('run_error', true)],
      ['AI, guess: sparkle and dashed ring', kindIcon('run_error', true, true)]
    ] as const) {
      const row = document.createElement('div');
      const span = document.createElement('span');
      span.textContent = text;
      row.append(icon, span);
      legend.append(row);
    }
  }
  legendBtn.addEventListener('click', () => {
    legend.hidden = !legend.hidden;
    legendBtn.setAttribute('aria-pressed', String(!legend.hidden));
  });
}
