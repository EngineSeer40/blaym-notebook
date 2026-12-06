import { Widget } from '@lumino/widgets';
import type { AboutLabel } from 'blaym-notebook-core';
import {
  LOGO_OFFSET,
  LOGO_PATHS,
  LOGO_VIEWBOX,
  TEST_IDS
} from 'blaym-notebook-core';
import type { Described } from './status';

const SVG_NS = 'http://www.w3.org/2000/svg';

/** What the buttons of the pill do. */
export interface PillActions {
  toggle(): void;
  history(): void;
  recordHere(): void;
}

/** The short word shown beside the name for the states that are not on or off. */
const SUFFIX: Record<string, string> = {
  'other-tab': 'in another tab',
  'other-recorder': 'in another window',
  collaboration: 'collaboration mode',
  problem: 'problem',
  paused: 'paused'
};

function logo(): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', LOGO_VIEWBOX);
  svg.setAttribute('height', '18');
  svg.setAttribute('width', '8');
  svg.setAttribute('class', 'blaym-logo');
  svg.setAttribute('aria-hidden', 'true');
  const g = document.createElementNS(SVG_NS, 'g');
  g.setAttribute('transform', `translate(${LOGO_OFFSET})`);
  for (const { d, fill } of LOGO_PATHS) {
    const p = document.createElementNS(SVG_NS, 'path');
    p.setAttribute('d', d);
    p.setAttribute('fill', fill);
    g.append(p);
  }
  svg.append(g);
  return svg;
}

function button(cls: string, text?: string): HTMLButtonElement {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = cls;
  if (text) {
    b.textContent = text;
  }
  return b;
}

/**
 * `[logo] Blaym [switch] | History`: the toolbar item (JupyterLab and Notebook 7)
 * toolbar item (Notebook 7). One pill, driven by the same described state.
 */
export class StatusPill extends Widget {
  private readonly toggle = button('blaym-toggle');
  private readonly history = button('blaym-history-button', 'History');
  private readonly here = button('blaym-record-here', 'record here');
  private readonly note = document.createElement('span');
  private readonly about = document.createElement('span');

  constructor(actions: PillActions) {
    super({ node: document.createElement('span') });
    this.addClass('blaym-status');
    this.node.setAttribute('data-testid', TEST_IDS.statusBar);
    this.addClass('blaym-pill');
    const name = document.createElement('span');
    name.className = 'blaym-name';
    name.textContent = 'Blaym';
    this.note.className = 'blaym-note';
    this.about.className = 'blaym-about';
    this.about.hidden = true;
    const knob = document.createElement('span');
    knob.className = 'blaym-knob';
    this.toggle.append(knob);
    this.toggle.setAttribute('role', 'switch');
    this.toggle.setAttribute('data-testid', TEST_IDS.statusToggle);
    this.toggle.addEventListener('click', () => actions.toggle());
    this.history.setAttribute('data-testid', TEST_IDS.historyButton);
    this.history.addEventListener('click', () => actions.history());
    this.here.addEventListener('click', () => actions.recordHere());
    this.node.append(
      logo(),
      name,
      this.note,
      this.about,
      this.toggle,
      this.here,
      this.history
    );
    this.render(undefined, false);
  }

  /** The small version tag after the name (`null` hides it). */
  setAbout(label: AboutLabel | null): void {
    this.about.hidden = label === null;
    this.about.textContent = label?.text ?? '';
    this.about.title = label?.tooltip ?? '';
  }

  /** `hasHistory`: something is recorded, so the History button works. */
  render(d: Described | undefined, hasHistory: boolean): void {
    const key = d?.key ?? 'starting';
    this.node.dataset.blaymState = key;
    this.node.title = d?.tooltip ?? '';
    const on = key === 'recording';
    const settled = key === 'recording' || key === 'off';
    this.toggle.dataset.blaymState = key;
    this.toggle.setAttribute('aria-checked', String(on));
    this.toggle.setAttribute('aria-label', d?.label ?? 'Blaym: starting');
    this.toggle.title = d?.tooltip ?? '';
    this.toggle.disabled = !settled;
    this.toggle.hidden = !!d?.recordHere;
    this.here.hidden = !d?.recordHere;
    this.here.title = d?.tooltip ?? '';
    this.note.textContent = SUFFIX[key] ?? '';
    this.history.disabled = !hasHistory;
    this.history.classList.toggle('blaym-muted', !on);
    this.history.title = hasHistory
      ? 'Blaym: show history'
      : 'No history yet. Switch recording on to start one.';
  }
}
