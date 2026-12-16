/**
 * Playwright config for ui-tests/run-galata.sh: it talks to a server the script
 * started (no webServer) and uses Playwright's installed Chromium.
 * Env: BLAYM_PORT, BLAYM_TOKEN (set by the script); BLAYM_CHROMIUM (optional: path to another Chromium executable).
 */
const path = require('path');
const baseConfig = require('@jupyterlab/galata/lib/playwright-config');

module.exports = {
  ...baseConfig,
  testDir: path.join(__dirname, 'tests'),
  testMatch: process.env.BLAYM_SPEC
    ? new RegExp(process.env.BLAYM_SPEC)
    : /(recording|branching)\.spec\.ts/,
  reporter: [['list']],
  workers: 1,
  retries: 0,
  outputDir: process.env.BLAYM_RESULTS || path.join(__dirname, 'test-results'),
  webServer: undefined,
  use: {
    ...baseConfig.use,
    baseURL: `http://127.0.0.1:${process.env.BLAYM_PORT}`,
    // no token header: the page signs in by cookie (open the Lab URL with ?token=), as a person's browser does;
    // the test's own API client keeps the header
    // a stuck click or fill fails within seconds and names its step, not at the 7-minute test timeout
    actionTimeout: 15000,
    trace: 'off',
    video: 'off',
    launchOptions: process.env.BLAYM_CHROMIUM
      ? { executablePath: process.env.BLAYM_CHROMIUM }
      : {}
  }
};
