import metadataPolicy from './recording/metadata-policy.json';

export * from './recording';
export * from './navigation';
export { metadataPolicy };
export * from './shared/routes';
export * from './shared/schedule';
export {
  DIFF_TOKENS,
  JP_VARIABLES,
  KIND_TOKENS,
  THEME_TOKENS
} from './viewer/tokens';
export type { ThemeToken } from './viewer/tokens';
export * from './logo';
export { TEST_IDS } from './viewer/testids';
export { aboutLabel } from './viewer/about';
export type { AboutLabel } from './viewer/about';
