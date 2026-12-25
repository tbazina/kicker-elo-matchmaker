// SPDX-FileCopyrightText: 2026 tbazina
// SPDX-License-Identifier: MIT

import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './e2e',
  use: {
    baseURL: 'http://127.0.0.1:4173',
    viewport: { width: 390, height: 844 },
    locale: 'fr-FR',
    launchOptions: {
      executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH,
      args: ['--host-resolver-rules=MAP office.test 127.0.0.1'],
    },
  },
  webServer: [
    {
      command: 'uv run --project ../backend --locked --python 3.12 python e2e/server.py',
      url: 'http://127.0.0.1:8000/api/config',
      gracefulShutdown: { signal: 'SIGTERM', timeout: 5000 },
    },
    {
      command: 'npm run preview -- --host 127.0.0.1 --port 4173 --strictPort',
      url: 'http://127.0.0.1:4173',
      env: { __VITE_ADDITIONAL_SERVER_ALLOWED_HOSTS: 'office.test' },
    },
  ],
});
