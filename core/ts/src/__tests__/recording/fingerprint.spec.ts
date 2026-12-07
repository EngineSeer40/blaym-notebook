import { notebookFingerprint } from '../../recording/session';

declare const require: (name: string) => any;
declare const __dirname: string;
const { createHash } = require('crypto');
const { readFileSync } = require('fs');
const { join } = require('path');

interface Entry {
  name: string;
  notebook: { nbformat_minor: number; cells: { id?: string; source: string | string[] }[] };
  stable: boolean;
  fingerprint: unknown;
}

const FILE: string = join(__dirname, '..', '..', '..', '..', '..', 'fixtures', 'identity', 'fingerprints.json');
const sha256Hex = async (text: string): Promise<string> =>
  createHash('sha256').update(text, 'utf8').digest('hex');

describe('notebookFingerprint', () => {
  it('matches the shared fixture the Python rule is checked against', async () => {
    const entries: Entry[] = JSON.parse(readFileSync(FILE, 'utf8'));
    expect(entries.length).toBeGreaterThanOrEqual(7);
    for (const e of entries) {
      const cells = e.notebook.cells;
      const sources = cells.map(c => (Array.isArray(c.source) ? c.source.join('') : c.source));
      const ids = e.stable ? cells.map(c => c.id as string) : undefined;
      const got = await notebookFingerprint(sources, `4.${e.notebook.nbformat_minor}`, ids, sha256Hex);
      expect({ name: e.name, got }).toEqual({ name: e.name, got: e.fingerprint });
    }
  });
});
