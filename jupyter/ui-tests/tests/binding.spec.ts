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
  active, API, apiRequest, barState, cmd, openNb, panelFrame, ranOutputs, sel, setSource, showNb, snap, verifyAll, ROOT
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
  fs.writeFileSync(path.join(ROOT, rel), JSON.stringify({
    cells: CELLS.map((src, i) => ({ id: `cell-id-000${i}`, cell_type: 'code', metadata: {}, source: src, execution_count: null, outputs: [] })),
    metadata: { kernelspec: { display_name: 'Python 3', language: 'python', name: 'python3' }, language_info: { name: 'python' } },
    nbformat: 4, nbformat_minor: 5 }, null, 1));

test('binding session', async ({ page: galata, baseURL, playwright }) => {
  test.setTimeout(90000);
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
      if (!u.includes(API) || u.includes('/viewer/') || u.includes('/stream') || t0 === undefined) return;
      const ms = Date.now() - t0;
      if (ms > 2000) problems.push(`[${step}] ${tag} ${r.request().method()} ${u.split(API)[1].slice(0, 60)} took ${ms} ms`);
    });
  };
  const alive = async (p: Any) => {
    const ok = await Promise.race([
      p.evaluate(() => 1).then(() => true),
      new Promise(r => setTimeout(() => r(false), 5000))
    ]);
    if (!ok) throw new Error(`[${step}] page frozen: no answer within 5 s after the click`);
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
  await click(page, page.locator(sel(TEST_IDS.statusToggle)).first(), 'A: switch on');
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
  expect((await request.put('/api/contents/dum', { data: { type: 'directory' } })).status()).toBeLessThan(300);
  const cp = await request.post('/api/contents/dum', { data: { copy_from: A } });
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
  await click(p2, p2.locator(sel(TEST_IDS.statusToggle) + ':visible').first(), 'copy: switch on');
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
  await expect(hf.getByTestId(TEST_IDS.bindButton)).toBeVisible({ timeout: 20000 }).catch(async (e: Any) => {
    const all = await (await request.get(`${API}/notebooks/${registers[registers.length - 1].explorationId}/candidates?includeAll=1`)).text();
    throw new Error(`Bind button never shown although A has events; candidates?includeAll=1: ${all}\n${String(e).slice(0, 120)}`);
  });
  await click(p2, hf.getByTestId(TEST_IDS.bindButton), 'bind: open list');
  const rows = hf.getByTestId(TEST_IDS.bindRow);
  await expect(rows.first()).toBeVisible({ timeout: 30000 });
  const texts: string[] = [];
  for (let i = 0; i < (await rows.count()); i++) texts.push((await rows.nth(i).innerText()).replace(/\n/g, ' | '));
  expect(texts.filter(t => t.includes(ZERO)), `rows: ${JSON.stringify(texts)}`).toEqual([]);
  const mine = texts.findIndex(t => t.includes(A) && !t.includes('dum/'));
  expect(mine, `Bind list does not offer ${A}: ${JSON.stringify(texts)}`).toBeGreaterThanOrEqual(0);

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
  await expect.poll(() => registers.length, { timeout: 20000 }).toBeGreaterThan(0);
  const accepted = p2.waitForResponse(
    async (r: Any) => r.url().includes(`${API}/ingest`) && (await r.text().catch(() => '')).includes('"accepted"'),
    { timeout: 20000 }
  );
  await setSource(p2, 2, 'y = 222');
  await accepted;
  const eid: string = registers[registers.length - 1].explorationId;
  const snaps: Snap[] = [];
  await snap(p2, request, eid, snaps, 'edit after bind');
  problems.push(...(await verifyAll(request, eid, snaps)));
  expect(problems, problems.join('\n')).toEqual([]);
});
