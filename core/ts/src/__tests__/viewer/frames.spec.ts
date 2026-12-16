import {
  SETTLE_MS,
  createFrames,
  createSizeMemory,
  pendingChars,
  typeStep
} from '../../viewer/frames';

describe('quick and full frames', () => {
  it('settles after a pause, types the changed tail at the pace, skips ahead when behind and remembers sizes', () => {
    // Settle: release at once, or 180 ms after the last move.
    let due: (() => void) | undefined;
    const seen: boolean[] = [];
    const frames = createFrames({
      setTimeout: fn => {
        due = fn;
        return () => {
          due = undefined;
        };
      }
    });
    frames.subscribe(m => seen.push(m));
    frames.moving();
    frames.moving();
    expect(frames.isMoving()).toBe(true);
    due?.();
    expect(frames.isMoving()).toBe(false);
    frames.moving();
    frames.release();
    expect(seen).toEqual([true, false, true, false]);

    // Typing: common start and end stay; the old middle is deleted, then the new one typed.
    expect(SETTLE_MS).toBe(180);
    const from = 'a = f(old_arg)\nb';
    const to = 'a = f(new)\nb';
    // Middle: 'old_arg' (7) deleted, then 'new' (3) typed.
    expect(typeStep(from, to, 0)).toBe(from);
    expect(typeStep(from, to, 3)).toBe('a = f(old_)\nb');
    expect(typeStep(from, to, 8)).toBe('a = f(n)\nb');
    expect(typeStep(from, to, 99)).toBe(to);
    expect(pendingChars(from, to)).toBe(10);
    // Empty ends, and never half an emoji (the two share their first half).
    expect(typeStep('', 'ab', 1)).toBe('a');
    expect(typeStep('ab', '', 5)).toBe('');
    expect(typeStep('x\u{1F600}', 'x\u{1F601}', 3)).toBe('x');
    expect(typeStep('x\u{1F600}', 'x\u{1F601}', 4)).toBe('x\u{1F601}');
    frames.moving(true);
    expect(frames.isSlow()).toBe(true);
    frames.release();
    expect(frames.isSlow()).toBe(false);

    // A placeholder keeps the size last seen, else the kind's default.
    const sizes = createSizeMemory();
    expect(sizes.heightOf('h1', 'chart')).toBe(240);
    sizes.remember('h1', 313);
    expect(sizes.heightOf('h1', 'chart')).toBe(313);
  });
});
