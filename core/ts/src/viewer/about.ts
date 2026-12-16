import type { ServiceInfo } from 'blaym-notebook-types';

/** The version and Go kernel state, worded once for the viewer header and the toolbar pill. */
export interface AboutLabel {
  text: string;
  tooltip: string;
}

const GO_SUFFIX = {
  on: ' · Go',
  off: '',
  linux_only: ' · Go: Linux only'
} as const;

const GO_TOOLTIP = {
  on: 'on',
  off: 'not installed',
  linux_only: 'Linux only; the default recorder is used'
} as const;

/** `null` when the service did not say its version (nothing is shown then). */
export function aboutLabel(
  info: Pick<ServiceInfo, 'version' | 'goKernel'>
): AboutLabel | null {
  if (!info.version) {
    return null;
  }
  const go = info.goKernel ?? 'off';
  return {
    text: `v${info.version}${GO_SUFFIX[go]}`,
    tooltip: `Blaym ${info.version}. Go kernel: ${GO_TOOLTIP[go]}`
  };
}
