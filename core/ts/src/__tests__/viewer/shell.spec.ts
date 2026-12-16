import { createShell } from '../../viewer/shell';
import type { PanelView } from '../../viewer/shell';
import { TEST_IDS } from '../../viewer/testids';

describe('To Present pill', () => {
  it('shows while looking back on every tab, hides at now with the present in view, and a click returns to now', () => {
    const root = document.createElement('div');
    document.body.append(root);
    const shell = createShell(root);
    const pill = root.querySelector<HTMLButtonElement>(
      `[data-testid="${TEST_IDS.backToNow}"]`
    )!;
    const onPresent = jest.fn();
    shell.onToPresent(onPresent);
    expect(pill.hidden).toBe(true);

    const views: PanelView[] = ['tree', 'changes', 'prompts'];
    shell.setLookingBack(true);
    for (const v of views) {
      shell.setView(v);
      expect(pill.hidden).toBe(false);
    }
    // At now: hidden unless the active tab's present is out of view (the tree reports it).
    shell.setLookingBack(false);
    shell.setView('tree');
    expect(pill.hidden).toBe(true);
    shell.setTreePresentOff(true);
    expect(pill.hidden).toBe(false);
    shell.setTreePresentOff(false);
    expect(pill.hidden).toBe(true);

    shell.setLookingBack(true);
    // Collapsed, the same pill stays reachable in the tab row's strip.
    shell.setCollapsed(true);
    expect(pill.hidden).toBe(false);
    expect(pill.closest('.bv-tab-actions')).not.toBeNull();
    pill.click();
    expect(onPresent).toHaveBeenCalledTimes(1);
    root.remove();
  });
});

describe('Left and Right arrows', () => {
  it('step through the tabs without wrapping and ignore keys typed in a field', () => {
    // jsdom has no layout: report every element as laid out.
    const offset = Object.getOwnPropertyDescriptor(
      HTMLElement.prototype,
      'offsetParent'
    );
    Object.defineProperty(HTMLElement.prototype, 'offsetParent', {
      configurable: true,
      get() {
        return document.body;
      }
    });
    const root = document.createElement('div');
    document.body.append(root);
    const shell = createShell(root);
    const seen: PanelView[] = [];
    shell.onViewChange(v => {
      seen.push(v);
      shell.setView(v);
    });
    shell.setView('tree');
    const press = (key: string, target: EventTarget = document.body) =>
      target.dispatchEvent(
        new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })
      );
    press('ArrowRight');
    press('ArrowRight');
    press('ArrowRight');
    expect(seen).toEqual(['changes', 'prompts']);
    press('ArrowLeft');
    expect(seen).toEqual(['changes', 'prompts', 'changes']);
    const input = document.createElement('input');
    root.append(input);
    press('ArrowRight', input);
    expect(seen).toHaveLength(3);
    root.remove();
    if (offset) {
      Object.defineProperty(HTMLElement.prototype, 'offsetParent', offset);
    }
  });
});
