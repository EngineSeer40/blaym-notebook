/**
 * The viewer's token tables: the data only (no DOM). Every `--bv-*` token has a
 * source in each host (JupyterLab `--jp-*`, VS Code `--vscode-*`) and a light
 * and a dark fallback; the dark fallback follows the landing page tokens
 * (`docs/design/2026-11-27-landing-tokens.css`). With `theme.ts`, the only place
 * with literal colours. The JupyterLab host reads `JP_VARIABLES` to know which
 * `--jp-*` values to send in a `blaym:theme` message.
 */
export interface ThemeToken {
  token: string;
  jp: string;
  vscode: string | null;
  light: string;
  dark: string;
}

export const THEME_TOKENS: readonly ThemeToken[] = [
  {
    token: '--bv-bg',
    jp: '--jp-layout-color0',
    vscode: '--vscode-editor-background',
    light: 'hsl(200 11% 98%)',
    dark: 'hsl(200 11% 9%)'
  },
  {
    token: '--bv-shade',
    jp: '--jp-layout-color1',
    vscode: '--vscode-sideBar-background',
    light: 'hsl(200 11% 94%)',
    dark: 'hsl(200 11% 11%)'
  },
  {
    token: '--bv-card',
    jp: '--jp-layout-color1',
    vscode: '--vscode-sideBar-background',
    light: 'hsl(0 0% 100%)',
    dark: 'hsl(200 11% 14%)'
  },
  {
    token: '--bv-border',
    jp: '--jp-border-color1',
    vscode: '--vscode-panel-border',
    light: 'hsl(200 9% 78%)',
    dark: 'hsl(200 9% 27%)'
  },
  {
    token: '--bv-fg',
    jp: '--jp-ui-font-color1',
    vscode: '--vscode-foreground',
    light: 'hsl(200 15% 12%)',
    dark: 'hsl(190 15% 97%)'
  },
  {
    token: '--bv-muted',
    jp: '--jp-ui-font-color2',
    vscode: '--vscode-descriptionForeground',
    light: 'hsl(200 10% 36%)',
    dark: 'hsl(199 9% 74%)'
  },
  {
    token: '--bv-primary',
    jp: '--jp-brand-color1',
    vscode: '--vscode-focusBorder',
    light: 'hsl(172 100% 22%)',
    dark: 'hsl(172 100% 50%)'
  },
  {
    token: '--bv-ai',
    jp: '--jp-accent-color1',
    vscode: '--vscode-charts-purple',
    light: '#7a2fc4',
    dark: '#b86afa'
  },
  {
    token: '--bv-danger',
    jp: '--jp-error-color1',
    vscode: '--vscode-errorForeground',
    light: 'hsl(345 87% 38%)',
    dark: 'hsl(345 87% 53%)'
  },
  {
    token: '--bv-warn',
    jp: '--jp-warn-color1',
    vscode: '--vscode-editorWarning-foreground',
    light: 'hsl(30 90% 27%)',
    dark: 'hsl(38 92% 60%)'
  },
  {
    token: '--bv-font-mono',
    jp: '--jp-code-font-family',
    vscode: '--vscode-editor-font-family',
    light: "ui-monospace, 'SFMono-Regular', Menlo, monospace",
    dark: "ui-monospace, 'SFMono-Regular', Menlo, monospace"
  },
  {
    token: '--bv-font-ui',
    jp: '--jp-ui-font-family',
    vscode: '--vscode-font-family',
    light: 'system-ui, -apple-system, sans-serif',
    dark: 'system-ui, -apple-system, sans-serif'
  },
  {
    token: '--bv-font-size',
    jp: '--jp-ui-font-size1',
    vscode: '--vscode-font-size',
    light: '13px',
    dark: '13px'
  }
];

/**
 * The colour family of each kind of step (`icons.ts` reads these). They have
 * no host source: a host theme does not say what a "run" colour is.
 */
export const KIND_TOKENS: readonly {
  token: string;
  light: string;
  dark: string;
}[] = [
  { token: '--bv-kind-run', light: '#2563c9', dark: '#5b9bff' },
  { token: '--bv-kind-struct', light: '#1f8049', dark: '#4cc380' },
  { token: '--bv-kind-chart', light: '#b86500', dark: '#ffa51f' },
  { token: '--bv-kind-table', light: '#0b7f72', dark: '#2fd0bd' },
  { token: '--bv-kind-restart', light: '#8d5524', dark: '#d19a66' },
  { token: '--bv-kind-outside', light: '#c2185b', dark: '#f06292' },
  { token: '--bv-kind-branch', light: '#455a64', dark: '#90a4ae' }
];

/**
 * The colours of the diff overlay: a cell or line added, removed or changed.
 * Also used by the change bars of the version rows. No host source.
 */
export const DIFF_TOKENS: readonly {
  token: string;
  light: string;
  dark: string;
}[] = [
  { token: '--bv-added', light: '#1f8049', dark: '#4cc380' },
  { token: '--bv-removed', light: '#c62a47', dark: '#f0647f' },
  { token: '--bv-changed', light: '#2563c9', dark: '#5b9bff' }
];

/**
 * The tree's two colours: every lane and connector is one grey; only the
 * selected branch is the highlight blue. No host source.
 */
export const TREE_TOKENS: readonly {
  token: string;
  light: string;
  dark: string;
}[] = [
  { token: '--bv-lane', light: '#9a9fa6', dark: '#626970' },
  { token: '--bv-highlight', light: '#4a86a8', dark: '#6aa9cc' }
];

/**
 * The viewer's own shapes: the same in every host, so a host's square corners
 * never reach the viewer. No host source. Spacing has none yet either.
 */
export const SHAPE_TOKENS: readonly {
  token: string;
  light: string;
  dark: string;
}[] = [
  { token: '--bv-radius', light: '0.6rem', dark: '0.6rem' },
  { token: '--bv-radius-sm', light: '4px', dark: '4px' }
];

/** The `--jp-*` names a JupyterLab host sends in `blaym:theme`. */
export const JP_VARIABLES: readonly string[] = THEME_TOKENS.map(t => t.jp);

/**
 * Each named highlight colour (the `accent=` setting) as `[light, dark]` hsl
 * values, hue near the name. Every value reaches WCAG contrast of at least
 * 4.5:1 as text on the side panel (`--bv-shade` fallback: light
 * `hsl(200 11% 94%)`, dark `hsl(200 11% 11%)`), as close to the pure hue as
 * that allows; the ratio sits beside each value. `cyan` is the default.
 */
const ACCENTS: Readonly<Record<string, readonly [string, string]>> = {
  cyan: ['hsl(172 100% 24%)', 'hsl(172 100% 50%)'], // 4.59, 13.21
  magenta: ['hsl(300 100% 38%)', 'hsl(300 100% 50%)'], // 4.53, 5.41
  yellow: ['hsl(46 100% 26%)', 'hsl(55 100% 50%)'], // 4.75, 13.73 (light nudged to amber)
  red: ['hsl(0 100% 43%)', 'hsl(0 100% 58%)'], // 4.58, 4.52
  green: ['hsl(125 100% 25%)', 'hsl(125 100% 50%)'], // 4.53, 12.37
  blue: ['hsl(215 100% 47%)', 'hsl(215 100% 58%)'], // 4.52, 4.63
  orange: ['hsl(20 100% 38%)', 'hsl(28 100% 50%)'] // 4.56 (light deeper orange-red), 6.38
};

/**
 * The colour for the `--bv-accent` token from the `accent=` address parameter:
 * the named colour's value for the theme; `system` gives null (use the host's
 * `--bv-primary`); missing or unknown gives cyan.
 */
export function highlightOf(param: string | null, dark: boolean): string | null {
  if (param === 'system') {
    return null;
  }
  return (ACCENTS[param ?? ''] ?? ACCENTS.cyan)[dark ? 1 : 0];
}
