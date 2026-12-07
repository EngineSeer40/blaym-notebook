// Scenario `recording`: a real JupyterLab, recording on. One ordered list of real edits, runs
// and file events on a new notebook; a snap after each, and at the end the stored state at
// every snap is checked against what the page (or the file) held then.
// Needs the server of ui-tests/run-galata.sh. Run it with
//   BLAYM_SPEC=recording ui-tests/run-galata.sh
import { expect, test } from '@jupyterlab/galata';
import * as fs from 'fs';
import * as path from 'path';
import { TEST_IDS } from '../../../core/ts/src/viewer/testids';
import { fileCells, readModel } from './ghost-check';
import { compareStored } from './ghost-check';
import type { Snap } from './ghost-check';
import {
  active,
  allEvents,
  API,
  apiRequest,
  barState,
  cmd,
  fileNow,
  fire,
  latest,
  outline,
  openNb,
  PNG,
  ranOutputs,
  ROOT,
  sel,
  setSource,
  snap,
  sources,
  verifyAll,
  writeNb
} from './helpers';
import type { Any } from './helpers';

const NB = 'rec.ipynb';
const NB2 = 'rec-renamed.ipynb';

test.use({
  // Galata answers every POST to /api/kernels and /api/sessions itself with 201 to track them, restarts
  // included; JupyterLab wants 200 for a restart and the page then stays 'starting' for good (2026-12-06,
  // probes/restart-ab/server-vs-page.spec.ts). Off, so the real server answers.
  kernels: null,
  sessions: null,
  autoGoto: false,
  waitForApplication: async ({}, use) => {
    await use(async () => undefined);
  }
});

test('recording session', async ({ page: galata, baseURL, playwright }) => {
  test.setTimeout(240000);
  const request = await apiRequest(playwright, baseURL!);
  const page: Any = (galata as Any).page;
  page.on('dialog', d => void d.accept());
  const diffs: string[] = [];
  const snaps: Snap[] = [];

  writeNb(NB, [
    'print("one")',
    `from IPython.display import Image, display\ndisplay(Image(data=__import__("base64").b64decode("${PNG}")))`,
    'from IPython.display import HTML, display\ndisplay(HTML("<table><tr><td>1</td></tr></table>"))'
  ]);
  await openNb(page, baseURL!, NB);
  const registers: Any[] = [];
  page.on('response', async r => {
    if (r.url().includes(`${API}/notebooks/register`) && r.ok()) {
      registers.push(await r.json().catch(() => undefined));
    }
  });
  await expect.poll(() => barState(page), { timeout: 20000 }).toBe('off');
  await page.locator(sel(TEST_IDS.statusToggle)).first().click();
  await expect.poll(() => barState(page), { timeout: 20000 }).toBe('recording');
  await expect
    .poll(() => registers.length, { timeout: 10000 })
    .toBeGreaterThan(0);
  const eid: string = registers[registers.length - 1].explorationId;
  const events = () => allEvents(request, eid);
  const hasEvent = (type: string, timeout = 30000) =>
    expect
      .poll(async () => (await events()).some(e => e.type === type), {
        timeout
      })
      .toBe(true);
  const take = (name: string, cells?: () => Promise<Any>) =>
    snap(page, request, eid, snaps, name, cells);
  const outText = (i: number): Promise<string> =>
    page.evaluate(
      (n: number) =>
        JSON.stringify(
          (window as Any).jupyterapp.shell.currentWidget.content.widgets[
            n
          ].model.outputs.toJSON()
        ),
      i
    );
  const run = async (i: number) => {
    await active(page, i);
    await cmd(page, 'notebook:run-cell');
  };

  // 1-3: a stream, an image and a table
  await run(0);
  await ranOutputs(page, 0);
  await take('stream run');
  await run(1);
  await ranOutputs(page, 1);
  await take('image run');
  await run(2);
  await ranOutputs(page, 2);
  await take('table run');

  // 4: new code, run again: the output is replaced
  await setSource(page, 0, 'print("two")');
  await run(0);
  await expect.poll(() => outText(0), { timeout: 40000 }).toContain('two');
  await take('rerun');

  // 5: an error
  await setSource(page, 2, '1/0');
  await run(2);
  await expect
    .poll(() => outText(2), { timeout: 40000 })
    .toContain('ZeroDivision');
  await take('error run');

  // 6-10: add and type, move up, delete, to markdown, clear outputs
  await active(page, 2);
  await cmd(page, 'notebook:insert-cell-below');
  await setSource(page, 3, 'y = 5');
  await take('cell added');
  await active(page, 3);
  await cmd(page, 'notebook:move-cell-up');
  await take('cell moved up');
  await active(page, 2);
  await cmd(page, 'notebook:delete-cell');
  await take('cell deleted');
  await active(page, 2);
  await cmd(page, 'notebook:change-cell-to-markdown');
  await take('to markdown');
  await active(page, 1);
  await cmd(page, 'notebook:clear-cell-output');
  await take('outputs cleared');

  // 11: Run All
  await cmd(page, 'notebook:run-all-cells');
  await ranOutputs(page, 1);
  await take('run all');

  // 12: rename; the file must be readable through the contents API at once
  await page.evaluate(
    (to: string) =>
      (window as Any).jupyterapp.shell.currentWidget.context.rename(to),
    NB2
  );
  await hasEvent('notebook_renamed');
  const res = await request.get(`/api/contents/${NB2}?content=1`);
  const body = await res.text();
  const model = await readModel(page);
  const onFile =
    res.status() === 200 ? fileCells(JSON.parse(body).content) : [];
  console.log(`RENAME contents API: ${res.status()}, ${onFile.length} cells`);
  if (res.status() !== 200 || onFile.length !== model.length) {
    diffs.push(
      `[renamed] contents API ${res.status()}, ${onFile.length} cells (model ${model.length}): ${body.slice(0, 200)}`
    );
  }
  const st = await latest(request, eid);
  if (st.notebook.path !== NB2) {
    diffs.push(`[renamed] state path ${st.notebook.path}, expected ${NB2}`);
  }
  await take('renamed');

  // 13: an outside edit of the file, then the page reloaded from it
  await cmd(page, 'docmanager:save');
  const file = path.join(ROOT, NB2);
  const live = await sources(page);
  await expect
    .poll(
      () =>
        JSON.parse(fs.readFileSync(file, 'utf8')).cells.map((c: Any) =>
          [].concat(c.source).join('')
        ),
      { timeout: 20000 }
    )
    .toEqual(live);
  const nb = JSON.parse(fs.readFileSync(file, 'utf8'));
  nb.cells[0].source = '# edited outside\nx = 42';
  fs.writeFileSync(file, JSON.stringify(nb, null, 1));
  await hasEvent('changed_outside_editor', 40000);
  // The outside change's own tick holds the file. The page may follow it with a resync snapshot of
  // what it still shows (core/ts/src/recording/outbox.ts, startResync), so the tip is not used here.
  const outside = (await events()).find(e => e.type === 'changed_outside_editor');
  snaps.push({
    name: 'outside edit (file)',
    branchId: (await outline(request, eid)).rootBranchId,
    tick: outside.tick,
    cells: await fileNow(request, NB2)
  });
  await page.evaluate(() =>
    (window as Any).jupyterapp.shell.currentWidget.context.revert()
  );
  await expect
    .poll(async () => (await sources(page))[0], { timeout: 20000 })
    .toContain('edited outside');
  await take('reloaded from file');

  // 14: kernel restart, last action of the page; no snap after it
  await fire(page, 'notebook:restart-kernel');
  await page.locator('.jp-Dialog button.jp-mod-accept').click();
  await hasEvent('kernel_restarted', 40000);

  // 15: the stored state at now equals the saved file; the timeline is in order, no gap left open
  await cmd(page, 'docmanager:save');
  await page.waitForTimeout(1500);
  const finalFile = await fileNow(request, NB2);
  diffs.push(
    ...compareStored(
      'now vs saved file',
      finalFile,
      (await latest(request, eid)).notebook.cells
    )
  );
  const all = await events();
  const ticks = all.map(e => e.tick);
  if (ticks.some((t, k) => k > 0 && t <= ticks[k - 1])) {
    diffs.push(`[timeline] ticks not strictly increasing: ${ticks.join(',')}`);
  }
  const at = (type: string) => all.findIndex(e => e.type === type);
  const lastAt = (type: string) =>
    all.map(e => e.type).lastIndexOf(type);
  if (!(at('notebook_renamed') >= 0 && at('notebook_renamed') < at('changed_outside_editor') && at('changed_outside_editor') < lastAt('kernel_restarted'))) {
    diffs.push(
      `[timeline] order rename ${at('notebook_renamed')}, outside ${at('changed_outside_editor')}, restart ${lastAt('kernel_restarted')}`
    );
  }
  const ended = new Set(
    all.filter(e => e.type === 'recording_gap_ended').map(e => e.payload.gapId)
  );
  for (const e of all) {
    if (e.type === 'recording_gap_started' && !ended.has(e.payload.gapId)) {
      diffs.push(`[timeline] gap ${e.payload.gapId} (${e.payload.source}/${e.payload.reason}) left open`);
    }
  }

  diffs.push(...(await verifyAll(request, eid, snaps)));

  // 16: a run with the browser closed keeps its output (a silent run; page closed, then reopened)
  const finishedBefore = (await events()).filter(e => e.type === 'run_finished').length;
  await setSource(page, 0, 'import time\ntime.sleep(6)\nprint("done waiting")');
  await active(page, 0);
  await fire(page, 'notebook:run-cell');
  await expect
    .poll(async () => (await events()).filter(e => e.type === 'run_started').length, { timeout: 20000 })
    .toBeGreaterThan(finishedBefore);
  await page.evaluate(() => window.dispatchEvent(new Event('pagehide')));
  await page.waitForTimeout(500);
  const context = page.context();
  await page.close();
  await new Promise(r => setTimeout(r, 8000));
  const page2: Any = await context.newPage();
  page2.on('dialog', d => void d.accept());
  await openNb(page2, baseURL!, NB2);
  await expect.poll(() => barState(page2), { timeout: 40000 }).toBe('recording');
  await expect
    .poll(async () => {
      const ev = await events();
      return (
        ev.filter(e => e.type === 'run_finished').length > finishedBefore &&
        ev.some(e => e.type.startsWith('output_') && JSON.stringify(e.payload).includes('done waiting'))
      );
    }, { timeout: 30000 })
    .toBe(true);
  if (diffs.length) {
    console.log('SNAPS ' + snaps.map(x => `${x.name}@${x.tick}`).join(', '));
    const ev = await events();
    const from = ev.findIndex(e => e.type === 'notebook_renamed');
    for (const e of ev.slice(Math.max(0, from))) {
      console.log(`EV ${e.tick} ${e.type} ${JSON.stringify(e.payload ?? {}).slice(0, 160)}`);
    }
  }
  console.log('DIFFERENCES ' + JSON.stringify(diffs, null, 1));
  expect(diffs).toEqual([]);
});
