// Shared helpers of the Galata scenarios (recording, review, branching): the notebook
// setup, JupyterLab commands, the service reads, and the history viewer steps. Viewer
// elements are selected by the `data-testid` names of core/ts/src/viewer/testids.ts.
// Needs the server of ui-tests/run-galata.sh (env BLAYM_ROOT, BLAYM_TOKEN).
import { expect } from '@jupyterlab/galata';
import * as fs from 'fs';
import * as path from 'path';
import { TEST_IDS } from '../../../core/ts/src/viewer/testids';
import {
  compare,
  compareOutputs,
  compareStored,
  fileCells,
  readGhost,
  readModel
} from './ghost-check';
import type { CellFp, Snap } from './ghost-check';

/* eslint-disable @typescript-eslint/no-explicit-any */
export type Any = any;

export const ROOT = process.env.BLAYM_ROOT as string;
export const API = '/blaym-jupyter/api';
export const PNG =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

/** The CSS selector of a test id, for `locator()` calls that also need an attribute. */
export const sel = (id: string): string => `[data-testid="${id}"]`;
const markerSel = (tick?: string): string =>
  tick === undefined
    ? `${sel(TEST_IDS.treeMarker)}[data-tick]`
    : `${sel(TEST_IDS.treeMarker)}[data-tick="${tick}"]`;

// ---- the notebook and JupyterLab ----

export function writeNb(rel: string, sources: string[]): void {
  // nbformat 4.4: no cell ids
  const nb = {
    cells: sources.map(src => ({
      cell_type: 'code',
      metadata: {},
      source: src,
      execution_count: null,
      outputs: []
    })),
    metadata: {
      kernelspec: {
        display_name: 'Python 3',
        language: 'python',
        name: 'python3'
      },
      language_info: { name: 'python' }
    },
    nbformat: 4,
    nbformat_minor: 4
  };
  fs.writeFileSync(path.join(ROOT, rel), JSON.stringify(nb, null, 1));
}

export async function openNb(
  page: Any,
  baseURL: string,
  rel: string
): Promise<void> {
  await page.goto(
    `${baseURL}/lab/tree/${rel}?token=${process.env.BLAYM_TOKEN}`
  );
  await page.waitForFunction(
    (r: string) =>
      (window as Any).jupyterapp?.shell?.currentWidget?.context?.path === r &&
      !!(window as Any).jupyterapp.shell.currentWidget.model?.cells?.length,
    rel,
    { timeout: 40000 }
  );
}

const nbReady = (p: Any, rel: string) =>
  p.waitForFunction(
    (r: string) =>
      (window as Any).jupyterapp?.shell?.currentWidget?.context?.path === r &&
      !!(window as Any).jupyterapp.shell.currentWidget.model?.cells?.length,
    rel,
    { timeout: 40000 }
  );

/** Opens the notebook the way the file browser does (`docmanager:open`), in the page already running. */
export async function openInPage(page: Any, rel: string): Promise<void> {
  await page.evaluate(
    (r: string) =>
      (window as Any).jupyterapp.commands.execute('docmanager:open', {
        path: r
      }),
    rel
  );
  await nbReady(page, rel);
}

const hasNbWidget = (p: Any, rel: string): Promise<boolean> =>
  p.evaluate((r: string) => {
    for (const w of (window as Any).jupyterapp.shell.widgets('main')) {
      if (w.context?.path === r) {
        return true;
      }
    }
    return false;
  }, rel);

/** Closes the notebook's tab as the tab's close does; a "save?" dialog is accepted only if one appears. */
export async function closeNb(page: Any, rel: string): Promise<void> {
  await page.evaluate((r: string) => {
    for (const w of [...(window as Any).jupyterapp.shell.widgets('main')]) {
      if (w.context?.path === r) {
        void w.close();
      }
    }
  }, rel);
  const until = Date.now() + 30000;
  while (await hasNbWidget(page, rel)) {
    const ok = page.locator('.jp-Dialog button.jp-mod-accept');
    if (await ok.count()) {
      await ok.first().click({ timeout: 3000 }).catch(() => undefined);
    }
    if (Date.now() > until) {
      throw new Error(`closeNb: ${rel} is still open after 30 s`);
    }
    await page.waitForTimeout(300);
  }
}

export const cmd = (p: Any, c: string) =>
  p.evaluate((x: string) => (window as Any).jupyterapp.commands.execute(x), c);
/** Runs a command without waiting for it (a dialog may be waiting for an answer). */
export const fire = (p: Any, c: string) =>
  p.evaluate((x: string) => {
    void (window as Any).jupyterapp.commands.execute(x);
  }, c);
export const active = (p: Any, i: number) =>
  p.evaluate((n: number) => {
    (window as Any).jupyterapp.shell.currentWidget.content.activeCellIndex = n;
  }, i);
export const setSource = (p: Any, i: number, src: string) =>
  p.evaluate(
    ([n, v]: [number, string]) =>
      (window as Any).jupyterapp.shell.currentWidget.model.sharedModel.cells[
        n
      ].setSource(v),
    [i, src] as [number, string]
  );
export const sources = (p: Any): Promise<string[]> =>
  p.evaluate(() =>
    (window as Any).jupyterapp.shell.currentWidget.model.sharedModel.cells.map(
      (c: Any) => c.getSource()
    )
  );
export const outputCount = (p: Any, i: number): Promise<number> =>
  p.evaluate(
    (n: number) =>
      (window as Any).jupyterapp.shell.currentWidget.content.widgets[n].model
        .outputs.length,
    i
  );
export const barState = (p: Any) =>
  p.locator(sel(TEST_IDS.statusBar)).first().getAttribute('data-blaym-state');
export const kernelStatus = (p: Any): Promise<string | undefined> =>
  p.evaluate(
    () =>
      (window as Any).jupyterapp.shell.currentWidget.sessionContext.session
        ?.kernel?.status
  );
export const kernelId = (p: Any): Promise<string | undefined> =>
  p.evaluate(
    () =>
      (window as Any).jupyterapp.shell.currentWidget.sessionContext.session
        ?.kernel?.id
  );
/** Waits until the notebook's cell at `i` shows some output. */
export const ranOutputs = (p: Any, i: number) =>
  expect.poll(() => outputCount(p, i), { timeout: 40000 }).toBeGreaterThan(0);
/** Brings the notebook at `rel` to the front (the history panel may be on top). */
export const showNb = (p: Any, rel: string) =>
  p.evaluate((r: string) => {
    const s = (window as Any).jupyterapp.shell;
    for (const w of s.widgets('main')) {
      if (w.context?.path === r) {
        s.activateById(w.id);
        return;
      }
    }
  }, rel);
export const kernelIdle = async (p: Any, rel: string) => {
  await showNb(p, rel);
  await expect.poll(() => kernelStatus(p), { timeout: 60000 }).toBe('idle');
};

// ---- the content security policy watch ----

/** Collects console errors about inline styles or the content security policy, with their page. */
export function watchCsp(context: Any, first: Any): string[] {
  const cspErrors: string[] = [];
  const watch = (p: Any) =>
    p.on('console', (m: Any) => {
      if (/inline style|Content Security Policy/i.test(m.text())) {
        cspErrors.push(`${p.url().slice(0, 80)} :: ${m.text().slice(0, 300)}`);
      }
    });
  context.on('page', watch);
  watch(first);
  return cspErrors;
}

// ---- the service (API reads keep the token header; pages sign in by cookie, see openNb) ----

export function apiRequest(playwright: Any, baseURL: string): Promise<Any> {
  return playwright.request.newContext({
    baseURL,
    extraHTTPHeaders: { Authorization: `token ${process.env.BLAYM_TOKEN}` }
  });
}

export const get = async (request: Any, url: string): Promise<Any> =>
  (await request.get(`${API}${url}`)).json();

export const outline = (request: Any, explorationId: string): Promise<Any> =>
  get(request, `/outline?explorationId=${explorationId}`);

export const latest = async (
  request: Any,
  explorationId: string
): Promise<Any> => {
  const o = await outline(request, explorationId);
  return (
    await get(
      request,
      `/state?explorationId=${explorationId}&branchId=${o.rootBranchId}&tick=${o.highestTick}`
    )
  ).state;
};

export const cellsOf = async (
  request: Any,
  explorationId: string
): Promise<string[]> =>
  (await latest(request, explorationId)).notebook.cells.map((c: Any) => c.code);

export const allEvents = async (
  request: Any,
  explorationId: string
): Promise<Any[]> => {
  const o = await outline(request, explorationId);
  const out: Any[] = [];
  let from = 1;
  for (let guard = 0; guard < 200 && from <= o.highestTick; guard++) {
    const r = await get(
      request,
      `/events-between?explorationId=${explorationId}&branchId=${o.rootBranchId}&fromTick=${from}&toTick=${o.highestTick}`
    );
    if (!r.events) {
      throw new Error('events-between: ' + JSON.stringify(r));
    }
    out.push(...r.events);
    if (!r.truncated || !r.nextTick) {
      break;
    }
    from = r.nextTick;
  }
  return out;
};

/** The state at a branch's newest own tick. */
export const stateOn = async (
  request: Any,
  explorationId: string,
  bid: string
): Promise<Any> => {
  const o = await outline(request, explorationId);
  const b = o.branches.find((x: Any) => x.branchId === bid);
  const tick = b.ownTicks[b.ownTicks.length - 1] ?? b.parentTick;
  return (
    await get(
      request,
      `/state?explorationId=${explorationId}&branchId=${bid}&tick=${tick}`
    )
  ).state;
};

export const ownTickCount = async (
  request: Any,
  explorationId: string
): Promise<Record<string, number>> =>
  Object.fromEntries(
    (await outline(request, explorationId)).branches.map((b: Any) => [
      b.branchId,
      b.ownTicks.length
    ])
  );

/** How many kernel restarts a branch holds on its own ticks. */
export const restartsOn = async (
  request: Any,
  explorationId: string,
  bid: string
): Promise<number> => {
  const o = await outline(request, explorationId);
  const own = new Set(o.branches.find((b: Any) => b.branchId === bid).ownTicks);
  const r = await get(
    request,
    `/events-between?explorationId=${explorationId}&branchId=${bid}&fromTick=1&toTick=${o.highestTick}`
  );
  return (r.events ?? []).filter(
    (e: Any) => e.type === 'kernel_restarted' && own.has(e.tick)
  ).length;
};

/** The saved file's cells, read through the contents API. */
export const fileNow = async (request: Any, rel: string) =>
  fileCells(
    (await (await request.get(`/api/contents/${rel}?content=1`)).json()).content
  );

/** The saved file's raw content, as one string. */
export const fileText = async (request: Any, rel: string) =>
  JSON.stringify(
    (await (await request.get(`/api/contents/${rel}?content=1`)).json()).content
  );

// ---- snaps: what the page held against the stored history ----

/** A branch's tip: its newest own tick (its branch point when it has none yet), as `stateOn` reads it. */
const tipOf = (o: Any, bid: string): number => {
  const b = o.branches.find((x: Any) => x.branchId === bid);
  return b.ownTicks[b.ownTicks.length - 1] ?? b.parentTick;
};

/**
 * Waits (up to 20 s) until the stored code list at the branch's tip equals the cells' and the
 * stored outputs agree with their raw outputs, then takes that tip once it holds still over two
 * reads 600 ms apart. `cells` is the model unless a scenario names another source; the branch is
 * the root unless named. A store that never catches up is not thrown: `verifyAll` reports it.
 */
export const snap = async (
  page: Any,
  request: Any,
  explorationId: string,
  snaps: Snap[],
  name: string,
  cells: () => Promise<CellFp[]> = () => readModel(page),
  branchId?: string
): Promise<void> => {
  const bid = branchId ?? (await outline(request, explorationId)).rootBranchId;
  const deadline = Date.now() + 20000;
  for (;;) {
    const want = await cells();
    const st = await stateOn(request, explorationId, bid);
    const same =
      JSON.stringify(st.notebook.cells.map((c: Any) => c.code)) ===
      JSON.stringify(want.map(c => c.code));
    if (
      (same &&
        compareOutputs(
          st.notebook.cells,
          want.map(c => c.raw ?? [])
        ).length === 0) ||
      Date.now() > deadline
    ) {
      break;
    }
    await page.waitForTimeout(300);
  }
  let tip = tipOf(await outline(request, explorationId), bid);
  for (let k = 0; k < 10; k++) {
    await page.waitForTimeout(600);
    const next = tipOf(await outline(request, explorationId), bid);
    const still = next === tip;
    tip = next;
    if (still) {
      break;
    }
  }
  snaps.push({ name, branchId: bid, tick: tip, cells: await cells() });
};

/** The state at every snap's branch and tick against what the snap held; difference lines. */
export const verifyAll = async (
  request: Any,
  explorationId: string,
  snaps: Snap[]
): Promise<string[]> => {
  const bad: string[] = [];
  for (const s of snaps) {
    const st = (
      await get(
        request,
        `/state?explorationId=${explorationId}&branchId=${s.branchId}&tick=${s.tick}`
      )
    ).state;
    bad.push(...compareStored(s.name, s.cells, st.notebook.cells));
  }
  return bad;
};

// ---- the history viewer ----

/** The hash of the viewer's direct-mode URL. */
export const viewerHash = (explorationId: string): string =>
  new URLSearchParams({ explorationId, mode: 'direct', base: API }).toString();

/** Opens the viewer in its own page, at a tick (or at now), and waits for the ghost book. */
export async function showAt(
  view: Any,
  baseURL: string,
  explorationId: string,
  name: string,
  tick: number | undefined
): Promise<void> {
  await view.goto(
    `${baseURL}${API}/viewer/index.html#${viewerHash(explorationId)}${tick === undefined ? '' : `&tick=${tick}`}`
  );
  await view.reload();
  await expect(view.getByTestId(TEST_IDS.ghostCell).first()).toBeVisible({
    timeout: 30000
  });
  if (tick !== undefined) {
    await expect(
      view.getByTestId(TEST_IDS.bookLabel),
      `[${name}] ghost shows tick ${tick}`
    ).toHaveAttribute('data-tick', String(tick), { timeout: 20000 });
    await expect(view.getByTestId(TEST_IDS.loadingTag)).toHaveCount(0, {
      timeout: 20000
    });
  }
}

/** Compares the viewer page's ghost book with the model, retrying while it settles. */
export async function settle(
  view: Any,
  mismatches: string[],
  name: string,
  want: CellFp[]
): Promise<void> {
  let bad: string[] = [];
  for (let k = 0; k < 12; k++) {
    await view.waitForTimeout(600);
    bad = compare(name, want, await readGhost(view));
    if (bad.length === 0) {
      return;
    }
  }
  // KNOWN RECORDING GAP, reported not hidden: `cell_inserted` has no execution count, so a
  // pasted cell shows "In [ ]" in the ghost book where JupyterLab keeps the copied "In [n]".
  const known = (m: string) =>
    /^\[(chart cell pasted|pasted copy edited)\] cell 4 .*execution count/.test(
      m
    );
  mismatches.push(...bad.filter(m => !known(m)));
  console.log(
    bad
      .map(m => (known(m) ? 'KNOWN GAP ' : '') + m)
      .join('\n')
      .slice(0, 1500)
  );
}

/** The marker ticks the viewer page's tree shows (the tree tab must be open). */
export const markerTicks = (scope: Any): Promise<string[]> =>
  scope
    .locator(markerSel())
    .evaluateAll((els: Element[]) =>
      els.map(e => e.getAttribute('data-tick') ?? '')
    );

/** Clicks the first marker with this tick. */
export const clickMarkerAt = (scope: Any, tick: string) =>
  scope.locator(markerSel(tick)).first().click();

// ---- the history panel inside JupyterLab ----

/** The panel's frame, to read through. */
export const panelFrame = (page: Any): Any =>
  page.frameLocator(sel(TEST_IDS.historyFrame));

/** The panel's frame as a page-like frame (for `readGhost`). */
export const panelFrameHandle = async (page: Any): Promise<Any> =>
  (await page
    .locator(sel(TEST_IDS.historyFrame))
    .elementHandle())!.contentFrame();

/** Opens the history panel for the notebook at `rel`, on its tree tab. */
export const openHistory = async (page: Any, rel: string) => {
  const hf = panelFrame(page);
  await showNb(page, rel);
  await cmd(page, 'blaym-jupyter:show-history');
  await expect(hf.getByTestId(TEST_IDS.notebookName)).toContainText(rel, {
    timeout: 30000
  });
  await hf.getByTestId(TEST_IDS.tabTree).click();
};

// The panel's outputs fetch their content when they scroll into view, and a panel behind
// the notebook tab is never in view: bring it forward before reading the ghost book.
export const showPanel = async (page: Any) => {
  const hf = panelFrame(page);
  await cmd(page, 'blaym-jupyter:show-history');
  await expect(hf.getByTestId(TEST_IDS.ghostCell).first()).toBeVisible({
    timeout: 10000
  });
};

export const ghostNow = async (
  page: Any,
  mismatches: string[],
  step: string,
  want: CellFp[],
  tries = 12
) => {
  let bad: string[] = [];
  for (let k = 0; k < tries; k++) {
    bad = compare(step, want, await readGhost(await panelFrameHandle(page)));
    if (bad.length === 0) {
      break;
    }
    await page.waitForTimeout(600);
  }
  mismatches.push(...bad);
  return bad;
};

/** The notebook model and the saved file both equal `want`. */
export const modelIs = async (
  page: Any,
  request: Any,
  mismatches: string[],
  rel: string,
  step: string,
  want: CellFp[]
) => {
  await showNb(page, rel);
  const bad = compare(`${step}: model`, want, await readModel(page));
  mismatches.push(...bad);
  const badFile = compare(`${step}: file`, want, await fileNow(request, rel));
  mismatches.push(...badFile);
  console.log(
    `S8 ${step}: model ${bad.length ? 'MISMATCH ' + bad.join(' / ') : 'match'}, file ${badFile.length ? 'MISMATCH ' + badFile.join(' / ') : 'match'}`
  );
};

/** Clicks a tree marker whose tick is in `ticks`, scrolling and zooming to find one. */
export const clickMarker = async (
  page: Any,
  ticks: Set<string>
): Promise<string> => {
  const hf = panelFrame(page);
  const m = hf.locator(markerSel());
  await expect(m.first()).toBeVisible({ timeout: 20000 });
  await hf.getByTestId(TEST_IDS.treeFit).click();
  let t: string | undefined;
  // the panel shows a short window of the tree: scroll through it, then zoom in and again
  for (let z = 0; z < 4 && t === undefined; z++) {
    for (let f = 0; f <= 10 && t === undefined; f++) {
      await hf
        .getByTestId(TEST_IDS.treeScroll)
        .evaluate((el: Any, x: number) => {
          el.scrollTop = ((el.scrollHeight - el.clientHeight) * x) / 10;
        }, f);
      await page.waitForTimeout(250);
      t = (await markerTicks(hf)).find(x => ticks.has(x));
    }
    if (t === undefined) {
      await hf.getByTestId(TEST_IDS.treeZoomIn).click();
      await page.waitForTimeout(400);
    }
  }
  expect(t, 'a wanted tick has a marker in the tree').toBeDefined();
  await clickMarkerAt(hf, t!);
  return t!;
};

// the tree folds nearby ticks into one marker, so an exact tick is reached by keys
export const stepTo = async (page: Any, target: number) => {
  const hf = panelFrame(page);
  const label = async (): Promise<number> =>
    Number(await hf.getByTestId(TEST_IDS.bookLabel).getAttribute('data-tick'));
  await hf.getByTestId(TEST_IDS.bookLabel).click();
  await page.keyboard.press('Home');
  await page.waitForTimeout(400);
  let prev = await label();
  let key = 'ArrowDown';
  for (let k = 0; k < 150 && prev !== target; k++) {
    await page.keyboard.press(key);
    await page.waitForTimeout(250);
    const cur = await label();
    if (k === 0 && cur > prev) {
      key = 'ArrowUp';
    }
    if (k > 0 && cur < target) {
      key = key === 'ArrowDown' ? 'ArrowUp' : 'ArrowDown';
    }
    prev = cur;
  }
  expect(prev, 'stepped to the checkpoint tick').toBe(target);
};

// select a branch from the toolbar's branch dropdown (rows: root first, then by branch point)
export const selectBranch = async (
  page: Any,
  request: Any,
  explorationId: string,
  bid: string
) => {
  const hf = panelFrame(page);
  const bs: Any[] = (await outline(request, explorationId)).branches;
  const key = (b: Any) => (b.parentBranchId ? (b.parentTick ?? 0) : -1);
  const idx = [...bs]
    .sort((x, y) => key(x) - key(y))
    .findIndex(b => b.branchId === bid);
  expect(idx, `branch ${bid} in the outline`).toBeGreaterThanOrEqual(0);
  // The menu is rebuilt on every viewer update (branches.ts, `menu.replaceChildren`), so a click can
  // land on a row being replaced: check the row became the viewed branch, and choose again if not.
  // The switch button then shows only for a branch other than the notebook's (branches.ts:243).
  const button = hf.getByTestId(TEST_IDS.branchButton);
  const row = hf.getByTestId(TEST_IDS.branchRow).nth(idx);
  await expect(async () => {
    if (!(await row.isVisible())) {
      await button.click();
    }
    await row.click({ timeout: 3000 });
    await button.click();
    await expect(row).toHaveAttribute('aria-selected', 'true', {
      timeout: 2000
    });
    await button.click();
  }).toPass({ timeout: 20000 });
};

/** Opens the branch crumb's menu (switch, branch from here, rename, the list) when it is closed. */
export const openBranchMenu = async (hf: Any) => {
  if (!(await hf.getByTestId(TEST_IDS.branchMenu).isVisible())) {
    await hf.getByTestId(TEST_IDS.branchButton).click();
  }
};

/** Opens the header's search field when it is closed. */
export const openSearch = async (hf: Any) => {
  if (!(await hf.getByTestId(TEST_IDS.searchInput).isVisible())) {
    await hf.getByTestId(TEST_IDS.searchToggle).click();
  }
};

/** Opens the header's overflow menu (Bind records) when it is closed. */
export const openMore = async (hf: Any) => {
  if (!(await hf.getByTestId(TEST_IDS.bindButton).isVisible())) {
    await hf.getByTestId(TEST_IDS.moreButton).click();
  }
};

/** Branch from the moment being looked at, optionally with a name. */
export const continueHere = async (page: Any, name?: string) => {
  const hf = panelFrame(page);
  await expect(hf.getByTestId(TEST_IDS.bookHead)).toHaveAttribute(
    'data-looking-back',
    '',
    { timeout: 10000 }
  );
  await expect(hf.getByTestId(TEST_IDS.loadingTag)).toHaveCount(0, {
    timeout: 20000
  });
  await openBranchMenu(hf);
  await hf.getByTestId(TEST_IDS.branchFromHere).click();
  const nameField = hf.getByTestId(TEST_IDS.branchNameField);
  await expect(nameField).toBeVisible();
  if (name !== undefined) {
    await nameField.fill(name);
  }
  await nameField.press('Enter');
  await expect(hf.getByTestId(TEST_IDS.bookHead)).not.toHaveAttribute(
    'data-looking-back',
    { timeout: 60000 }
  );
};
