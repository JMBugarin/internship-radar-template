import { defineConfig, devices } from '@playwright/test';

const baseURL = 'https://localhost:8443';

export default defineConfig({
  testDir: 'e2e',
  workers: 1,
  fullyParallel: false,
  retries: 0,
  globalSetup: './e2e/global-setup.ts',
  use: { baseURL, ignoreHTTPSErrors: true, trace: 'retain-on-failure' },
  projects: [
    { name: 'phone', use: { ...devices['iPhone 13'], browserName: 'webkit', viewport: { width: 390, height: 844 } } },
    { name: 'desktop', use: { browserName: 'webkit', viewport: { width: 1280, height: 800 } } },
  ],
  webServer: {
    command: 'npm run local',
    url: baseURL,
    ignoreHTTPSErrors: true,
    reuseExistingServer: true,
    timeout: 60_000,
  },
});
