// The owner's bind flow end to end with a real kernel: A recorded, a copy opened and recorded, a
// never-recorded notebook with the same cells, History offers A and never the 0-event notebook,
// Bind (Duplicate, A open), Yes; the copy keeps recording and a new edit reaches the store.
// Freeze guard: after every click the page answers within 5 s, every API request within 2 s.
import { expect, test } from '@jupyterlab/galata';
import * as fs from 'fs';
import * as path from 'path';
import { TEST_IDS } from '../../../core/ts/src/viewer/testids';
import type { Snap } from './ghost-check';
import {
  active,
  API,
  openBranchMenu,
  apiRequest,
  barState,
  closeNb,
  cmd,
  continueHere,
  latest,
  openHistory,
  openInPage,
  openNb,
  outline,
  panelFrame,
  ranOutputs,
  sel,
  selectBranch,
  setSource,
  showNb,
  showPanel,
  snap,
  stepTo,
  verifyAll,
  ROOT
} from './helpers';
import type { Any } from './helpers';

test.use({
  kernels: null,
  sessions: null,
  autoGoto: false,
  waitForApplication: async ({}, use) => {
    await use(async () => undefined);
  }
});

const CELLS = ['print("one")', 'x = 1', 'y = 2'];
const A = 'orig.ipynb';
const ZERO = 'zero.ipynb';
const COPY = 'dum/orig.ipynb';

// nbformat 4.5 with cell ids: a copy then shares its cells with the original by id, edited or not
const writeNb45 = (rel: string): void =>
  fs.writeFileSync(
    path.join(ROOT, rel),
    JSON.stringify(
      {
        cells: CELLS.map((src, i) => ({
          id: `cell-id-000${i}`,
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
        nbformat_minor: 5
      },
      null,
      1
    )
  );

test('binding session', async ({ page: galata, baseURL, playwright }) => {
  test.setTimeout(300000);
  const request = await apiRequest(playwright, baseURL!);
  const page: Any = (galata as Any).page;
  const problems: string[] = [];
  let step = 'start';
  const starts = new Map<Any, number>();
  const watch = (p: Any, tag: string) => {
    p.on('dialog', (d: Any) => void d.accept());
    p.on('request', (r: Any) => {
      if (r.url().includes(API)) starts.set(r, Date.now());
    });
    p.on('response', (r: Any) => {
      const u = r.url();
      const t0 = starts.get(r.request());
      if (
        !u.includes(API) ||
        u.includes('/viewer/') ||
        u.includes('/stream') ||
        t0 === undefined
      )
        return;
      const ms = Date.now() - t0;
      if (ms > 2000)
        problems.push(
          `[${step}] ${tag} ${r.request().method()} ${u.split(API)[1].slice(0, 60)} took ${ms} ms`
        );
    });
  };
  const alive = async (p: Any) => {
    const ok = await Promise.race([
      p.evaluate(() => 1).then(() => true),
      new Promise(r => setTimeout(() => r(false), 5000))
    ]);
    if (!ok)
      throw new Error(
        `[${step}] page frozen: no answer within 5 s after the click`
      );
  };
  const click = async (p: Any, loc: Any, name: string) => {
    step = name;
    await loc.click();
    await alive(p);
  };
  watch(page, 'T1');

  // A: recorded, one edit, one run
  writeNb45(A);
  writeNb45(ZERO);
  await openNb(page, baseURL!, A);
  await expect.poll(() => barState(page), { timeout: 20000 }).toBe('off');
  await click(
    page,
    page.locator(sel(TEST_IDS.statusToggle)).first(),
    'A: switch on'
  );
  await expect.poll(() => barState(page), { timeout: 20000 }).toBe('recording');
  await setSource(page, 1, 'x = 11');
  await active(page, 0);
  await cmd(page, 'notebook:run-cell');
  await ranOutputs(page, 0);
  await cmd(page, 'docmanager:save');

  // the never-recorded notebook: opened once so a record exists with 0 events
  step = 'zero: open';
  const pz: Any = await page.context().newPage();
  await openNb(pz, baseURL!, ZERO);
  await expect.poll(() => barState(pz), { timeout: 20000 }).toBe('off');
  await pz.waitForTimeout(1500);
  await pz.close();

  // the copy through the contents API
  step = 'copy';
  expect(
    (
      await request.put('/api/contents/dum', { data: { type: 'directory' } })
    ).status()
  ).toBeLessThan(300);
  const cp = await request.post('/api/contents/dum', {
    data: { copy_from: A }
  });
  const made = (await cp.json()).path as string;
  if (made !== COPY) {
    await request.patch(`/api/contents/${made}`, { data: { path: COPY } });
  }

  // the copy in a second tab: switch on, edit, run
  const p2: Any = await page.context().newPage();
  watch(p2, 'T2');
  const registers: Any[] = [];
  p2.on('response', async (r: Any) => {
    if (r.url().includes(`${API}/notebooks/register`) && r.ok()) {
      registers.push(await r.json().catch(() => undefined));
    }
  });
  const bar2 = async () => {
    const l = p2.locator(sel(TEST_IDS.statusBar) + ':visible').first();
    return (await l.count()) ? l.getAttribute('data-blaym-state') : 'hidden';
  };
  step = 'copy: open';
  await openNb(p2, baseURL!, COPY);
  await showNb(p2, COPY);
  await click(
    p2,
    p2.locator(sel(TEST_IDS.statusToggle) + ':visible').first(),
    'copy: switch on'
  );
  await expect.poll(() => bar2(), { timeout: 20000 }).toBe('recording');
  await setSource(p2, 1, 'x = 22');
  await active(p2, 0);
  await cmd(p2, 'notebook:run-cell');
  await ranOutputs(p2, 0);
  await p2.waitForTimeout(2000);

  // History: the Bind list offers A, never the 0-event notebook
  step = 'history: open';
  await cmd(p2, 'blaym-jupyter:show-history');
  const hf = panelFrame(p2);
  step = 'bind: button shown';
  await expect(hf.getByTestId(TEST_IDS.bindButton))
    .toBeVisible({ timeout: 20000 })
    .catch(async (e: Any) => {
      const all = await (
        await request.get(
          `${API}/notebooks/${registers[registers.length - 1].explorationId}/candidates?includeAll=1`
        )
      ).text();
      throw new Error(
        `Bind button never shown although A has events; candidates?includeAll=1: ${all}\n${String(e).slice(0, 120)}`
      );
    });
  await click(p2, hf.getByTestId(TEST_IDS.bindButton), 'bind: open list');
  const rows = hf.getByTestId(TEST_IDS.bindRow);
  await expect(rows.first()).toBeVisible({ timeout: 30000 });
  const texts: string[] = [];
  for (let i = 0; i < (await rows.count()); i++)
    texts.push((await rows.nth(i).innerText()).replace(/\n/g, ' | '));
  expect(
    texts.filter(t => t.includes(ZERO)),
    `rows: ${JSON.stringify(texts)}`
  ).toEqual([]);
  const mine = texts.findIndex(t => t.includes(A) && !t.includes('dum/'));
  expect(
    mine,
    `Bind list does not offer ${A}: ${JSON.stringify(texts)}`
  ).toBeGreaterThanOrEqual(0);

  // Bind (Duplicate: A is open), Yes
  await click(p2, rows.nth(mine), 'bind: pick row');
  await click(p2, hf.getByTestId(TEST_IDS.bindBind), 'bind: Bind');
  await click(p2, hf.getByTestId(TEST_IDS.bindYes), 'bind: Yes');
  step = 'pill after bind';
  await showNb(p2, COPY);
  await expect
    .poll(() => bar2(), { timeout: 20000, message: 'copy pill after bind' })
    .toBe('recording');

  // a new edit is accepted by /ingest and reaches the stored history
  step = 'edit after bind';
  await p2.bringToFront();
  await showNb(p2, COPY);
  await expect
    .poll(() => registers.length, { timeout: 20000 })
    .toBeGreaterThan(0);
  const accepted = p2.waitForResponse(
    async (r: Any) =>
      r.url().includes(`${API}/ingest`) &&
      (await r.text().catch(() => '')).includes('"accepted"'),
    { timeout: 20000 }
  );
  await setSource(p2, 2, 'y = 222');
  await accepted;
  const eid: string = registers[registers.length - 1].explorationId;
  const snaps: Snap[] = [];
  await snap(p2, request, eid, snaps, 'edit after bind');
  problems.push(...(await verifyAll(request, eid, snaps)));

  // ---- after real work, no reopen: a copy outside Jupyter never takes the history; a move keeps it ----
  const WK = 'wk.ipynb';
  const WCOPY = 'wk-copy.ipynb';
  const WMOVED = 'wk-moved.ipynb';
  fs.writeFileSync(
    path.join(ROOT, WK),
    JSON.stringify(
      {
        cells: [
          'print("w0")',
          'w1 = 1',
          'w2 = 2',
          'w3 = 3',
          'w4 = 4',
          'w5 = 5'
        ].map((src, i) => ({
          id: `wk-cell-000${i}`,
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
        nbformat_minor: 5
      },
      null,
      1
    )
  );
  const regs: Any[] = [];
  page.on('response', async (r: Any) => {
    if (r.url().includes(`${API}/notebooks/register`) && r.ok())
      regs.push(await r.json().catch(() => undefined));
  });
  const visibleBar = () =>
    page
      .locator(sel(TEST_IDS.statusBar) + ':visible')
      .first()
      .getAttribute('data-blaym-state', { timeout: 15000 })
      .catch(() => 'hidden');
  const reopenAt = async (rel: string, inPage = false) => {
    const n = regs.length;
    if (inPage) await openInPage(page, rel);
    else await openNb(page, baseURL!, rel);
    await expect.poll(() => regs.length, { timeout: 20000 }).toBeGreaterThan(n);
    await page.waitForTimeout(2500);
    await showNb(page, rel);
    seen = regs.slice(n);
    return regs[regs.length - 1];
  };
  let seen: Any[] = []; // every register answer of the last open (the notice comes with the first one)
  step = 'work: open';
  await openNb(page, baseURL!, WK);
  await expect.poll(() => visibleBar(), { timeout: 20000 }).toBe('off');
  await click(
    page,
    page.locator(sel(TEST_IDS.statusToggle) + ':visible').first(),
    'work: switch on'
  );
  await expect.poll(() => visibleBar(), { timeout: 20000 }).toBe('recording');
  await expect.poll(() => regs.length, { timeout: 10000 }).toBeGreaterThan(0);
  const wid: string = regs[regs.length - 1].explorationId;
  const wroot: string = (await outline(request, wid)).rootBranchId;
  step = 'work: edit, run';
  await setSource(page, 1, 'w1 = 11');
  await active(page, 0);
  await cmd(page, 'notebook:run-cell');
  await ranOutputs(page, 0);
  await page.waitForTimeout(1500);
  const tEarly: number = (await outline(request, wid)).highestTick;
  await active(page, 5);
  for (let k = 0; k < 3; k++) {
    await cmd(page, 'notebook:insert-cell-below');
    await setSource(page, 6 + k, `n${k} = ${k}`);
  }
  await active(page, 6);
  await cmd(page, 'notebook:run-cell');
  await page.waitForTimeout(1500);
  await cmd(page, 'docmanager:save');
  step = 'work: branch and back';
  await openHistory(page, WK);
  await showPanel(page);
  await stepTo(page, tEarly);
  await continueHere(page, 'wtry');
  await showNb(page, WK);
  await setSource(page, 1, 'w1 = 111');
  await page.waitForTimeout(1500);
  await cmd(page, 'docmanager:save');
  await showPanel(page);
  await selectBranch(page, request, wid, wroot);
  await openBranchMenu(panelFrame(page));
  await panelFrame(page).getByTestId(TEST_IDS.branchSwitch).click();
  await page.waitForTimeout(4000);
  step = 'work: delete a cell, save';
  await showNb(page, WK);
  await active(page, 0);
  await cmd(page, 'notebook:delete-cell');
  await cmd(page, 'docmanager:save');
  await page.waitForTimeout(3000);
  const historyBefore = JSON.stringify(
    (await latest(request, wid)).notebook.cells.map((c: Any) => c.code)
  );
  const fileCellCount = JSON.parse(fs.readFileSync(path.join(ROOT, WK), 'utf8'))
    .cells.length;
  expect(
    (await latest(request, wid)).notebook.cells.length,
    'history holds the saved file cells'
  ).toBe(fileCellCount);
  await closeNb(page, WK); // 3: the original's tab is closed inside JupyterLab
  await page.waitForTimeout(3000);

  // (a) a copy made outside Jupyter while the original exists: its own history; Bind offers the original
  step = 'work: copy outside';
  fs.copyFileSync(path.join(ROOT, WK), path.join(ROOT, WCOPY));
  const rc = await reopenAt(WCOPY, true); // no page.goto: the closed original is not restored by a layout reload
  expect(
    rc.explorationId,
    'the copy never takes the original history'
  ).not.toBe(wid);
  expect(
    JSON.stringify(
      (await latest(request, wid)).notebook.cells.map((c: Any) => c.code)
    ),
    'the original history is unchanged by the copy'
  ).toBe(historyBefore);
  await cmd(page, 'blaym-jupyter:show-history');
  const hfc = page
    .locator(sel(TEST_IDS.historyFrame) + ':visible')
    .contentFrame(); // the wk history tab is still open, in the background
  await expect(
    hfc.getByTestId(TEST_IDS.bindButton),
    'Bind offered on the copy'
  ).toBeVisible({ timeout: 30000 });
  await hfc.getByTestId(TEST_IDS.bindButton).click();
  const crows = hfc.getByTestId(TEST_IDS.bindRow);
  await expect(crows.first()).toBeVisible({ timeout: 30000 });
  const ctexts: string[] = [];
  for (let i = 0; i < (await crows.count()); i++)
    ctexts.push((await crows.nth(i).innerText()).replace(/\n/g, ' | '));
  expect(
    ctexts.some(t => t.includes(WK)),
    `the Bind list offers ${WK}: ${JSON.stringify(ctexts)}`
  ).toBe(true);
  // 3: the copy's tab is closed inside JupyterLab (no page.goto)
  await closeNb(page, WCOPY);
  await page.waitForTimeout(3000);
  fs.rmSync(path.join(ROOT, WCOPY));

  // (b) the original moved outside Jupyter (old file gone): the same history, recording on, "moved" shown
  step = 'work: move outside';
  fs.renameSync(path.join(ROOT, WK), path.join(ROOT, WMOVED));
  const rm = await reopenAt(WMOVED, true); // 3: opened with docmanager:open, no page.goto
  expect(rm.explorationId, 'a moved notebook keeps its history').toBe(wid);
  expect(rm.recording, 'recording is on after the move').toBe(true);
  expect(
    seen.flatMap(r => (r?.notices ?? []).map((n: Any) => n.code)),
    'the moved notice'
  ).toContain('moved');
  await expect(
    page.getByText(/looks like it was moved/).first(),
    'the "moved" message is shown'
  ).toBeVisible({ timeout: 15000 });
  await expect.poll(() => visibleBar(), { timeout: 20000 }).toBe('recording');
  const accepted2 = page.waitForResponse(
    async (r: Any) =>
      r.url().includes(`${API}/ingest`) &&
      (await r.text().catch(() => '')).includes('"accepted"'),
    { timeout: 20000 }
  );
  await setSource(page, 0, 'w1 = "after_move"');
  await accepted2;
  await expect
    .poll(
      async () =>
        (await latest(request, wid)).notebook.cells.some(
          (c: Any) => c.code === 'w1 = "after_move"'
        ),
      { timeout: 20000, message: 'the edit reaches the original history' }
    )
    .toBe(true);
  expect(problems, problems.join('\n')).toEqual([]);
});
