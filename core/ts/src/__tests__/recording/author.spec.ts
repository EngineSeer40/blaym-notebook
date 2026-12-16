import {
  AuthorContent,
  AuthorMarker,
  AuthorSignal,
  RecorderSession
} from '../../recording';
import {
  FakeNotebook,
  FakeTime,
  FakeTransport,
  Harness,
  POLICY,
  SeqIds,
  settle
} from './generate';

function make() {
  let cb: ((s: AuthorSignal) => void) | undefined;
  const h = new Harness(undefined, {
    marker: hh =>
      new AuthorMarker({
        signals: { onSignal: f => ((cb = f), () => undefined) },
        clock: hh.time,
        expect: (id, content, mark) => hh.grouper.expect(id, content, mark)
      })
  });
  const signal = (
    kind: 'ai' | 'person',
    atMs: number,
    cellId?: string,
    confidence: 'known' | 'guess' = 'known'
  ) => cb!({ kind, confidence, atMs, cellId });
  return { h, signal };
}

async function type(h: Harness, id: string, code: string) {
  h.nb.list.find(c => c.id === id)!.source = code;
  await h.change();
}

describe('AuthorMarker', () => {
  test('no signal: unknown, with no confidence field', async () => {
    const { h } = make();
    const id = h.nb.insert(0, 'code', '');
    await h.snapshot();
    await type(h, id, 'a');
    await h.finish();
    const e = h.events[h.events.length - 1] as any;
    expect(e.authorHint).toBe('unknown');
    expect('authorConfidence' in e).toBe(false);
  });

  test('a person signal that overlaps the change marks it person/known, on either side within the window', async () => {
    for (const offset of [-250, -100, 0, 100, 250]) {
      const { h, signal } = make();
      const id = h.nb.insert(0, 'code', '');
      await h.snapshot();
      await type(h, id, 'typed');
      signal('person', h.time.nowMs() + offset, id);
      await h.finish();
      const e = h.events[h.events.length - 1] as any;
      expect({ offset, hint: e.authorHint, conf: e.authorConfidence }).toEqual({
        offset,
        hint: 'person',
        conf: 'known'
      });
    }
  });

  test('a known signal wins over a guess in the same window; an AI signal without content marks nothing', async () => {
    const { h, signal } = make();
    const id = h.nb.insert(0, 'code', '');
    await h.snapshot();
    const t = h.time.nowMs();
    signal('person', t, id, 'guess');
    signal('person', t, id, 'known');
    expect(h.marker!.mark(id, t, t)).toEqual({
      hint: 'person',
      confidence: 'known'
    });
    signal('person', t + 5000, id, 'known');
    expect(h.marker!.mark(id, t + 5000, t + 5000)).toEqual({
      hint: 'person',
      confidence: 'known'
    });
    expect(h.marker!.mark(id, t + 2000, t + 2000)).toEqual({ hint: 'unknown' });
    signal('ai', t + 9000, id);
    expect(h.marker!.mark(id, t + 9000, t + 9000)).toEqual({
      hint: 'unknown'
    });
  });
});

/**
 * A recording session fed person signals the way an editor adapter sends
 * them: one per typing input, at most one per 200 ms per cell, carrying the
 * editor's cell id. Keys that send no input event are edits only.
 */
async function typingSession(stable: boolean) {
  const nb = new FakeNotebook();
  nb.cellIdsStable = stable;
  const time = new FakeTime();
  const transport = new FakeTransport() as FakeTransport & { tip: any };
  if (!stable) {
    transport.tip = () =>
      Promise.resolve([{ cellId: 'T1', type: 'code', code: '' }]);
  }
  let cb: ((s: AuthorSignal) => void) | undefined;
  const session = new RecorderSession(nb, {
    transport,
    clock: time,
    scheduler: time,
    ids: new SeqIds('s'),
    policy: POLICY,
    editor: 'unknown',
    path: () => 'a.ipynb',
    signals: { onSignal: f => ((cb = f), () => undefined) }
  });
  nb.list = [{ id: 'e1', type: 'code', source: '', metadata: {}, outputs: [] }];
  if (!stable) {
    session.resetIdentity();
  }
  session.setFingerprint({
    nbformat: stable ? '4.5' : '4.4',
    sourceHash: 'h'
  } as any);
  await session.register();
  await session.start('nb1');
  time.advance(1000);
  await settle();
  const sent = transport.requests.length;
  let lastSignal: number | undefined;
  /** One key `ms` after the previous: `beforeinput` (if any), then the edit. */
  const key = async (ms: number, code: string, input: boolean) => {
    time.advance(ms);
    await settle();
    const now = time.nowMs();
    if (input && (lastSignal === undefined || now - lastSignal >= 200)) {
      lastSignal = now;
      cb!({ kind: 'person', confidence: 'known', atMs: now, cellId: 'e1' });
    }
    nb.list[0].source = code;
    session.process();
    await settle();
  };
  const steps = async () => {
    time.advance(2000);
    await settle();
    return transport.requests
      .slice(sent)
      .reduce((all: any[], r) => all.concat(r.events), [])
      .filter((e: any) => e.type === 'cell_source_changed');
  };
  /** A signal for the cell `ms` after the previous key, with no edit (an AI command and what it wrote). */
  const signal = async (
    ms: number,
    kind: 'ai' | 'person',
    content?: AuthorContent
  ) => {
    time.advance(ms);
    cb!({
      kind,
      confidence: 'known',
      atMs: time.nowMs(),
      cellId: 'e1',
      content
    });
    await settle();
  };
  /** A signal carrying an action (and a cell, by its editor id), sent as is. */
  const act = async (s: AuthorSignal) => {
    cb!(s);
    time.advance(10);
    await settle();
  };
  const notes = () =>
    transport.requests
      .slice(sent)
      .reduce((all: any[], r) => all.concat(r.events), [])
      .filter((e: any) => e.type === 'author_noted');
  return { session, key, signal, steps, act, notes };
}

describe('a person typing in an editor is recorded as the person', () => {
  test('a burst of typing within one pause, including keys that send no input event, is one step marked person, known', async () => {
    const { session, key, steps } = await typingSession(true);
    // "x = 12" a key per 100 ms (signals at the 1st, 3rd and 5th key), Enter
    // with no signal 300 ms later, then "y" 400 ms after that: no gap reaches
    // the 800 ms pause, and the Enter is over 250 ms from every signal
    let code = '';
    for (const ch of 'x = 12') {
      code += ch;
      await key(100, code, true);
    }
    await key(300, code + '\n', false);
    await key(400, code + '\ny', true);
    const out = await steps();
    expect(
      out.map((e: any) => [e.payload.code, e.authorHint, e.authorConfidence])
    ).toEqual([['x = 12\ny', 'person', 'known']]);
    session.close();
  });

  test('without stable cell ids, typed steps are marked person, known', async () => {
    const { session, key, steps } = await typingSession(false);
    let code = '';
    for (const ch of 'y = 2') {
      code += ch;
      await key(100, code, true);
    }
    const out = await steps();
    expect(out.length).toBeGreaterThan(0);
    // the step carries the Blaym id, not the editor's
    expect(out[0].payload.cellId).toBe('T1');
    expect(out[out.length - 1].payload.code).toBe('y = 2');
    expect(
      out.map((e: any) => [e.payload.code, e.authorHint, e.authorConfidence])
    ).toEqual(out.map((e: any) => [e.payload.code, 'person', 'known']));
    session.close();
  });
});

describe('an AI edit in an editor is recorded as the AI, matched by what it wrote', () => {
  test('a typed comment, the accepted suggestion reported after it lands, and typing after it are person, ai and person steps', async () => {
    const { session, key, signal, steps } = await typingSession(true);
    let code = '';
    for (const ch of '# load data') {
      code += ch;
      await key(100, code, true);
    }
    // the accepted suggestion lands as one edit; the editor reports it, with the text it inserted, after it
    const accepted = code + '\ndf = load()';
    await key(150, accepted, false);
    await signal(5, 'ai', { inserted: '\ndf = load()' });
    // the person resumes typing 300 ms later, inside the grouper's pause
    code = accepted + '\n';
    await key(300, code, true);
    for (const ch of 'df.head()') {
      code += ch;
      await key(100, code, true);
    }
    const out = await steps();
    expect(
      out.map((e: any) => [e.payload.code, e.authorHint, e.authorConfidence])
    ).toEqual([
      ['# load data', 'person', 'known'],
      [accepted, 'ai', 'known'],
      [code, 'person', 'known']
    ]);
    session.close();
  });

  test('AI tool edits reported before they land (in an idle cell or an open step) and after are matched by content; a person edit at the same timing stays person', async () => {
    const { session, key, signal, steps } = await typingSession(true);
    let code = '';
    for (const ch of 'x = 1') {
      code += ch;
      await key(100, code, true);
    }
    // the AI says what it will write in a cell nobody is typing in, then the edit lands
    await signal(900, 'ai', { code: 'x = 1\ny = 2' });
    await key(5, 'x = 1\ny = 2', false);
    await key(100, 'x = 1\ny = 2\n', true);
    // while the person's step is open, the AI says two things it will write, then both land
    const a = 'x = 1\ny = 2\nv = 0';
    const b = a + '\nu = 9';
    await signal(100, 'ai', { code: a });
    await signal(0, 'ai', { code: b });
    await key(5, a, false);
    await key(5, b, false);
    // the AI's edit lands, then the AI reports the text it inserted
    await key(100, b + '\nz = 3', false);
    await signal(5, 'ai', { inserted: '\nz = 3' });
    // a person edit with an AI signal at the same timing, for other content
    await key(100, b + '\nz = 3\n#', true);
    await signal(5, 'ai', { inserted: 'w = 4' });
    const out = await steps();
    expect(
      out.map((e: any) => [e.payload.code, e.authorHint, e.authorConfidence])
    ).toEqual([
      ['x = 1', 'person', 'known'],
      ['x = 1\ny = 2', 'ai', 'known'],
      ['x = 1\ny = 2\n', 'person', 'known'],
      [a, 'ai', 'known'],
      [b, 'ai', 'known'],
      [b + '\nz = 3', 'ai', 'known'],
      [b + '\nz = 3\n#', 'person', 'known']
    ]);
    session.close();
  });
});

describe('what the AI did to a cell is recorded as a note', () => {
  test('an AI action is an author_noted event with the cell Blaym id, ai/known; a person action is noted person/known and a person typing signal records none', async () => {
    const { session, act, notes } = await typingSession(false);
    const at = (n: number) => ({ confidence: 'known' as const, atMs: n });
    await act({
      kind: 'ai',
      ...at(1100),
      cellId: 'e1',
      action: { kind: 'ran' }
    });
    await act({
      kind: 'ai',
      ...at(1200),
      action: { kind: 'added', code: 'y = 2' }
    });
    await act({ kind: 'person', ...at(1300), cellId: 'e1' });
    await act({
      kind: 'person',
      ...at(1400),
      cellId: 'e1',
      action: { kind: 'removed' }
    });
    expect(
      notes().map((e: any) => [
        e.payload,
        e.links?.cellId,
        e.authorHint,
        e.authorConfidence
      ])
    ).toEqual([
      [{ action: 'ran', cellId: 'T1' }, 'T1', 'ai', 'known'],
      [{ action: 'added', code: 'y = 2' }, undefined, 'ai', 'known'],
      [{ action: 'removed', cellId: 'T1' }, 'T1', 'person', 'known']
    ]);
    session.close();
  });
});
