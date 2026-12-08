import { defineConfig, devices } from '@playwright/test';

// Requires the real isolated local service. This suite never mocks its endpoints.
export default defineConfig({
  testDir: './tests', testMatch: '**/phoenix-local-native.spec.ts',
  timeout: 120_000, expect: { timeout: 30_000 }, workers: 1,
  reporter: 'list',
  use: { baseURL: 'http://127.0.0.1:5173', trace: 'retain-on-failure' },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 1000 } } }],
});
