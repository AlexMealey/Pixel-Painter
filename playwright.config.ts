import { defineConfig, devices } from '@playwright/test';

const SERVER = 'http://localhost:8090';

export default defineConfig({
  testDir: 'e2e',
  timeout: 30_000,
  fullyParallel: true,
  reporter: [['list']],
  use: { baseURL: 'http://localhost:4173', trace: 'retain-on-failure', viewport: { width: 1400, height: 900 } },
  projects: [
    // the offline/guest app on a static host (no API behind it)
    { name: 'chromium', testIgnore: 'server/**', use: { ...devices['Desktop Chrome'], viewport: { width: 1400, height: 900 } } },
    // the full app served by the real server
    { name: 'server', testMatch: 'server/**/*.spec.ts', use: { ...devices['Desktop Chrome'], viewport: { width: 1400, height: 900 }, baseURL: SERVER } },
  ],
  // started in order: the first builds the web app the server then serves
  webServer: [
    {
      command: 'npm run build -w @pp/web && npm run preview -w @pp/web -- --port 4173 --strictPort',
      url: 'http://localhost:4173',
      reuseExistingServer: true,
      timeout: 180_000,
    },
    {
      command: 'npm run build -w @pp/server && node e2e/server/start.mjs',
      url: SERVER + '/api/health',
      reuseExistingServer: false,
      timeout: 120_000,
      env: { PORT: '8090', PUBLIC_ORIGIN: SERVER, SETUP_TOKEN: 'e2e-setup-token', BREACH_CHECK: 'off', AUTH_RATE_LIMIT: '1000', RATE_LIMIT: '10000', // every test comes from one address
        PEPPER: 'e2e-pepper-not-secret-0123456789abcdef' },
    },
  ],
});
