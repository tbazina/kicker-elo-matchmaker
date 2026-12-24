import { expect, test, type Page } from '@playwright/test';

const password = 'browser-test-password';

async function login(page: Page, name: string) {
  await page.locator('input[autocomplete="username"]').fill(name);
  await page.locator('input[autocomplete="current-password"]').fill(password);
  await page.getByRole('button', { name: 'Anmelden', exact: true }).click();
  await expect(page.getByRole('link', { name: 'Warteliste' })).toBeVisible();
}

function responseTo(page: Page, path: RegExp) {
  return page.waitForResponse((response) =>
    path.test(response.url()) && response.request().method() === 'POST');
}

async function manualScore(page: Page, mode: 'singles' | 'doubles', winner: 1 | 2) {
  await page.getByRole('button', { name: `Team ${winner} gewinnt` }).click();
  await page.getByLabel('Tore der Verliererseite').fill('2');
  const response = responseTo(page, /\/api\/matches$/);
  await page.getByRole('button', { name: 'Speichern', exact: true }).click();
  const scored = await response;
  expect(scored.status()).toBe(201);
  expect(await scored.json()).toMatchObject({ mode, winner_team: winner });
  expect(scored.request().postDataJSON().request_id).toMatch(/^[a-f0-9]{32}$/);
  await expect(page.getByRole('button', { name: 'Speichern', exact: true })).toBeDisabled();
}

test('office manual scoring over LAN HTTP and automatic queue in both modes', async ({ page }) => {
  await page.goto('http://office.test:4173');
  await login(page, 'Office admin');
  expect(await page.evaluate(() => window.isSecureContext)).toBe(false);

  for (let n = 1; n <= 4; n++) {
    await page.getByRole('button').filter({
      has: page.getByText(`Office player ${n}`, { exact: true }),
    }).click();
  }
  for (const width of [320, 390]) {
    await page.setViewportSize({ width, height: 800 });
    await manualScore(page, 'doubles', 1);
    await manualScore(page, 'doubles', 2);
    expect(await page.locator('main > div.overflow-y-auto').evaluate((element) => element.scrollWidth)).toBe(width);
  }
  await page.setViewportSize({ width: 667, height: 320 });
  await page.getByRole('button', { name: 'Einstellungen', exact: true }).click();
  const settings = page.getByRole('dialog');
  await expect(settings.getByRole('button', { name: 'Schließen' })).toBeVisible();
  for (let n = 0; n < 8; n++) {
    await page.keyboard.press('Tab');
    expect(await settings.evaluate((element) => element.contains(document.activeElement) ||
      document.activeElement === document.body)).toBe(true);
  }
  await page.getByRole('button', { name: '1v1', exact: true }).click();
  await page.getByRole('button', { name: 'Schließen', exact: true }).click();
  await page.setViewportSize({ width: 390, height: 844 });
  await manualScore(page, 'singles', 2);

  await page.getByRole('link', { name: 'Warteliste' }).click();
  for (let n = 1; n <= 4; n++) {
    await page.getByRole('button', { name: `+ Office player ${n}`, exact: true }).click();
  }
  for (const mode of ['singles', 'doubles']) {
    await page.getByLabel('Spielmodus').selectOption(mode);
    await page.getByRole('button', { name: 'Warteliste starten' }).click();
    await page.getByLabel('Tore Team 1').fill('5');
    await page.getByLabel('Tore Team 2').fill('3');
    if (mode === 'doubles') {
      await page.route(/\/api\/play$/, (route) => route.fulfill({ status: 503, json: { detail: 'Offline' } }));
      await expect(page.getByRole('alert')).toContainText('Verbindung unterbrochen', { timeout: 18000 });
      await expect(page.getByLabel('Tore Team 2')).toHaveValue('3');
      await page.unroute(/\/api\/play$/);
      await page.reload();
      await expect(page.getByLabel('Tore Team 1')).toHaveValue('5');
      await expect(page.getByLabel('Tore Team 2')).toHaveValue('3');
    }
    await page.getByRole('button', { name: 'Warteliste pausieren' }).click();
    await expect(page.getByRole('button', { name: 'Warteliste starten' })).toBeVisible();
    const response = responseTo(page, /\/api\/play\/assignments\/\d+\/result$/);
    await page.getByRole('button', { name: 'Ergebnis speichern' }).click();
    const scored = await response;
    expect(scored.status()).toBe(200);
    expect(await scored.json()).toMatchObject({ mode, team1_score: 5, team2_score: 3 });
    await expect(page.getByText('Frei', { exact: true })).toBeVisible();
  }
});

test('organizer scores and corrects a tournament result while another table plays', async ({ page, browser }) => {
  await page.goto('/');
  await login(page, 'Tournament admin');
  await page.getByRole('link', { name: 'Turniere' }).click();
  await page.getByLabel('Name', { exact: true }).fill('Browser Cup');
  for (let n = 1; n <= 8; n++) {
    await page.getByRole('checkbox', { name: `Tournament player ${n}`, exact: true }).check();
  }
  await page.getByRole('button', { name: 'Anlegen' }).click();
  await page.getByRole('button', { name: 'Starten' }).click();
  const table = page.getByRole('article').filter({
    has: page.getByRole('heading', { name: 'Table 1', exact: true }),
  });
  await expect(table.getByLabel('Tore Team 1')).toBeVisible();

  const memberContext = await browser.newContext({ baseURL: 'http://127.0.0.1:4173' });
  try {
    const member = await memberContext.newPage();
    await member.goto('/tournaments');
    await login(member, 'Tournament player 1');
    await member.getByRole('link', { name: 'Turniere' }).click();
    await expect(member.getByRole('heading', { name: 'Table 1', exact: true })).toBeVisible();
    await expect(member.getByRole('button', { name: 'Ergebnis speichern' })).toHaveCount(0);
    const board = await (await member.request.get('/api/play')).json() as {
      assignments: { id: number; table_name: string }[];
    };
    const game = board.assignments.find((assignment) => assignment.table_name === 'Table 1');
    expect(game).toBeDefined();
    const forbidden = await member.request.post(`/api/play/assignments/${game!.id}/result`, {
      data: { team1_score: 5, team2_score: 1 },
    });
    expect(forbidden.status()).toBe(403);
  } finally {
    await memberContext.close();
  }

  await table.getByLabel('Tore Team 1').fill('5');
  await table.getByLabel('Tore Team 2').fill('1');
  const posting = responseTo(page, /\/api\/play\/assignments\/\d+\/result$/);
  await table.getByRole('button', { name: 'Ergebnis speichern' }).click();
  expect((await posting).status()).toBe(200);
  const otherTable = page.getByRole('article').filter({
    has: page.getByRole('heading', { name: 'Table 2', exact: true }),
  });
  await expect(otherTable.getByLabel('Tore Team 1')).toBeVisible();
  await page.getByRole('link', { name: 'Ergebnisse' }).click();
  await page.getByRole('button', { name: 'Korrigieren' }).click();
  await page.getByLabel('Tore Team 2').fill('2');
  await page.getByLabel('Grund').fill('Correct the final score');
  const correction = responseTo(page, /\/api\/matches\/\d+\/corrections$/);
  await page.getByRole('button', { name: 'Speichern', exact: true }).click();
  const corrected = await correction;
  expect(corrected.status()).toBe(200);
  expect(await corrected.json()).toMatchObject({ team2_score: 2, version: 2 });
  await expect(page.getByRole('dialog')).toBeHidden();
});

function resultFile(name: string, player: string) {
  const match = {
    mode: 'singles', goals_to_win: 5, team1_score: 5, team2_score: 1,
    created_at: '2026-03-20T11:00:00Z',
    players: [
      { name: player, player_key: '1', team: 1, position: 'singles' },
      { name: 'Import opponent', player_key: '2', team: 2, position: 'singles' },
    ],
  };
  return {
    name, mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify({ version: 2, matches: [match] })),
  };
}

test('late import preview cannot replace the selected file', async ({ page }) => {
  await page.goto('/stats/games');
  await login(page, 'Import admin');
  await page.goto('/stats/games');
  await page.getByRole('button', { name: 'Import / Export', exact: true }).click();
  const input = page.getByLabel('Ergebnisdatei');

  let releaseFirst!: () => void;
  let firstRequested!: () => void;
  const gate = new Promise<void>((resolve) => { releaseFirst = resolve; });
  const firstInFlight = new Promise<void>((resolve) => { firstRequested = resolve; });
  await page.route('**/api/results/import/preview', async (route) => {
    const player = route.request().postDataJSON().matches[0].players[0].name;
    if (player === 'First import player') {
      firstRequested();
      await gate;
    }
    await route.continue();
  });
  try {
    await input.setInputFiles(resultFile('first.json', 'First import player'));
    await firstInFlight;
    await input.setInputFiles(resultFile('second.json', 'Second import player'));
    await expect(page.getByText('Second import player · Neu', { exact: true })).toBeVisible();
    const latePreview = page.waitForResponse((response) =>
      response.url().endsWith('/api/results/import/preview')
      && response.request().postDataJSON().matches[0].players[0].name === 'First import player');
    releaseFirst();
    await (await latePreview).finished();
    // Allow the browser to process the delayed JSON and any resulting render.
    await page.evaluate(() => new Promise((resolve) => {
      requestAnimationFrame(() => requestAnimationFrame(resolve));
    }));
    await expect(page.getByText('second.json · 1 Spiele', { exact: true })).toBeVisible();
    await expect(page.getByText('First import player · Neu', { exact: true })).toHaveCount(0);

    const posting = responseTo(page, /\/api\/results\/import$/);
    await page.getByRole('button', { name: 'Importieren', exact: true }).click();
    const imported = await posting;
    expect(imported.status()).toBe(200);
    expect(imported.request().postDataJSON().matches[0].players[0].name).toBe('Second import player');
    await expect(page.getByText('1 Spiele importiert.', { exact: true })).toBeVisible();
  } finally {
    releaseFirst();
  }
});

test('history distinguishes an unavailable server from empty results', async ({ page }) => {
  await page.goto('/login');
  await login(page, 'Office admin');
  await page.route(/\/api\/matches\?/, (route) =>
    route.fulfill({ status: 503, json: { detail: 'Unavailable' } }));
  await page.goto('/stats/games');
  await expect(page.getByRole('alert')).toContainText('Spiele konnten nicht geladen werden', {
    timeout: 15000,
  });
  await expect(page.getByText('Keine Spiele', { exact: true })).toHaveCount(0);
  await page.unroute(/\/api\/matches\?/);
  await page.getByRole('button', { name: 'Erneut versuchen' }).click();
  await expect(page.getByRole('alert')).toHaveCount(0);
});
