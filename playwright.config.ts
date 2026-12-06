import { defineConfig } from '@playwright/test';

const electronSpecs = [
  '**/*-desktop.spec.ts',
  '**/desktop.spec.ts',
  '**/budget.spec.ts',
  '**/character-import-trust.spec.ts',
  '**/custom-partners.spec.ts',
  '**/daily-news-windows-wake.spec.ts',
  '**/safe-writeback.spec.ts',
];

const selectedProjects: string[] = [];
for (let i = 0; i < process.argv.length; i += 1) {
  const arg = process.argv[i];
  if (arg === '--project' || arg === '-p') {
    if (process.argv[i + 1]) selectedProjects.push(process.argv[++i]);
  } else if (arg.startsWith('--project=')) {
    selectedProjects.push(arg.slice('--project='.length));
  }
}
const electronOnly =
  selectedProjects.length > 0 && selectedProjects.every((name) => name === 'electron');

export default defineConfig({
  testDir: './tests/e2e',
  timeout: 60_000,
  expect: { timeout: 15_000 },
  retries: process.env.CI ? 1 : 0,
  workers: process.env.CI ? 1 : 2,
  use: {
    screenshot: 'only-on-failure',
    trace: 'retain-on-failure',
  },
  projects: [
    {
      name: 'browser',
      testIgnore: electronSpecs,
      workers: process.env.CI ? 1 : 2,
      use: {
        channel: 'msedge',
        baseURL: 'http://127.0.0.1:5173',
      },
    },
    {
      name: 'electron',
      testMatch: electronSpecs,
      workers: 1,
    },
  ],
  ...(electronOnly
    ? {}
    : {
        webServer: {
          command: 'node node_modules/vite/bin/vite.js --host 127.0.0.1',
          url: 'http://127.0.0.1:5173',
          reuseExistingServer: !process.env.CI,
          timeout: 30_000,
          env: {
            ...process.env,
            VITE_ASTRISLE_SYNTHETIC_DEFAULT: '1',
          },
        },
      }),
});
