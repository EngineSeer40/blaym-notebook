import { chooserRows } from '../../viewer/bind';

const candidate = (
  notebookId: string,
  lastPath: string | null,
  held: boolean
) => ({
  notebookId,
  lastPath,
  exists: true,
  held,
  lastActiveMs: null,
  eventCount: 3
});

describe('bind history rows', () => {
  it('offers a held history as Duplicate and a free one as Bind, labelled by file name or short id', () => {
    const rows = chooserRows([
      candidate('aaaaaaaa-1111', 'work/a.ipynb', true),
      candidate('bbbbbbbb-2222', null, false)
    ] as never);
    expect(rows.map(r => [r.label, r.action, r.date, r.eventCount])).toEqual([
      ['a.ipynb', 'duplicate', 'unknown', 3],
      ['bbbbbbbb', 'bind', 'unknown', 3]
    ]);
  });
});
