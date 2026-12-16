// Scenario `authors`: three light author checks in a real JupyterLab, recording on (from live checks):
//   1. a step made only of Backspace key presses is marked `person`;
//   2. "run and insert below" notes the new cell as added by the person;
//   3. an AI command (a test command registered in the page under the id of Jupyter AI's
//      set-cell-content) that opens a CLOSED recorded notebook and sets a cell is recorded as an
//      `ai` `cell_source_changed`.
// Needs the server of ui-tests/run-galata.sh. Run it with
//   BLAYM_SPEC=authors ui-tests/run-galata.sh
import { expect, test } from '@jupyterlab/galata';
import * as fs from 'fs';
import * as path from 'path';
import { TEST_IDS } from '../../../core/ts/src/viewer/testids';
import {
  active,
  allEvents,
  API,
  apiRequest,
  barState,
  closeNb,
  cmd,
  openInPage,
  openNb,
  ROOT,
  sel,
  writeNb
} from './helpers';
import type { Any } from './helpers';

const NB = 'auth.ipynb';
const CLOSED = 'closed.ipynb';
const AI_CODE = 'ai_wrote = 42';

test.use({
  kernels: null,
  sessions: null,
  autoGoto: false,
  waitForApplication: async ({}, use) => {
    await use(async () => undefined);
  }
});

test('author checks', async ({ page: galata, baseURL, playwright }) => {
  test.setTimeout(180000);
  const request = await apiRequest(playwright, baseURL!);
  const page: Any = (galata as Any).page;
  page.on('dialog', d => void d.accept());
  const diffs: string[] = [];

  writeNb(NB, ['abc def', 'x = 1']);
  // nbformat 4.5 with explicit cell ids: the AI names a cell of a notebook it has not opened
  fs.writeFileSync(
    path.join(ROOT, CLOSED),
    JSON.stringify({
      cells: [
        {
          cell_type: 'code',
          id: 'cellaaa1',
          metadata: {},
          source: 'old = 1',
          execution_count: null,
          outputs: []
        },
        {
          cell_type: 'code',
          id: 'cellbbb2',
          metadata: {},
          source: 'keep = 2',
          execution_count: null,
          outputs: []
        }
      ],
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
    })
  );

  const registers: Any[] = [];
  page.on('response', async r => {
    if (r.url().includes(`${API}/notebooks/register`) && r.ok()) {
      registers.push(await r.json().catch(() => undefined));
    }
  });
  const recordOn = async (): Promise<string> => {
    const before = registers.length;
    await expect.poll(() => barState(page), { timeout: 20000 }).toBe('off');
    await page.locator(sel(TEST_IDS.statusToggle)).first().click();
    await expect
      .poll(() => barState(page), { timeout: 20000 })
      .toBe('recording');
    await expect
      .poll(() => registers.length, { timeout: 10000 })
      .toBeGreaterThan(before);
    return registers[registers.length - 1].explorationId;
  };
  const check = async (name: string, f: () => Promise<void>) => {
    try {
      await f();
      console.log(`CHECK ${name}: ok`);
    } catch (e) {
      diffs.push(`[${name}] ${String(e).split('\n').slice(0, 6).join(' | ')}`);
    }
  };

  // ---- 1 and 2 on a notebook the person edits
  await openNb(page, baseURL!, NB);
  const eid = await recordOn();
  const events = () => allEvents(request, eid);

  // 1: only Backspace keys, from "abc def" to "abc "
  await page
    .locator('.jp-Notebook .jp-Cell')
    .nth(0)
    .locator('.cm-content')
    .click();
  await page.keyboard.press('Control+End');
  await page.waitForTimeout(1500);
  for (let i = 0; i < 3; i++) {
    await page.keyboard.press('Backspace');
    await page.waitForTimeout(60);
  }
  await check('backspace-only step is person', async () => {
    await expect
      .poll(
        async () =>
          (await events()).some(
            e => e.type === 'cell_source_changed' && e.payload.code === 'abc '
          ),
        {
          timeout: 20000,
          message: 'no cell_source_changed with code "abc " was stored'
        }
      )
      .toBe(true);
    const step = (await events()).find(
      e => e.type === 'cell_source_changed' && e.payload.code === 'abc '
    );
    expect(step.authorHint, 'author of the Backspace-only step').toBe('person');
  });

  // 2: run and insert below on cell 1
  await active(page, 1);
  await cmd(page, 'notebook:run-cell-and-insert-below');
  await check('run and insert below marks the new cell person', async () => {
    await expect
      .poll(
        async () =>
          (await events()).filter(e => e.type === 'cell_inserted').length,
        {
          timeout: 20000,
          message: 'no cell_inserted for the new cell'
        }
      )
      .toBeGreaterThan(0);
    await page.waitForTimeout(2500);
    const all = await events();
    const added = all.filter(
      e => e.type === 'author_noted' && e.payload.action === 'added'
    );
    expect(
      added.map(e => [e.authorHint, e.payload.cellId ?? null]),
      'author_noted "added" events (a person-added cell needs one)'
    ).toContainEqual(['person', expect.anything()]);
    const inserted = all.filter(e => e.type === 'cell_inserted').pop();
    expect(
      added.some(
        e =>
          e.authorHint === 'person' &&
          e.payload.cellId === inserted.payload.cellId
      ),
      'the added note names the inserted cell'
    ).toBe(true);
  });

  // ---- 3: the AI sets a cell of a closed recorded notebook
  await closeNb(page, NB);
  await openInPage(page, CLOSED);
  const eid2 = await recordOn();
  await closeNb(page, CLOSED);
  await page.evaluate(() => {
    const app = (window as Any).jupyterapp;
    app.commands.addCommand('jupyterlab-ai-commands:set-cell-content', {
      execute: async (a: Any) => {
        await app.commands.execute('docmanager:open', { path: a.notebookPath });
        for (let i = 0; i < 400; i++) {
          const w = [...app.shell.widgets('main')].find(
            (x: Any) => x.context?.path === a.notebookPath
          ) as Any;
          const cells = w?.model?.sharedModel?.cells;
          const c = cells?.find((x: Any) => x.getId() === a.cellId);
          if (c) {
            c.setSource(a.content);
            return true;
          }
          await new Promise(r => setTimeout(r, 10));
        }
        return false;
      }
    });
  });
  const set = await page.evaluate(
    (args: Any) =>
      (window as Any).jupyterapp.commands.execute(
        'jupyterlab-ai-commands:set-cell-content',
        args
      ),
    {
      notebookPath: CLOSED,
      cellId: 'cellaaa1',
      content: AI_CODE,
      showDiff: false
    }
  );
  console.log(`AI command set the cell: ${set}`);
  await check(
    'AI set-cell-content on a closed notebook is recorded as ai',
    async () => {
      const find = async () =>
        (await allEvents(request, eid2)).find(
          e => e.type === 'cell_source_changed' && e.payload.code === AI_CODE
        );
      await expect
        .poll(async () => !!(await find()), {
          timeout: 20000,
          message: `no cell_source_changed with code "${AI_CODE}" was stored (the change is only in the start snapshot)`
        })
        .toBe(true);
      expect((await find()).authorHint, 'author of the AI edit').toBe('ai');
    }
  );

  if (diffs.length) {
    for (const [name, id] of [
      [NB, eid],
      [CLOSED, eid2]
    ]) {
      for (const e of await allEvents(request, id)) {
        console.log(
          `EV ${name} ${e.tick} ${e.type} ${e.authorHint ?? ''} ${JSON.stringify(e.payload ?? {}).slice(0, 140)}`
        );
      }
    }
  }
  console.log('DIFFERENCES ' + JSON.stringify(diffs, null, 1));
  expect(diffs).toEqual([]);
});
