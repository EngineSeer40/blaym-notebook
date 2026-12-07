import type { JupyterFrontEnd } from '@jupyterlab/application';
import { showErrorMessage } from '@jupyterlab/apputils';
import type { ICommandPalette } from '@jupyterlab/apputils';
import { URLExt } from '@jupyterlab/coreutils';
import type { IMainMenu } from '@jupyterlab/mainmenu';
import { ServerConnection } from '@jupyterlab/services';
import type { OpenDemoResponse } from 'blaym-notebook-types';
import { ROUTE_BASE, routePath } from 'blaym-notebook-core';

export const OPEN_DEMO = 'blaym:open-demo';

const REFUSALS: Record<string, string> = {
  folder_not_empty:
    'A folder named blaym-demo already exists and is not empty. Rename or move it, then try again.',
  import_failed: 'The demo history could not be loaded.',
  not_supported_here: 'The demo is not available here.'
};

/** The "Open the Blaym demo" command: palette item and Help menu entry. */
export function addDemoCommand(
  app: JupyterFrontEnd,
  palette: ICommandPalette | null,
  mainMenu: IMainMenu | null,
  onCreated: (path: string) => void = () => undefined
): void {
  app.commands.addCommand(OPEN_DEMO, {
    label: 'Open the Blaym demo',
    execute: async () => {
      const settings = app.serviceManager.serverSettings;
      let result: OpenDemoResponse;
      try {
        const res = await ServerConnection.makeRequest(
          URLExt.join(settings.baseUrl, ROUTE_BASE, routePath('open_demo', {})),
          {
            method: 'POST',
            body: JSON.stringify({}),
            headers: { 'Content-Type': 'application/json' }
          },
          settings
        );
        if (!res.ok) {
          throw new Error(`open_demo answered ${res.status}`);
        }
        result = (await res.json()) as OpenDemoResponse;
      } catch {
        await showErrorMessage('Blaym demo', REFUSALS.import_failed);
        return;
      }
      if (result.status === 'opened') {
        if (result.created) {
          onCreated(result.path);
        }
        await app.commands.execute('docmanager:open', {
          path: result.path,
          factory: 'Notebook'
        });
        return;
      }
      await showErrorMessage(
        'Blaym demo',
        REFUSALS[result.reason] ?? REFUSALS.import_failed
      );
    }
  });
  palette?.addItem({ command: OPEN_DEMO, category: 'Blaym' });
  mainMenu?.helpMenu.addGroup([{ command: OPEN_DEMO }], 30);
}
