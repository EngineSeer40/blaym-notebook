// Scenario `branching`: a real JupyterLab, recording on. A short history on a new notebook
// (a printing run, an image run, an edit and run, a move), the history viewer walked point by
// point on both tabs and checked against the stored states (V1-V4), then a branch made from
// a past moment and the branch features: switch, unsaved edits, search, rename, restart (B1-B7).
// Needs the server of ui-tests/run-galata.sh. Run it with
//   BLAYM_SPEC=branching ui-tests/run-galata.sh
import { expect, test } from '@jupyterlab/galata';
import { TEST_IDS } from '../../../core/ts/src/viewer/testids';
import {
  compare,
  compareLight,
  lightOfFp,
  lightOfStored,
  readGhost,
  readGhostLight,
  readModel
} from './ghost-check';
import type { Snap } from './ghost-check';
import {
  openBranchMenu,
  openSearch,
  active,
  API,
  apiRequest,
  barState,
  cmd,
  continueHere,
  fileNow,
  fileText,
  fire,
  get,
  ghostNow,
  openHistory,
  openNb,
  outline,
  panelFrame,
  panelFrameHandle,
  PNG,
  ranOutputs,
  restartsOn,
  sel,
  selectBranch,
  setSource,
  showNb,
  showPanel,
  snap,
  stateOn,
  stepTo,
  verifyAll,
  watchCsp,
  writeNb
} from './helpers';
import type { Any } from './helpers';

const NB = 'br.ipynb';
const TITLE = 'Residuals zqplot';

test.use({
  // Galata answers every POST to /api/kernels and /api/sessions itself with 201 to track them, restarts
  // included; JupyterLab wants 200 for a restart and the page then stays 'starting' for good (seen 2026-12-06).
  // Off, so the real server answers.
  kernels: null,
  sessions: null,
  // B8 changes the viewer placement through the settings API: the page must read the real settings,
  // not Galata's in-page copy (its default), which never sees that change.
  mockSettings: false,
  autoGoto: false,
  waitForApplication: async ({}, use) => {
    await use(async () => undefined);
  }
});

test('branching session', async ({
  page: galata,
  context,
  baseURL,
  playwright
}) => {
  test.setTimeout(420000);
  const request = await apiRequest(playwright, baseURL!);
  const page: Any = (galata as Any).page;
  page.on('dialog', d => void d.accept());
  const diffs: string[] = [];
  const snaps: Snap[] = [];
  // V7: console errors from the viewer's content security policy, on every page (popup included)
  const cspErrors = watchCsp(context, page);

  writeNb(NB, [
    'print("one")',
    `from IPython.display import Image, display\ndisplay(Image(data=__import__("base64").b64decode("${PNG}")))`,
    'x = 1\nprint(x)',
    'z = 3',
    // 5: a chart with a unique title
    `from IPython.display import display\ndisplay({'application/vnd.plotly.v1+json': {'data': [{'type': 'scatter', 'mode': 'lines', 'x': [1, 2], 'y': [1, 4]}], 'layout': {'title': {'text': '${TITLE}'}}}, 'text/plain': 'figure'}, raw=True)`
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

  const take = async (name: string, branchId?: string) => {
    await showNb(page, NB);
    await snap(page, request, eid, snaps, name, undefined, branchId);
  };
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
    await showNb(page, NB);
    await active(page, i);
    await cmd(page, 'notebook:run-cell');
  };
  const codes = async (): Promise<string[]> =>
    (await readModel(page)).map(c => c.code);
  const stateAt = async (bid: string, tick: number): Promise<Any> =>
    (
      await get(
        request,
        `/state?explorationId=${eid}&branchId=${bid}&tick=${tick}`
      )
    ).state;
  const branchNamed = async (name: string): Promise<string | undefined> =>
    (await outline(request, eid)).branches.find((b: Any) => b.name === name)
      ?.branchId;
  const rootId: string = (await outline(request, eid)).rootBranchId;

  // The branch that recording goes to, read from the branch menu ("main" is the root).
  const recordingLabel = async (): Promise<string> => {
    await showPanel(page);
    const hf = panelFrame(page);
    await hf.getByTestId(TEST_IDS.branchButton).click();
    const rows = await hf.getByTestId(TEST_IDS.branchRow).allInnerTexts();
    await hf.getByTestId(TEST_IDS.branchButton).click();
    const row = rows.find(r => r.includes('recording')) ?? 'none';
    return row.split('\n')[0].replace('● recording', '').trim();
  };
  // The menu redraws a moment after a switch: wait (up to 10 s) for the recording marker to settle.
  const recordingIs = async (step: string, want: string) => {
    await expect
      .poll(recordingLabel, { timeout: 10000 })
      .toBe(want)
      .catch(async () =>
        diffs.push(
          `[${step}] recording branch is "${await recordingLabel()}", expected "${want}"`
        )
      );
  };
  // The ghost book's cards (light read) against `want`, polled for up to 3 s.
  const lightIs = async (step: string, want: Any[]) => {
    const frame = await panelFrameHandle(page);
    let bad: string[] = [];
    for (const until = Date.now() + 3000; ;) {
      bad = compareLight(step, want, await readGhostLight(frame));
      if (bad.length === 0 || Date.now() > until) {
        break;
      }
      await page.waitForTimeout(200);
    }
    if (bad.length) {
      console.log('DIFF ' + bad.slice(0, 2).join(' | '));
    }
    diffs.push(...bad);
  };
  const fullGhost = async (step: string, snapAt: Snap) => {
    await showPanel(page);
    await stepTo(page, snapAt.tick);
    const got = await readGhost(await panelFrameHandle(page));
    diffs.push(...compare(step, snapAt.cells, got));
    return got;
  };
  // V1: every point of the viewed line on a tab, by keys; the ghost equals /state at each.
  console.log('STEP V1');
  const walks: string[] = [];
  const walk = async (tab: string, bid: string, name: string) => {
    await showPanel(page);
    const hf = panelFrame(page);
    const tickOf = async () =>
      Number(
        await hf.getByTestId(TEST_IDS.bookLabel).getAttribute('data-tick')
      );
    await hf.getByTestId(tab).click();
    if (tab === TEST_IDS.tabTree) {
      await hf.getByTestId(TEST_IDS.bookLabel).click();
      await page.keyboard.press('Home');
    } else {
      await hf.getByTestId(TEST_IDS.versionRow).first().click();
    }
    await page.waitForTimeout(400);
    let keys =
      tab === TEST_IDS.tabTree ? ['ArrowUp', 'ArrowDown'] : ['ArrowDown'];
    let visited = 0;
    for (let n = 0; n < 300; n++) {
      const t = await tickOf();
      visited++;
      const st = await stateAt(bid, t);
      await lightIs(`${name} tick ${t}`, lightOfStored(st.notebook.cells));
      let moved = false;
      for (const k of keys) {
        await page.keyboard.press(k);
        for (let i = 0; i < 4 && !moved; i++) {
          await page.waitForTimeout(150);
          moved = (await tickOf()) !== t;
        }
        if (moved) {
          keys = [k];
          break;
        }
      }
      if (!moved) {
        break;
      }
    }
    walks.push(`${name}: ${visited} points`);
    console.log(`WALK ${name}: ${visited} points`);
  };

  // The history: a printing run, an image run, an edit and run, a move
  await run(0);
  await ranOutputs(page, 0);
  await take('print run');
  await run(1);
  await ranOutputs(page, 1);
  await take('image run');
  await setSource(page, 2, 'x = 2\nprint(x)');
  await run(2);
  await expect.poll(() => outText(2), { timeout: 40000 }).toContain('2');
  await take('edit and run');
  await active(page, 3);
  await cmd(page, 'notebook:move-cell-up');
  await take('cell moved');
  const [sPrint, sImage, sEdit, sMoved] = snaps;
  // 5: run the chart cell once, then replace it, so the title is only in the past
  await run(4);
  await ranOutputs(page, 4);
  // no snap of the chart output: the page's Plotly renderer adds an image/png to the live output that the
  // stored one never has (mime lists differ: see the report), so wait for the store instead
  await expect
    .poll(
      async () =>
        JSON.stringify(
          (await stateOn(request, eid, rootId)).notebook.cells[4].outputs
        ),
      { timeout: 20000 }
    )
    .toContain(TITLE);
  await setSource(page, 4, 'print("chart replaced")');
  await expect
    .poll(
      async () => (await stateOn(request, eid, rootId)).notebook.cells[4].code,
      { timeout: 20000 }
    )
    .toBe('print("chart replaced")');
  // saved, so that the later switches are not held by the unsaved-changes question
  await cmd(page, 'docmanager:save');

  await openHistory(page, NB);
  await showPanel(page);

  // V1 on the root line, both tabs
  console.log('STEP V1');
  await walk(TEST_IDS.tabTree, rootId, 'V1 main tree');
  await walk(TEST_IDS.tabChanges, rootId, 'V1 main changes');
  await panelFrame(page).getByTestId(TEST_IDS.tabTree).click();

  // V2: the image renders at its real size; V3: a run is captured with text and run count
  console.log('STEP V2');
  await fullGhost('V2 image run', sImage);
  const ghost3 = await fullGhost('V3 print run', sPrint);
  const stored3 = (await stateAt(rootId, sPrint.tick)).notebook.cells[0];
  if (
    ghost3[0]?.count !== stored3.runCount ||
    !ghost3[0]?.outputs[0]?.fp.includes('one')
  ) {
    diffs.push(
      `[V3] run: expected In [${stored3.runCount}] and text "one", got ${JSON.stringify(ghost3[0])}`
    );
  }

  // V4: a move moves
  console.log('STEP V4');
  if (
    JSON.stringify(sEdit.cells.map(c => c.code)) ===
    JSON.stringify(sMoved.cells.map(c => c.code))
  ) {
    diffs.push('[V4] the order before and after the move is the same');
  }
  for (const [n, s] of [
    ['before', sEdit],
    ['after', sMoved]
  ] as [string, Snap][]) {
    await stepTo(page, s.tick);
    await lightIs(`V4 ${n} the move`, lightOfFp(s.cells));
  }

  // 6: back to now is current at once: no stale frame after a look-back
  console.log('STEP V6');
  {
    const tip: Snap[] = [];
    await showNb(page, NB);
    await snap(page, request, eid, tip, 'tip');
    await showPanel(page);
    const hfNow = panelFrame(page);
    await hfNow.getByTestId(TEST_IDS.backToNow).click();
    await expect(hfNow.getByTestId(TEST_IDS.bookHead)).not.toHaveAttribute(
      'data-looking-back',
      { timeout: 10000 }
    );
    await ghostNow(page, diffs, 'V6 back to now, first read', tip[0].cells, 1);
  }

  // B1: branch from the image run
  console.log('STEP B1');
  await stepTo(page, sImage.tick);
  await continueHere(page, 'try');
  await showNb(page, NB);
  const wantCodes = (await stateAt(rootId, sImage.tick)).notebook.cells.map(
    (c: Any) => c.code
  );
  await expect.poll(() => branchNamed('try'), { timeout: 20000 }).toBeDefined();
  const tryId = (await branchNamed('try'))!;
  if (JSON.stringify(await codes()) !== JSON.stringify(wantCodes)) {
    diffs.push(
      `[B1] model code ${JSON.stringify(await codes())}, state at the image run ${JSON.stringify(wantCodes)}`
    );
  }
  await recordingIs('B1', 'try');
  await showNb(page, NB);
  await cmd(page, 'docmanager:save');
  await expect
    .poll(async () => (await fileNow(request, NB)).map(c => c.code), {
      timeout: 20000
    })
    .toEqual(await codes());

  // B2: edit and run on try, then V1 on try
  console.log('STEP B2');
  await setSource(page, 0, 'print("zebra_try")');
  await run(0);
  await expect
    .poll(() => outText(0), { timeout: 40000 })
    .toContain('zebra_try');
  await take('try run', tryId);
  await showPanel(page);
  await selectBranch(page, request, eid, tryId);
  await walk(TEST_IDS.tabTree, tryId, 'V1 try tree');
  await walk(TEST_IDS.tabChanges, tryId, 'V1 try changes');
  await panelFrame(page).getByTestId(TEST_IDS.tabTree).click();

  // B3: select main (ghost shows main's tip, the notebook is unchanged), then switch to it
  console.log('STEP B3');
  await showNb(page, NB);
  await cmd(page, 'docmanager:save');
  const beforeSelect = await codes();
  const kernelOf = async (): Promise<string> =>
    JSON.stringify(
      (await (await request.get('/api/sessions')).json())
        .filter((x: Any) => x.path === NB)
        .map((x: Any) => x.kernel?.id)
    );
  const fileBefore3 = await fileText(request, NB);
  const kernelBefore3 = await kernelOf();
  await showPanel(page);
  await selectBranch(page, request, eid, rootId);
  await lightIs(
    'B3 main tip',
    lightOfStored((await stateOn(request, eid, rootId)).notebook.cells)
  );
  await showNb(page, NB);
  if (JSON.stringify(await codes()) !== JSON.stringify(beforeSelect)) {
    diffs.push('[B3] selecting main changed the notebook');
  }
  if ((await fileText(request, NB)) !== fileBefore3) {
    diffs.push('[B3] looking back changed the notebook file');
  }
  if ((await kernelOf()) !== kernelBefore3) {
    diffs.push('[B3] looking back changed the kernel');
  }
  await showPanel(page);
  await openBranchMenu(panelFrame(page));
  await panelFrame(page).getByTestId(TEST_IDS.branchSwitch).click();
  const mainTip = (await stateOn(request, eid, rootId)).notebook.cells.map(
    (c: Any) => c.code
  );
  await showNb(page, NB);
  await expect
    .poll(codes, { timeout: 30000 })
    .toEqual(mainTip)
    .catch(e => {
      diffs.push(
        `[B3] after the switch the model is not main's tip: ${String(e.message).slice(0, 300)}`
      );
    });
  await recordingIs('B3', 'main');

  // B4: unsaved edit, switch to try, Cancel
  console.log('STEP B4');
  await showNb(page, NB);
  await cmd(page, 'docmanager:save');
  const fileBefore = (await fileNow(request, NB)).map(c => c.code);
  await setSource(page, 3, 'z = "unsaved"');
  await showPanel(page);
  await selectBranch(page, request, eid, tryId);
  await openBranchMenu(panelFrame(page));
  await panelFrame(page).getByTestId(TEST_IDS.branchSwitch).click();
  await page
    .locator('.jp-Dialog button.jp-mod-reject')
    .click({ timeout: 10000 });
  await page.waitForTimeout(500);
  await showNb(page, NB);
  const held = await codes();
  if (held[3] !== 'z = "unsaved"') {
    diffs.push(
      `[B4] after Cancel the model lost the edit: ${JSON.stringify(held)}`
    );
  }
  const fileAfter = (await fileNow(request, NB)).map(c => c.code);
  if (JSON.stringify(fileAfter) !== JSON.stringify(fileBefore)) {
    diffs.push(
      `[B4] the file changed after Cancel: ${JSON.stringify(fileAfter)}`
    );
  }
  await recordingIs('B4', 'main');

  // B5: search for a word only the try edit has, click the first hit
  console.log('STEP B5');
  await showPanel(page);
  const hf = panelFrame(page);
  await openSearch(hf);
  await hf.getByTestId(TEST_IDS.searchInput).fill('zebra_try');
  await hf.getByTestId(TEST_IDS.searchInput).press('Enter');
  await hf.getByTestId(TEST_IDS.searchHit).first().click();
  const frame = await panelFrameHandle(page);
  let found = false;
  for (const until = Date.now() + 3000; !found && Date.now() < until;) {
    found = (await readGhostLight(frame)).some(c =>
      c.code.includes('zebra_try')
    );
    if (!found) {
      await page.waitForTimeout(200);
    }
  }
  if (!found) {
    diffs.push(
      '[B5] the first search hit for "zebra_try" shows no cell with it'
    );
  }

  // 5: search finds the past chart by its title; the hit shows a ghost book holding that output
  console.log('STEP V4 chart search');
  await openSearch(hf);
  await hf.getByTestId(TEST_IDS.searchInput).fill('zqplot');
  await hf.getByTestId(TEST_IDS.searchInput).press('Enter');
  await expect(
    hf.getByTestId(TEST_IDS.searchHit).first(),
    'search finds the chart by its title'
  ).toBeVisible({ timeout: 20000 });
  await hf.getByTestId(TEST_IDS.searchHit).first().click();
  {
    let plots = 0;
    for (const until = Date.now() + 8000; plots === 0 && Date.now() < until;) {
      plots = (await readGhost(await panelFrameHandle(page))).filter(c =>
        c.outputs.some(o => o.fp.startsWith('plotly:'))
      ).length;
      if (plots === 0) {
        await page.waitForTimeout(300);
      }
    }
    if (plots === 0) {
      diffs.push(
        '[V4] the chart search hit shows no ghost cell with the chart output'
      );
    }
  }

  // B6: rename try from the menu
  console.log('STEP B6');
  await selectBranch(page, request, eid, tryId);
  await openBranchMenu(hf);
  await hf.getByTestId(TEST_IDS.branchRename).click();
  await hf.getByLabel('branch name', { exact: true }).fill('tried');
  await hf.getByLabel('branch name', { exact: true }).press('Enter');
  await expect
    .poll(
      async () =>
        (await outline(request, eid)).branches.find(
          (b: Any) => b.branchId === tryId
        )?.name,
      { timeout: 10000 }
    )
    .toBe('tried')
    .catch(e =>
      diffs.push(
        `[B6] the outline name did not become "tried": ${String(e.message).slice(0, 200)}`
      )
    );
  if (await hf.getByTestId(TEST_IDS.branchMenu).isVisible()) {
    await hf.getByTestId(TEST_IDS.branchButton).click();
  }

  // B7: switch to the branch ("Save and switch"), restart: one more restart on it, none on main
  console.log('STEP B7');
  await selectBranch(page, request, eid, tryId);
  // B7a (stale-state guard, the original Blaym's fault; old B5): jump around on try before switching to it;
  // the first ghost book after the switch must be try's tip, not a moment jumped to.
  console.log('STEP B7a');
  await hf.getByTestId(TEST_IDS.tabTree).click();
  await hf.getByTestId(TEST_IDS.bookLabel).click();
  for (const k of ['Home', 'ArrowUp', 'ArrowUp', 'ArrowDown', 'ArrowUp']) {
    await page.keyboard.press(k);
    await page.waitForTimeout(200);
  }
  await openBranchMenu(hf);
  await hf.getByTestId(TEST_IDS.branchSwitch).click();
  await page
    .locator('.jp-Dialog button.jp-mod-accept')
    .click({ timeout: 10000 });
  const tryTip = (await stateOn(request, eid, tryId)).notebook.cells.map(
    (c: Any) => c.code
  );
  await showNb(page, NB);
  await expect
    .poll(codes, { timeout: 30000 })
    .toEqual(tryTip)
    .catch(e => {
      diffs.push(
        `[B7] after the switch the model is not try's tip: ${String(e.message).slice(0, 300)}`
      );
    });
  await showPanel(page);
  await lightIs(
    'B7a first ghost after jumping around and switching',
    lightOfStored((await stateOn(request, eid, tryId)).notebook.cells)
  );
  await page.waitForTimeout(2500);
  const tryBase = await restartsOn(request, eid, tryId);
  const mainBase = await restartsOn(request, eid, rootId);
  await fire(page, 'notebook:restart-kernel');
  await page.locator('.jp-Dialog button.jp-mod-accept').click();
  await expect
    .poll(() => restartsOn(request, eid, tryId), { timeout: 40000 })
    .toBe(tryBase + 1)
    .catch(e =>
      diffs.push(
        `[B7] restarts on the branch: base ${tryBase}, expected ${tryBase + 1}: ${String(e.message).slice(0, 200)}`
      )
    );
  const mainAfter = await restartsOn(request, eid, rootId);
  if (mainAfter !== mainBase) {
    diffs.push(`[B7] main's restarts went from ${mainBase} to ${mainAfter}`);
  }

  // B4b: branch again from the same moment: the second branch has none of try's edits, try is unchanged
  console.log('STEP B4b');
  const tryTipBefore = JSON.stringify(
    (await stateOn(request, eid, tryId)).notebook.cells.map((c: Any) => c.code)
  );
  await showPanel(page);
  await selectBranch(page, request, eid, rootId);
  await panelFrame(page).getByTestId(TEST_IDS.tabTree).click();
  await stepTo(page, sImage.tick);
  await continueHere(page, 'second');
  await showNb(page, NB);
  await expect
    .poll(() => branchNamed('second'), { timeout: 20000 })
    .toBeDefined();
  const secondId = (await branchNamed('second'))!;
  await setSource(page, 3, 'z = "second_only"');
  await cmd(page, 'docmanager:save');
  await expect
    .poll(
      async () =>
        (await stateOn(request, eid, secondId)).notebook.cells
          .map((c: Any) => c.code)
          .join('\n'),
      { timeout: 20000 }
    )
    .toContain('second_only');
  const secondCode = (await stateOn(request, eid, secondId)).notebook.cells
    .map((c: Any) => c.code)
    .join('\n');
  if (secondCode.includes('zebra_try')) {
    diffs.push("[B4b] try's edit is on the second branch");
  }
  const tryTipAfter = JSON.stringify(
    (await stateOn(request, eid, tryId)).notebook.cells.map((c: Any) => c.code)
  );
  if (tryTipAfter !== tryTipBefore || tryTipAfter.includes('second_only')) {
    diffs.push('[B4b] the first branch changed: ' + tryTipAfter);
  }

  // B8: the window placement: the History button opens a separate window that loads and steps
  console.log('STEP B8');
  const putPlacement = async (v: string) =>
    expect(
      (
        await request.put('/lab/api/settings/blaym-jupyter:plugin', {
          data: { raw: JSON.stringify({ viewerPlacement: v }) }
        })
      ).ok()
    ).toBe(true);
  await putPlacement('window');
  try {
    await page.reload();
    await page.waitForFunction(
      (r: string) =>
        (window as Any).jupyterapp?.shell?.currentWidget?.context?.path === r &&
        !!(window as Any).jupyterapp.shell.currentWidget.model?.cells?.length,
      NB,
      { timeout: 40000 }
    );
    await expect
      .poll(() => barState(page), { timeout: 40000 })
      .toBe('recording');
    // JupyterLab restores the open History tab on reload, and the button then only brings that
    // panel forward (history.ts, `show`): close it so the button opens the window.
    await page.evaluate(() => {
      const shell = (window as Any).jupyterapp.shell;
      for (const w of [...shell.widgets('main')]) {
        if (String(w.title?.label ?? '').startsWith('History')) {
          w.close();
        }
      }
    });
    const [popup] = await Promise.all([
      page.waitForEvent('popup', { timeout: 20000 }),
      page.locator(sel(TEST_IDS.historyButton)).first().click()
    ]);
    await expect(popup.getByTestId(TEST_IDS.notebookName)).toContainText(NB, {
      timeout: 30000
    });
    await expect(popup.getByTestId(TEST_IDS.ghostCell).first()).toBeVisible({
      timeout: 30000
    });
    // The window takes JupyterLab's theme, as the panel does: its accent is JupyterLab's brand colour.
    const jpBrand = await page.evaluate(() =>
      getComputedStyle(document.body)
        .getPropertyValue('--jp-brand-color1')
        .trim()
    );
    await expect
      .poll(
        () =>
          popup.evaluate(() =>
            document.documentElement.style
              .getPropertyValue('--bv-primary')
              .trim()
          ),
        { timeout: 10000 }
      )
      .toBe(jpBrand)
      .catch(() =>
        diffs.push(
          '[B8] the window did not take the JupyterLab accent ' + jpBrand
        )
      );
    await popup.getByTestId(TEST_IDS.tabTree).click();
    const label = popup.getByTestId(TEST_IDS.bookLabel);
    await label.click();
    await popup.keyboard.press('Home');
    await expect
      .poll(async () => label.getAttribute('data-tick'), { timeout: 10000 })
      .not.toBeNull()
      .catch(() =>
        diffs.push('[B8] the window did not move to a point on Home')
      );
    // B8b: an unsaved edit, then a branch made in the window: the question is asked in the window
    console.log('STEP B8b');
    await showNb(page, NB);
    const UNSAVED = 'z = "unsaved_b8b"';
    await setSource(page, 3, UNSAVED);
    await page.waitForTimeout(2500);
    await popup.bringToFront();
    // the edit is a new event: look back again after it
    await popup.getByTestId(TEST_IDS.bookLabel).click();
    await popup.keyboard.press('Home');
    for (let k = 0; k < 3; k++) {
      await popup.keyboard.press('ArrowDown'); // Home is the newest point: step back
      await popup.waitForTimeout(300);
    }
    await expect(popup.getByTestId(TEST_IDS.bookHead)).toHaveAttribute(
      'data-looking-back',
      '',
      { timeout: 10000 }
    );
    await expect(popup.getByTestId(TEST_IDS.loadingTag)).toHaveCount(0, {
      timeout: 20000
    });
    await openBranchMenu(popup);
    await popup.getByTestId(TEST_IDS.branchFromHere).click();
    const winName = popup.getByTestId(TEST_IDS.branchNameField);
    await winName.fill('win');
    await winName.press('Enter');
    await expect(
      popup.getByTestId(TEST_IDS.unsavedSave),
      '[B8b] the unsaved-changes question is shown in the history window'
    ).toBeVisible({ timeout: 20000 });
    await popup.getByTestId(TEST_IDS.unsavedSave).click();
    await expect
      .poll(
        async () =>
          (await outline(request, eid)).branches.some(
            (b: Any) => b.name === 'win'
          ),
        { timeout: 30000 }
      )
      .toBe(true)
      .catch(() => diffs.push('[B8b] no branch "win" after Save and switch'));
    await expect(popup.getByTestId(TEST_IDS.bookHead))
      .not.toHaveAttribute('data-looking-back', { timeout: 60000 })
      .catch(() =>
        diffs.push('[B8b] the window stayed looking back after Save and switch')
      );
    await expect(popup.getByTestId(TEST_IDS.branchButton))
      .toBeEnabled({ timeout: 20000 })
      .catch(() =>
        diffs.push('[B8b] the window branch button stayed disabled')
      );
    await showNb(page, NB);
    if ((await codes())[3] === UNSAVED) {
      diffs.push(
        '[B8b] the notebook did not switch: it still holds the unsaved edit'
      );
    }
    await popup.close();
  } finally {
    await putPlacement('panel');
  }

  // B9: the notebook is on "win" (B8b). Reload, open History: it opens on the notebook's own branch,
  // with no "switch to this branch" offered for it.
  console.log('STEP B9');
  await page.reload();
  await page.waitForFunction(
    (r: string) =>
      (window as Any).jupyterapp?.shell?.currentWidget?.context?.path === r &&
      !!(window as Any).jupyterapp.shell.currentWidget.model?.cells?.length,
    NB,
    { timeout: 40000 }
  );
  await expect.poll(() => barState(page), { timeout: 40000 }).toBe('recording');
  await openHistory(page, NB);
  await showPanel(page);
  {
    const hf9 = panelFrame(page);
    const caption = async () =>
      (await hf9.getByTestId(TEST_IDS.branchButton).innerText()).trim();
    await expect
      .poll(caption, { timeout: 15000 })
      .toBe('win ● ▾')
      .catch(async () =>
        diffs.push(
          `[B9] after a reload History opens on the wrong branch: caption "${await caption()}", expected "win ● ▾" (the notebook is on win)`
        )
      );
    // Viewing win itself: no switch is offered for the branch the notebook is on.
    const winId = await branchNamed('win');
    if (winId) {
      await showPanel(page);
      await selectBranch(page, request, eid, winId);
      await openBranchMenu(hf9);
      const switchOffered = await hf9
        .getByTestId(TEST_IDS.branchSwitch)
        .isVisible();
      await hf9.getByTestId(TEST_IDS.branchButton).click();
      if (switchOffered) {
        diffs.push(
          `[B9] after a reload "switch to this branch" is offered for win, the branch the notebook is on (caption "${await caption()}")`
        );
      }
    } else {
      diffs.push('[B9] no branch "win" in the outline');
    }
  }
  // Known and accepted: Plotly (bundled in the viewer) injects its stylesheet (`<style id="17ae9e…">`,
  // hash qQeY…) and an empty `plotly.js-style-global` element (hash 47DEQ…, the hash of ""); the CSP
  // blocks both on purpose and `plotly-base.css` ships the styles instead (decision 2026-12-03). Any
  // other blocked style or script is a failure.
  const ACCEPTED_CSP = [
    'sha256-47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU=',
    'sha256-qQeYoZUwF3kOWQ9+G9Nf8QOopCY5cstHKQt4rfhvjCA='
  ];
  diffs.push(
    ...cspErrors
      .filter(e => !ACCEPTED_CSP.some(h => e.includes(h)))
      .map(e => `[V7] ${e}`)
  );

  diffs.push(...(await verifyAll(request, eid, snaps)));
  console.log('WALKS ' + walks.join('; '));
  console.log('DIFFERENCES ' + JSON.stringify(diffs, null, 1));
  expect(diffs).toEqual([]);
});
