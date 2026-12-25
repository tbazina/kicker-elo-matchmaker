// SPDX-FileCopyrightText: 2026 tbazina
// SPDX-License-Identifier: MIT

import { expect, test, type Page } from '@playwright/test';

const password = 'browser-test-password';

async function login(page: Page, name: string) {
  await page.locator('input[autocomplete="username"]').fill(name);
  await page.locator('input[autocomplete="current-password"]').fill(password);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page.getByRole('link', { name: 'Queue' })).toBeVisible();
}

function responseTo(page: Page, path: RegExp) {
  return page.waitForResponse((response) =>
    path.test(response.url()) && response.request().method() === 'POST');
}

async function manualScore(page: Page, mode: 'singles' | 'doubles', winner: 1 | 2) {
  await page.getByRole('button', { name: `Team ${winner} wins` }).click();
  await page.getByLabel('Goals scored by the losing team').fill('2');
  const response = responseTo(page, /\/api\/matches$/);
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  const scored = await response;
  expect(scored.status()).toBe(201);
  expect(await scored.json()).toMatchObject({ mode, winner_team: winner });
  expect(scored.request().postDataJSON().request_id).toMatch(/^[a-f0-9]{32}$/);
  await expect(page.getByRole('button', { name: 'Save', exact: true })).toBeDisabled();
}

test('office manual scoring over LAN HTTP and automatic queue in both modes', async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(window, 'SpeechSynthesisUtterance', {
      value: class { constructor(public text: string) {} },
    });
    speechSynthesis.getVoices = () => [{ lang: 'en-GB' } as SpeechSynthesisVoice];
    speechSynthesis.speak = (utterance) => {
      document.documentElement.dataset.announcement = `${utterance.lang}: ${utterance.text}`;
    };
  });
  await page.goto('http://office.test:4173');
  await login(page, 'Office admin');
  expect(await page.evaluate(() => window.isSecureContext)).toBe(false);

  for (let n = 1; n <= 4; n++) {
    await page.getByRole('button').filter({
      has: page.getByText(`Office player ${n}`, { exact: true }),
    }).click();
  }
  expect(await page.evaluate(async () => (await (await fetch('/api/matches')).json()).total)).toBe(0);
  await page.getByRole('button', { name: 'Read line-up aloud' }).click();
  await expect(page.locator('html')).toHaveAttribute('data-announcement', /^en-GB: .* versus /);
  for (const width of [320, 390]) {
    await page.setViewportSize({ width, height: 800 });
    await manualScore(page, 'doubles', 1);
    await manualScore(page, 'doubles', 2);
    expect(await page.locator('main > div.overflow-y-auto').evaluate((element) => element.scrollWidth)).toBe(width);
  }
  await page.setViewportSize({ width: 667, height: 320 });
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  const settings = page.getByRole('dialog');
  await expect(settings.getByRole('button', { name: 'Close' })).toBeVisible();
  for (let n = 0; n < 8; n++) {
    await page.keyboard.press('Tab');
    expect(await settings.evaluate((element) => element.contains(document.activeElement) ||
      document.activeElement === document.body)).toBe(true);
  }
  await page.getByRole('button', { name: '1v1', exact: true }).click();
  await page.getByRole('button', { name: 'Close', exact: true }).click();
  await page.setViewportSize({ width: 390, height: 844 });
  await manualScore(page, 'singles', 2);

  await page.getByRole('link', { name: 'Queue' }).click();
  for (let n = 1; n <= 4; n++) {
    await page.getByRole('button', { name: `+ Office player ${n}`, exact: true }).click();
  }
  for (const mode of ['singles', 'doubles']) {
    await page.getByLabel('Game mode').selectOption(mode);
    await page.getByRole('button', { name: 'Start queue' }).click();
    await page.getByLabel('Team 1 goals').fill('5');
    await page.getByLabel('Team 2 goals').fill('3');
    if (mode === 'doubles') {
      await page.route(/\/api\/play$/, (route) => route.fulfill({ status: 503, json: { detail: 'Offline' } }));
      await expect(page.getByRole('alert')).toContainText('Connection interrupted', { timeout: 18000 });
      await expect(page.getByLabel('Team 2 goals')).toHaveValue('3');
      await page.unroute(/\/api\/play$/);
      await page.reload();
      await expect(page.getByLabel('Team 1 goals')).toHaveValue('5');
      await expect(page.getByLabel('Team 2 goals')).toHaveValue('3');
    }
    await page.getByRole('button', { name: 'Pause queue' }).click();
    await expect(page.getByRole('button', { name: 'Start queue' })).toBeVisible();
    if (mode === 'doubles') {
      await page.route(/\/api\/users$/, (route) => route.fulfill({ status: 503 }));
      await page.reload();
      await expect(page.getByRole('article').getByText(/Office player/)).toHaveCount(4);
      await expect(page.getByText('Could not load the player list.')).toBeVisible({ timeout: 15000 });
    }
    const response = responseTo(page, /\/api\/play\/assignments\/\d+\/result$/);
    await page.getByRole('button', { name: 'Save result' }).click();
    const scored = await response;
    expect(scored.status()).toBe(200);
    expect(await scored.json()).toMatchObject({ mode, team1_score: 5, team2_score: 3 });
    await expect(page.getByText('Free', { exact: true })).toBeVisible();
  }
});

test('organizer scores and corrects a tournament result while another table plays', async ({ page, browser }) => {
  await page.goto('/');
  await login(page, 'Tournament admin');
  await page.getByRole('link', { name: 'Tournaments' }).click();
  await page.getByRole('button', { name: 'New tournament' }).click();
  await expect(page.getByLabel('Name', { exact: true })).toBeFocused();
  await page.getByLabel('Name', { exact: true }).fill('Browser Cup ' + 'Championship'.repeat(7));
  for (let n = 1; n <= 8; n++) {
    await page.getByRole('checkbox', { name: `Tournament player ${n}`, exact: true }).check();
  }
  await page.getByRole('button', { name: 'Create' }).click();
  await page.getByRole('button', { name: 'Start', exact: true }).click();
  await page.getByRole('button', { name: 'Draw next games' }).click();
  const table = page.getByRole('article').filter({
    has: page.getByRole('heading', { name: 'Table 1', exact: true }),
  });
  await expect(table.getByLabel('Team 1 goals')).toBeVisible();

  const memberContext = await browser.newContext({ baseURL: 'http://127.0.0.1:4173' });
  try {
    const member = await memberContext.newPage();
    await member.goto('/tournaments');
    await login(member, 'Tournament player 1');
    await member.getByRole('link', { name: 'Tournaments' }).click();
    await expect(member.getByRole('heading', { name: 'Table 1', exact: true })).toBeVisible();
    await expect(member.getByRole('button', { name: 'Save result' })).toHaveCount(0);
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

  await table.getByLabel('Team 1 goals').fill('5');
  await table.getByLabel('Team 2 goals').fill('1');
  await page.route(/\/api\/users$/, (route) => route.fulfill({ status: 503 }));
  const boardPath = /\/api\/play$/;
  await page.route(boardPath, async (route) => {
    const response = await route.fetch();
    const board = await response.json();
    const first = board.assignments.find((game: { table_name: string }) => game.table_name === 'Table 1');
    delete board.assignment_player_names[first.players[0].user_id];
    await route.fulfill({ response, json: board });
  });
  await page.reload();
  await expect(table.getByText('Could not confirm the line-up.')).toBeVisible();
  await expect(table.getByRole('button', { name: 'Save result' })).toBeDisabled();
  await expect(table.getByLabel('Team 2 goals')).toHaveValue('1');
  const second = page.getByRole('article').filter({ has: page.getByRole('heading', { name: 'Table 2', exact: true }) });
  await expect(second.getByText(/Tournament player/)).toHaveCount(4);
  await second.getByLabel('Team 1 goals').fill('5');
  await second.getByLabel('Team 2 goals').fill('2');
  await expect(second.getByRole('button', { name: 'Save result' })).toBeEnabled();
  await page.unroute(boardPath);
  await table.getByRole('button', { name: 'Try again' }).click();
  await expect(table.getByText(/Tournament player/)).toHaveCount(4);
  await expect(table.getByLabel('Team 2 goals')).toHaveValue('1');
  const posting = responseTo(page, /\/api\/play\/assignments\/\d+\/result$/);
  await table.getByRole('button', { name: 'Save result' }).click();
  expect((await posting).status()).toBe(200);
  const otherTable = page.getByRole('article').filter({
    has: page.getByRole('heading', { name: 'Table 2', exact: true }),
  });
  await expect(otherTable.getByLabel('Team 1 goals')).toBeVisible();
  await page.unroute(/\/api\/users$/);
  await page.getByRole('link', { name: 'Results' }).click();
  const team = page.getByRole('group', { name: 'Team 1, winner' });
  const firstProfile = team.getByRole('link', { name: /Tournament player/ }).first();
  await expect(firstProfile).toBeVisible();
  const longName = 'Tournament player ' + 'LongName'.repeat(12);
  const profilePath = await firstProfile.getAttribute('href');
  const playerId = profilePath!.split('/').pop();
  expect((await page.request.patch(`/api/users/${playerId}`, { data: { name: longName } })).ok()).toBe(true);
  await page.reload();
  await expect(team.getByText(longName, { exact: true })).toBeVisible();
  for (const width of [320, 390, 430, 1280]) {
    await page.setViewportSize({ width, height: 800 });
    const scroller = page.locator('main > div.overflow-y-auto');
    expect(await scroller.evaluate((el) => el.scrollWidth)).toBe(width >= 768 ? 768 : width);
    await expect(team.getByText('+', { exact: false }).first()).toBeVisible();
    await expect(page.getByRole('button', { name: 'Correct' })).toBeInViewport();
  }
  await firstProfile.click();
  await expect(page).toHaveURL(/\/stats\/users\/\d+/);
  await page.goBack();
  await page.getByRole('button', { name: 'Correct' }).click();
  await page.getByLabel('Team 2 goals').fill('2');
  await page.getByLabel('Reason').fill('Correct the final score');
  const correction = responseTo(page, /\/api\/matches\/\d+\/corrections$/);
  await page.getByRole('button', { name: 'Save', exact: true }).click();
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
  const input = page.getByLabel('Results file');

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
    await expect(page.getByText('Second import player · New', { exact: true })).toBeVisible();
    const latePreview = page.waitForResponse((response) =>
      response.url().endsWith('/api/results/import/preview')
      && response.request().postDataJSON().matches[0].players[0].name === 'First import player');
    releaseFirst();
    await (await latePreview).finished();
    // Allow the browser to process the delayed JSON and any resulting render.
    await page.evaluate(() => new Promise((resolve) => {
      requestAnimationFrame(() => requestAnimationFrame(resolve));
    }));
    await expect(page.getByText('second.json · 1 game', { exact: true })).toBeVisible();
    await expect(page.getByText('First import player · New', { exact: true })).toHaveCount(0);

    const posting = responseTo(page, /\/api\/results\/import$/);
    await page.getByRole('button', { name: 'Import', exact: true }).click();
    const imported = await posting;
    expect(imported.status()).toBe(200);
    expect(imported.request().postDataJSON().matches[0].players[0].name).toBe('Second import player');
    await expect(page.getByText('1 game imported.', { exact: true })).toBeVisible();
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
  await expect(page.getByRole('alert')).toContainText('Could not load games', {
    timeout: 15000,
  });
  await expect(page.getByText('No games', { exact: true })).toHaveCount(0);
  await page.unroute(/\/api\/matches\?/);
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(page.getByRole('alert')).toHaveCount(0);
});

test('British English controls on a differently configured device', async ({ page }) => {
  await page.goto('/login');
  await login(page, 'Office admin');
  await expect(page.locator('html')).toHaveAttribute('lang', 'en-GB');
  await page.goto('/stats/games');
  await page.getByLabel('From', { exact: true }).fill('31/02/2026');
  await page.getByRole('button', { name: 'Filter', exact: true }).click();
  await expect(page.getByRole('alert')).toHaveText('Enter a valid date in DD/MM/YYYY format.');
  await page.getByLabel('From', { exact: true }).fill('20/03/2026');
  await page.getByRole('button', { name: 'Filter', exact: true }).click();
  await expect(page).toHaveURL(/after=2026-03-20/);
  const created = await page.request.post('/api/users', { data: { name: 'Setup test player' } });
  expect(created.status()).toBe(201);
  const setup = new URL((await created.json()).password_set_url);
  await page.goto(setup.pathname + setup.search);
  await expect(page.getByRole('heading', { name: 'Set your password' })).toBeVisible();
  await page.getByPlaceholder('New password').fill('new-browser-password');
  await page.getByRole('button', { name: 'Save password' }).click();
  await expect(page.getByText('Password saved.', { exact: true })).toBeVisible();
});

test.describe('history date and URL filters', () => {
  test.use({ timezoneId: 'Europe/London' });

  test('preserves filters through navigation and rejects invalid date links', async ({ page }) => {
    await page.goto('/stats/games');
    await login(page, 'Office admin');
    const users = await (await page.request.get('/api/users')).json();
    const player = users.find((user: { name: string }) => user.name === 'Office player 1');
    await page.goto(`/stats/games?event_id=1&page=2&mode=doubles&user_id=${player.id}&table=Table+1&after=2026-03-29&before=2026-03-30`);
    await expect(page.getByRole('combobox', { name: 'Player', exact: true })).toHaveValue(String(player.id));
    await expect(page.getByLabel('From', { exact: true })).toHaveValue('29/03/2026');
    await page.getByRole('combobox', { name: 'Table', exact: true }).selectOption('');
    const filtered = page.waitForRequest((request) => {
      const url = new URL(request.url());
      return url.pathname === '/api/matches' && !url.searchParams.has('event_id')
        && url.searchParams.get('table') === 'Table 1';
    });
    await page.getByRole('link', { name: 'All Tournaments' }).click();
    const query = new URL((await filtered).url()).searchParams;
    expect(Object.fromEntries(query)).toMatchObject({
      user_id: String(player.id), mode: 'doubles', offset: '0',
      after: '2026-03-29T00:00:00.000Z', before: '2026-03-29T23:00:00.000Z',
    });
    await expect(page.getByRole('combobox', { name: 'Table', exact: true })).toHaveValue('');
    await page.goBack();
    await expect(page.getByRole('link', { name: 'All Tournaments' })).toBeVisible();
    await page.goForward();
    await expect(page.getByRole('link', { name: 'All Tournaments' })).toBeHidden();
    await page.getByLabel('Before', { exact: true }).fill('29/03/2026');
    await page.getByRole('button', { name: 'Filter', exact: true }).click();
    await expect(page.getByRole('alert')).toHaveText('Before must be later than From.');

    let requested = false;
    await page.route(/\/api\/matches\?/, (route) => {
      requested = true;
      return route.continue();
    });
    await page.goto('/stats/games?after=2026-02-31&table=Table+1&page=2');
    await expect(page.getByRole('alert')).toContainText('Invalid date filter');
    expect(requested).toBe(false);
    await page.getByRole('button', { name: 'Clear dates' }).click();
    await expect(page).toHaveURL(/games\?table=Table\+1$/);
    await expect(page.getByLabel('From', { exact: true })).toHaveValue('');
    await expect.poll(() => requested).toBe(true);
  });
});

test('line-up text and keyboard focus are readable in both themes', async ({ page }) => {
  await page.goto('/');
  await login(page, 'Office admin');
  const player = page.getByRole('button').filter({ has: page.getByText('Office player 1', { exact: true }) });
  await player.click();
  const selected = player.filter({ hasText: 'In line-up' });
  const state = selected.getByText('In line-up', { exact: true });
  const initials = selected.getByText('O1', { exact: true });
  const role = page.getByText('Attacker', { exact: true }).first();

  for (const theme of ['Light', 'Dark']) {
    await page.getByRole('button', { name: 'Settings', exact: true }).click();
    const settings = page.getByRole('dialog');
    await settings.getByRole('button', { name: theme, exact: true }).click();
    await settings.getByRole('button', { name: 'Close', exact: true }).click();
    for (const label of [initials, state, role]) {
      await expect(label).toBeVisible();
      await expect.poll(() => label.evaluate((element) => {
        const channels = (color: string) => color.match(/[\d.]+/g)!.map(Number);
        const luminance = (rgb: number[]) => rgb.slice(0, 3).reduce((sum, channel, index) => {
          const s = channel / 255;
          return sum + [0.2126, 0.7152, 0.0722][index] *
            (s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4);
        }, 0);
        const layers: number[][] = [];
        for (let node: Element | null = element; node; node = node.parentElement) {
          const style = getComputedStyle(node);
          if (Number(style.opacity) < 1) return 0;
          layers.push(channels(style.backgroundColor));
          if ((layers.at(-1)![3] ?? 1) === 1) break;
        }
        const background = layers.reverse().reduce((under, [r, g, b, alpha = 1]) =>
          [r, g, b].map((c, i) => c * alpha + under[i] * (1 - alpha)), [255, 255, 255]);
        const values = [luminance(channels(getComputedStyle(element).color)), luminance(background)];
        return (Math.max(...values) + 0.05) / (Math.min(...values) + 0.05);
      }), { message: `${theme} theme: ${await label.textContent()}` }).toBeGreaterThanOrEqual(4.5);
    }
    await selected.focus();
    await page.keyboard.press('Tab');
    const focused = page.locator(':focus-visible');
    await expect(focused).toHaveCSS('outline-style', 'solid');
    await expect(focused).toHaveCSS('outline-width', '2px');
  }
});

test('manual scoring recovers a lost response and keeps inactive players in history', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 800 });
  await page.goto('/');
  await login(page, 'Recovery admin');
  const users = await (await page.request.get('/api/users')).json();
  const ids = [1, 2].map(n => users.find((u: { name: string }) => u.name === `Recovery player ${n}`).id);
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('button', { name: '1v1', exact: true }).click();
  await page.getByRole('button', { name: 'Close', exact: true }).click();
  for (const n of [1, 2]) {
    await page.getByRole('button').filter({ has: page.getByText(`Recovery player ${n}`, { exact: true }) }).click();
  }

  await page.getByRole('button', { name: 'Team 1 wins', exact: true }).click();
  await page.getByLabel('Goals scored by the losing team').fill('2');
  const statusPath = /\/api\/matches\/manual-status$/;
  await page.route(statusPath, (route) => route.fulfill({ status: 503 }));
  await expect(page.getByRole('alert')).toContainText('Could not verify table availability');
  await expect(page.getByRole('button', { name: 'Save', exact: true })).toBeDisabled();
  await expect(page.getByLabel('Goals scored by the losing team')).toHaveValue('2');
  await page.unroute(statusPath);
  await page.getByRole('button', { name: 'Try again', exact: true }).click();

  const matchPath = /\/api\/matches$/;
  let requestId: string | undefined;
  await page.route(matchPath, async (route) => {
    const saved = await route.fetch();
    expect(saved.status()).toBe(201);
    requestId = route.request().postDataJSON().request_id;
    await route.abort();
  });
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Score awaiting confirmation' })).toBeVisible();
  expect(await (await page.request.get('/api/matches')).json()).toMatchObject({ total: 1 });
  await page.unroute(matchPath);
  await page.getByRole('link', { name: 'Stats' }).click();
  await page.getByRole('link', { name: 'Game', exact: true }).click();
  await expect(page.getByRole('region', { name: 'Unconfirmed result' })).toContainText('Recovery player 1');
  await page.getByRole('link', { name: 'Admin', exact: true }).click();
  await page.getByRole('combobox').selectOption({ label: 'Shared' });
  await page.getByRole('link', { name: 'Game', exact: true }).click();
  await expect(page.getByRole('region', { name: 'Unconfirmed result' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Back to my organisation' }).click();
  await expect(page.getByRole('region', { name: 'Unconfirmed result' })).toBeVisible();

  await page.request.post('/api/auth/logout');
  await page.goto('/login');
  await login(page, 'Shared admin');
  await expect(page.getByRole('region', { name: 'Unconfirmed result' })).toHaveCount(0);
  await page.request.post('/api/auth/logout');
  await page.goto('/login');
  await login(page, 'Recovery admin');
  await page.reload();
  await expect(page.getByRole('region', { name: 'Unconfirmed result' })).toContainText('Final score 5 : 2');
  const retryResponse = responseTo(page, matchPath);
  await page.getByRole('button', { name: 'Retry save' }).click();
  expect((await retryResponse).request().postDataJSON().request_id).toBe(requestId);
  await expect(page.getByText('Result saved.', { exact: true })).toBeVisible();
  const history = await (await page.request.get('/api/matches')).json();
  expect(history.total).toBe(1);
  const rating = (await (await page.request.get('/api/users')).json()).find((u: { id: number }) => u.id === ids[0]);
  expect(rating.games_singles).toBe(1);
  await manualScore(page, 'singles', 1);
  expect(await (await page.request.get('/api/matches')).json()).toMatchObject({ total: 2 });
  expect((await page.request.delete(`/api/users/${ids[0]}`)).status()).toBe(204);

  await page.getByRole('button', { name: /^History/ }).click();
  const session = page.getByRole('dialog', { name: 'This session' });
  await expect(session.getByText('Recovery player 1 · Inactive').first()).toBeVisible();
  await page.goto('/stats/games');
  const team = page.getByRole('group', { name: 'Team 1, winner' }).first();
  await expect(team.getByText('Recovery player 1 · Inactive')).toBeVisible();
  await expect(team.getByRole('img', { name: 'singles' })).toBeVisible();
  await expect(team.getByText(/^\+\d+$/)).toBeVisible();
  await expect(page.getByRole('combobox', { name: 'Player' }).locator('option', { hasText: 'Recovery player 1' })).toHaveCount(0);
});

test('shared-table conflicts are visible and long tournament labels fit the scoring screen', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 800 });
  await page.goto('/');
  await login(page, 'Shared admin');
  const users = await (await page.request.get('/api/users')).json() as { id: number; name: string }[];
  const ids = users.filter(u => /^Shared player [2-8]$/.test(u.name)).map(u => u.id);

  for (const n of [2, 3, 4, 5]) {
    await page.getByRole('button').filter({ has: page.getByText(`Shared player ${n}`, { exact: true }) }).click();
  }
  await page.getByRole('button', { name: 'Team 1 wins', exact: true }).click();
  await page.getByLabel('Goals scored by the losing team').fill('2');
  const manualPath = /\/api\/matches$/;
  await page.route(manualPath, async (route) => {
    for (const id of ids.slice(0, 2)) {
      expect((await page.request.put(`/api/play/office/players/${id}?present=true`)).ok()).toBe(true);
    }
    expect((await page.request.put('/api/play/office', { data: { enabled: true, mode: 'singles' } })).ok()).toBe(true);
    await route.continue();
  });
  const blocked = responseTo(page, manualPath);
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  expect((await blocked).status()).toBe(409);
  await page.unroute(manualPath);
  await expect(page.getByRole('status').filter({ hasText: 'Finish the assigned game on the office table first.' })).toBeVisible();
  await expect(page.getByLabel('Goals scored by the losing team')).toHaveValue('2');
  await expect(page.getByRole('button', { name: 'Save', exact: true })).toBeDisabled();

  const longTable = 'ChampionshipTable'.repeat(4);
  const event = await page.request.post('/api/play/events', { data: {
    name: 'Quarterfinals'.repeat(7), dispatch_mode: 'immediate', player_ids: ids.slice(2, 6), tables: ['Table 1', longTable], goals: 5, target: 3,
  } });
  expect(event.status()).toBe(201);
  expect((await page.request.post(`/api/play/events/${(await event.json()).id}/start`)).ok()).toBe(true);
  await page.getByRole('link', { name: 'Tournaments' }).click();
  const officeCard = page.getByRole('article').filter({ has: page.getByRole('heading', { name: 'Table 1', exact: true }) });
  await expect(officeCard.getByText('Occupied by the office queue')).toBeVisible();
  const tableCard = page.getByRole('article').filter({ has: page.getByRole('heading', { name: longTable, exact: true }) });
  await tableCard.getByLabel('Team 1 goals').fill('5');
  await tableCard.getByLabel('Team 2 goals').fill('3');
  await expect(tableCard.getByRole('button', { name: 'Save result' })).toBeEnabled();
  for (const width of [320, 390, 430, 1280]) {
    await page.setViewportSize({ width, height: 800 });
    const scroller = page.locator('main > div');
    expect(await scroller.evaluate(el => el.scrollWidth - el.clientWidth)).toBe(0);
  }
  const scored = responseTo(page, /\/api\/play\/assignments\/\d+\/result$/);
  await tableCard.getByRole('button', { name: 'Save result' }).click();
  expect((await scored).status()).toBe(200);
});

test('organisation switches preserve the assigned score and role swaps', async ({ page }) => {
  await page.goto('/');
  await login(page, 'North admin');
  const organisations = await (await page.request.get('/api/organizations')).json() as { id: number; name: string }[];
  const north = organisations.find(org => org.name === 'North')!;
  const south = organisations.find(org => org.name === 'South')!;
  for (const { id, name } of [north, south]) {
    const users = await (await page.request.get(`/api/users?org_id=${id}`)).json() as { id: number; name: string }[];
    for (const player of users.filter(user => user.name.startsWith(`${name} player`)).slice(0, 4)) {
      expect((await page.request.put(`/api/play/office/players/${player.id}?org_id=${id}&present=true`)).ok()).toBe(true);
    }
    const queueData = { enabled: true, mode: 'doubles' };
    expect((await page.request.put(`/api/play/office?org_id=${id}`, { data: queueData })).ok()).toBe(true);
  }

  const queue = page.getByRole('link', { name: 'Queue', exact: true });
  const card = page.getByRole('article');
  await queue.click();
  await expect(card.getByText(/North player/)).toHaveCount(4);
  await card.getByLabel('Team 1 goals').fill('5');
  await card.getByLabel('Team 2 goals').fill('2');
  await card.getByRole('checkbox', { name: 'Swap positions' }).first().check();

  await page.getByRole('link', { name: 'Admin', exact: true }).click();
  await page.getByRole('combobox').selectOption({ label: 'South' });
  await queue.click();
  await expect(card.getByText(/South player/)).toHaveCount(4);
  await card.getByLabel('Team 2 goals').fill('1');

  let release = () => {};
  const waitForBoard = new Promise<void>((resolve) => { release = resolve; });
  const boardPath = /\/api\/play$/;
  await page.route(boardPath, async (route) => {
    await waitForBoard;
    await route.continue();
  });
  const fresh = page.waitForResponse(response => boardPath.test(response.url()) && response.ok());
  await page.getByRole('button', { name: 'Back to my organisation' }).click();
  await expect(card.getByText(/South player/)).toHaveCount(0);
  await expect(card.getByLabel('Team 2 goals')).toHaveValue('2');
  release();
  await fresh;
  await page.unroute(boardPath);
  await expect(card.getByText(/North player/)).toHaveCount(4);
  await expect(card.getByLabel('Team 1 goals')).toHaveValue('5');
  await expect(card.getByRole('checkbox', { name: 'Swap positions' }).first()).toBeChecked();
  await page.getByRole('button', { name: 'Pause queue' }).click();
  const saved = responseTo(page, /\/api\/play\/assignments\/\d+\/result$/);
  await card.getByRole('button', { name: 'Save result' }).click();
  expect((await saved).ok()).toBe(true);
  await expect(card.getByText('Free', { exact: true })).toBeVisible();

  await page.getByRole('link', { name: 'Admin', exact: true }).click();
  await page.getByRole('combobox').selectOption({ label: 'South' });
  await queue.click();
  await expect(card.getByLabel('Team 2 goals')).toHaveValue('1');
  await page.getByRole('button', { name: 'Pause queue' }).click();
  await card.getByRole('button', { name: 'Cancel game' }).click();
  await page.getByRole('button', { name: 'Confirm cancellation' }).click();
  await expect(card.getByText('Free', { exact: true })).toBeVisible();
  expect(await page.evaluate(() => Object.keys(sessionStorage).filter(key => key.startsWith('kicker:score:')))).toEqual([]);
});

test('manual line-ups stay separate and an unavailable player clears only their slot', async ({ page }) => {
  await page.goto('/');
  await login(page, 'Lineup admin');
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('button', { name: '1v1', exact: true }).click();
  await page.getByRole('button', { name: 'Close', exact: true }).click();

  const pick = (name: string) => page.getByRole('button')
    .filter({ has: page.getByText(name, { exact: true }) }).click();
  const lineup = page.getByRole('region', { name: 'Line-up' });
  const admin = page.getByRole('link', { name: 'Admin', exact: true });
  const game = page.getByRole('link', { name: 'Game', exact: true });
  await pick('Lineup player 1');
  await pick('Lineup player 2');
  await admin.click();
  await page.getByRole('combobox').selectOption({ label: 'Visitors' });
  await game.click();
  await expect(lineup.getByText('Lineup player 1', { exact: true })).toHaveCount(0);
  await pick('Visitors player 1');
  await page.getByRole('button', { name: 'Back to my organisation' }).click();
  await expect(lineup.getByText('Lineup player 1', { exact: true })).toBeVisible();
  await expect(lineup.getByText('Lineup player 2', { exact: true })).toBeVisible();
  await expect(lineup.getByText('Visitors player 1', { exact: true })).toHaveCount(0);

  const players = await (await page.request.get('/api/users')).json() as { id: number; name: string }[];
  const removed = players.find(player => player.name === 'Lineup player 1')!;
  await page.getByRole('link', { name: 'Stats', exact: true }).click();
  await page.route(/\/api\/users$/, (route) => route.fulfill({ status: 503 }));
  expect((await page.request.delete(`/api/users/${removed.id}`)).status()).toBe(204);
  await game.click();
  await expect(page.getByText('Could not verify the player list.')).toBeVisible({ timeout: 15000 });
  await expect(page.getByRole('button', { name: 'Save', exact: true })).toBeDisabled();
  await expect(lineup.getByText('Lineup player 1', { exact: true })).toBeVisible();
  await page.unroute(/\/api\/users$/);
  await page.getByRole('button', { name: 'Try again', exact: true }).click();
  await expect(page.getByText('A selected player is no longer active.', { exact: false })).toBeVisible();
  await expect(lineup.getByText('Lineup player 1', { exact: true })).toHaveCount(0);
  await expect(lineup.getByText('Lineup player 2', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Save', exact: true })).toBeDisabled();
  await admin.click();
  await page.getByRole('combobox').selectOption({ label: 'Visitors' });
  await game.click();
  await expect(lineup.getByText('Visitors player 1', { exact: true })).toBeVisible();
});

test('a late successful save settles the Game page after navigation', async ({ page }) => {
  await page.goto('/');
  await login(page, 'Visitors admin');
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('button', { name: '1v1', exact: true }).click();
  await page.getByRole('button', { name: 'Close', exact: true }).click();
  for (const n of [1, 2]) {
    await page.getByRole('button').filter({ has: page.getByText(`Visitors player ${n}`, { exact: true }) }).click();
  }
  await page.getByRole('button', { name: 'Team 1 wins', exact: true }).click();
  await page.getByLabel('Goals scored by the losing team').fill('2');
  const before = await (await page.request.get('/api/matches')).json();
  let deliver = () => {};
  const hold = new Promise<void>((resolve) => { deliver = resolve; });
  let committed = () => {};
  const written = new Promise<void>((resolve) => { committed = resolve; });
  let posts = 0;
  await page.route(/\/api\/matches$/, async (route) => {
    posts++;
    const response = await route.fetch();
    expect(response.status()).toBe(201);
    committed();
    await hold;
    await route.fulfill({ response });
  });

  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await written;
  await page.getByRole('link', { name: 'Stats', exact: true }).click();
  await page.getByRole('link', { name: 'Game', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Saving result …' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Retry save' })).toBeDisabled();
  deliver();
  await expect(page.getByText('Result saved.', { exact: true })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Unconfirmed result' })).toHaveCount(0);
  expect(posts).toBe(1);
  expect(await (await page.request.get('/api/matches')).json()).toMatchObject({ total: before.total + 1 });
  expect((await (await page.request.get('/api/users')).json()).find((u: { name: string }) =>
    u.name === 'Visitors player 1').games_singles).toBe(1);
});

test('manual scoring waits for a goal target and a retry keeps the original target', async ({ page }) => {
  await page.goto('/admin/users');
  await login(page, 'Targets admin');
  expect((await page.request.put('/api/settings', { data: { default_goals_to_win: 7 } })).ok()).toBe(true);
  let deliverSettings = () => {};
  const waitForSettings = new Promise<void>((resolve) => { deliverSettings = resolve; });
  const settingsPath = /\/api\/settings$/;
  await page.route(settingsPath, async (route) => {
    await waitForSettings;
    await route.continue();
  });
  await page.getByRole('link', { name: 'Game', exact: true }).click();
  await expect(page.getByText('Loading the organisation’s goal target …')).toBeVisible();
  for (const n of [1, 2, 3, 4]) {
    await page.getByRole('button').filter({ has: page.getByText(`Targets player ${n}`, { exact: true }) }).click();
  }
  await expect(page.getByRole('button', { name: 'Save', exact: true })).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Team 1 wins', exact: true })).toBeDisabled();
  deliverSettings();
  await expect(page.getByText('First to 7 goals', { exact: true })).toBeVisible();
  await page.unroute(settingsPath);

  const matchPath = /\/api\/matches$/;
  let requestId: string | undefined;
  await page.route(matchPath, async (route) => {
    const saved = await route.fetch();
    expect(saved.status()).toBe(201);
    requestId = route.request().postDataJSON().request_id;
    await route.abort();
  });
  await page.getByRole('button', { name: 'Team 1 wins', exact: true }).click();
  await page.getByLabel('Goals scored by the losing team').fill('2');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Score awaiting confirmation' })).toBeVisible();
  await page.unroute(matchPath);
  expect((await page.request.put('/api/settings', { data: { default_goals_to_win: 9 } })).ok()).toBe(true);
  await page.reload();
  await expect(page.getByRole('region', { name: 'Unconfirmed result' })).toContainText('Final score 7 : 2 · First to 7');
  const retry = responseTo(page, matchPath);
  await page.getByRole('button', { name: 'Retry save' }).click();
  expect((await retry).request().postDataJSON()).toMatchObject({
    request_id: requestId, goals_to_win: 7, team1_score: 7, team2_score: 2,
  });
  await expect(page.getByText('First to 9 goals', { exact: true })).toBeVisible();
  expect(await (await page.request.get('/api/matches')).json()).toMatchObject({ total: 1 });

  await page.route(settingsPath, (route) => route.fulfill({ status: 503 }));
  await page.reload();
  await expect(page.getByText('Could not verify the organisation’s goal target.', { exact: false })).toBeVisible({ timeout: 15000 });
  await page.getByRole('button', { name: 'Choose a goal target' }).click();
  const target = page.getByRole('dialog').getByRole('spinbutton', { name: 'Goals to win' });
  await expect(target).toHaveValue('');
  await target.fill('8');
  await page.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(page.getByText('First to 8 goals', { exact: true })).toBeVisible();
  await page.unroute(settingsPath);
  await page.getByRole('link', { name: 'Admin', exact: true }).click();
  await page.getByRole('combobox').selectOption({ label: 'Archive' });
  await page.getByRole('link', { name: 'Game', exact: true }).click();
  await expect(page.getByText('First to 5 goals', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Back to my organisation', exact: true }).click();
  await expect(page.getByText('First to 8 goals', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('button', { name: 'Use organisation default' }).click();
  await page.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(page.getByText('First to 9 goals', { exact: true })).toBeVisible();

  expect((await page.request.put('/api/settings', { data: { default_goals_to_win: 99 } })).ok()).toBe(true);
  await page.setViewportSize({ width: 1280, height: 840 });
  await page.reload();
  await expect(page.getByText('First to 99 goals', { exact: true })).toBeVisible();
  for (const n of [1, 2, 3, 4]) {
    await page.getByRole('button').filter({ has: page.getByText(`Targets player ${n}`, { exact: true }) }).click();
  }
  const scores = page.getByRole('group', { name: 'Team 2 score choices' });
  await scores.getByRole('button', { name: /^98(?: |$)/ }).click();
  expect(await scores.evaluate(el => el.scrollTop)).toBeGreaterThan(0);
  const saved = responseTo(page, matchPath);
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  expect(await (await saved).json()).toMatchObject({
    goals_to_win: 99, team1_score: 99, team2_score: 98,
  });
});

test('reload restores an authorised organisation and its assigned and pending scores', async ({ page }) => {
  await page.goto('/admin/users');
  await login(page, 'Restore admin');
  const organizations = await (await page.request.get('/api/organizations')).json() as { id: number; name: string }[];
  const away = organizations.find(org => org.name === 'Away')!.id;
  const users = await (await page.request.get(`/api/users?org_id=${away}`)).json() as { id: number; name: string }[];
  for (const player of users.filter(user => user.name.startsWith('Away player')).slice(0, 2)) {
    expect((await page.request.put(`/api/play/office/players/${player.id}?org_id=${away}&present=true`)).ok()).toBe(true);
  }
  expect((await page.request.put(`/api/play/office?org_id=${away}`, { data: { enabled: true, mode: 'singles' } })).ok()).toBe(true);
  await page.getByRole('combobox').selectOption({ label: 'Away' });
  await page.getByRole('link', { name: 'Queue', exact: true }).click();
  const card = page.getByRole('article');
  await card.getByLabel('Team 1 goals').fill('5');
  await card.getByLabel('Team 2 goals').fill('2');

  const orgPath = /\/api\/organizations$/;
  await page.route(orgPath, (route) => route.fulfill({ status: 503 }));
  await page.reload();
  await expect(page.getByRole('alert')).toContainText('Could not verify the saved organisation.');
  await expect(card).toHaveCount(0);
  await page.unroute(orgPath);
  await page.getByRole('button', { name: 'Try again', exact: true }).click();
  await expect(card.getByText(/Away player/)).toHaveCount(2);
  await expect(card.getByLabel('Team 1 goals')).toHaveValue('5');
  await expect(card.getByLabel('Team 2 goals')).toHaveValue('2');

  await page.getByRole('button', { name: 'Pause queue' }).click();
  const scored = responseTo(page, /\/api\/play\/assignments\/\d+\/result\?org_id=/);
  await card.getByRole('button', { name: 'Save result' }).click();
  expect((await scored).ok()).toBe(true);
  await page.getByRole('link', { name: 'Game', exact: true }).click();
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('button', { name: '1v1', exact: true }).click();
  await page.getByRole('button', { name: 'Close', exact: true }).click();
  for (const n of [1, 2]) {
    await page.getByRole('button').filter({ has: page.getByText(`Away player ${n}`, { exact: true }) }).click();
  }
  const manualPath = new RegExp(`/api/matches[?]org_id=${away}$`);
  let requestId: string | undefined;
  await page.route(manualPath, async (route) => {
    if (route.request().method() !== 'POST') return route.continue();
    expect((await route.fetch()).ok()).toBe(true);
    requestId = route.request().postDataJSON().request_id;
    await route.abort();
  });
  await page.getByRole('button', { name: 'Team 1 wins', exact: true }).click();
  await page.getByLabel('Goals scored by the losing team').fill('3');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Score awaiting confirmation' })).toBeVisible();
  await page.unroute(manualPath);
  await page.reload();
  await expect(page.getByRole('region', { name: 'Unconfirmed result' })).toContainText('Final score 5 : 3');
  const retry = responseTo(page, manualPath);
  await page.getByRole('button', { name: 'Retry save' }).click();
  expect((await retry).request().postDataJSON().request_id).toBe(requestId);
  await expect(page.getByText('Result saved.', { exact: true })).toBeVisible();
  expect(await (await page.request.get(`/api/matches?org_id=${away}`)).json()).toMatchObject({ total: 2 });

  await page.request.post('/api/auth/logout');
  await page.goto('/login');
  await login(page, 'Archive admin');
  await expect(page.getByText('Current organisation:', { exact: false })).toHaveCount(0);
});

test('tournament standings preserve a removed entrant’s name and rank', async ({ page }) => {
  await page.goto('/tournaments');
  await login(page, 'Archive admin');
  const users = await (await page.request.get('/api/users')).json() as { id: number; name: string }[];
  const entrants = users.filter(user => user.name.startsWith('Archive player')).slice(0, 4);
  const event = await page.request.post('/api/play/events', { data: {
    name: 'Archive Cup', ranking_rule: 'win_rate', player_ids: entrants.map(user => user.id), tables: ['Table 1'], goals: 5, target: 1,
  } });
  expect(event.status()).toBe(201);
  expect((await page.request.post(`/api/play/events/${(await event.json()).id}/start`)).ok()).toBe(true);
  await page.goto('/tournaments');
  await page.getByLabel('Team 1 goals').fill('5');
  await page.getByLabel('Team 2 goals').fill('3');
  await page.getByRole('button', { name: 'Save result' }).click();
  await expect(page.getByRole('heading', { name: 'Archive Cup · Finished' })).toBeVisible();
  await page.setViewportSize({ width: 1280, height: 900 });
  const leaderboard = page.getByRole('table');
  const before = leaderboard.getByRole('row').filter({ hasText: entrants[0].name });
  const cells = await before.getByRole('cell').allTextContents();

  expect((await page.request.delete(`/api/users/${entrants[0].id}`)).status()).toBe(204);
  await page.reload();
  const inactive = leaderboard.getByRole('row').filter({ hasText: `${entrants[0].name} · Inactive` });
  await expect(inactive).toBeVisible();
  await expect(inactive.getByRole('cell')).toHaveText([cells[0], `${entrants[0].name} · Inactive`, ...cells.slice(2)]);
  await page.getByRole('button', { name: 'New tournament' }).click();
  await expect(page.getByRole('checkbox', { name: entrants[1].name, exact: true })).toBeVisible();
  await expect(page.getByRole('checkbox', { name: entrants[0].name, exact: true })).toHaveCount(0);
});

test('reload drops a deleted organisation or a selection the account can no longer access', async ({ page }) => {
  await page.goto('/admin/users');
  await login(page, 'Shared admin');
  const created = await page.request.post('/api/organizations', { data: { name: 'Temporary organisation' } });
  expect(created.status()).toBe(201);
  const { id } = await created.json();
  await page.reload();
  await page.getByRole('combobox').selectOption({ label: 'Temporary organisation' });
  await expect(page.getByText('Current organisation:', { exact: false })).toContainText('Temporary organisation');
  expect((await page.request.delete(`/api/organizations/${id}`)).status()).toBe(204);
  await page.reload();
  await expect(page.getByRole('status')).toContainText('The saved organisation is unavailable.');
  await expect(page.getByRole('combobox')).toHaveValue(String(
    (await (await page.request.get('/api/auth/me')).json()).organization_id,
  ));

  const account = await (await page.request.get('/api/auth/me')).json();
  await page.getByRole('combobox').selectOption({ label: 'Away' });
  await page.getByRole('link', { name: 'Queue', exact: true }).click();
  expect((await page.request.patch(`/api/users/${account.id}`, { data: { role: 'user' } })).ok()).toBe(true);
  await page.reload();
  await expect(page.getByRole('status')).toContainText('The saved organisation is unavailable.');
  await expect(page.getByText('Current organisation:', { exact: false })).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'Admin', exact: true })).toHaveCount(0);
});

test('organiser draws manually, adds a player, and archives a finished Fair DYP event', async ({ page }) => {
  await page.goto('/tournaments');
  await login(page, 'Rotation admin');
  const users = await (await page.request.get('/api/users')).json() as { id: number; name: string }[];
  const entrants = users.filter(user => user.name.startsWith('Rotation player'));
  const event = await page.request.post('/api/play/events', { data: {
    name: 'Rotation Cup', player_ids: entrants.map(user => user.id),
    tables: ['Fabi', 'Garlando'], goals: 5, target: 3,
  } });
  expect(event.status()).toBe(201);
  await page.reload();
  await page.getByRole('button', { name: 'Start', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Save result' })).toHaveCount(0);
  await page.getByText('Add players', { exact: true }).click();
  await page.getByRole('combobox', { name: 'Player', exact: true }).selectOption('new');
  await page.getByLabel('Name', { exact: true }).fill('Rotation newcomer');
  await page.getByRole('button', { name: 'Add player' }).click();
  await expect(page.getByText('Rotation newcomer · 0/3 · Waiting')).toBeVisible();

  await page.getByRole('button', { name: 'Draw next games' }).click();
  await expect(page.getByRole('button', { name: 'Save result' })).toHaveCount(2);
  await page.getByRole('button', { name: 'End the draw' }).click();
  await page.getByRole('button', { name: 'Confirm ending the draw' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  for (const name of ['Fabi', 'Garlando']) {
    const table = page.getByRole('article').filter({ has: page.getByRole('heading', { name, exact: true }) });
    await table.getByLabel('Team 1 goals').fill('5');
    await table.getByLabel('Team 2 goals').fill('2');
    await table.getByRole('button', { name: 'Save result' }).click();
  }
  await expect(page.getByRole('heading', { name: 'Rotation Cup · Finished' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Create tournament' })).toHaveCount(0);
  for (const theme of ['Dark', 'Light']) {
    await page.getByRole('link', { name: 'Game', exact: true }).click();
    await page.getByRole('button', { name: 'Settings', exact: true }).click();
    const settings = page.getByRole('dialog');
    await settings.getByRole('button', { name: theme, exact: true }).click();
    await settings.getByRole('button', { name: 'Close', exact: true }).click();
    await page.getByRole('link', { name: 'Tournaments', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Rotation Cup · Finished' })).toBeVisible();
    expect(await page.locator('html').evaluate(el => el.classList.contains('dark'))).toBe(theme === 'Dark');
    for (const width of [320, 390, 768, 1280]) {
      await page.setViewportSize({ width, height: 800 });
      if (width < 640) {
        const standings = page.getByRole('list', { name: 'Tournament standings' });
        await expect(standings.getByText('Provisional', { exact: true })).toHaveCount(8);
        await expect(standings.getByText(/Fair points\/game/)).toHaveCount(8);
        expect(await standings.evaluate(el => el.scrollWidth)).toBeLessThanOrEqual(width - 32);
      } else {
        await expect(page.getByRole('columnheader', { name: 'Fair points/game' })).toBeVisible();
        await expect(page.getByRole('cell', { name: 'Provisional' })).toHaveCount(8);
      }
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    }
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole('button', { name: 'Archive tournament' }).click();
  await page.getByRole('button', { name: 'Confirm archive' }).click();
  await expect(page.getByRole('heading', { name: 'Rotation Cup · Finished' })).toHaveCount(0);
  await page.getByRole('checkbox', { name: 'Include archived' }).check();
  await expect(page.getByRole('heading', { name: 'Rotation Cup · Archived' })).toBeVisible();

  await page.getByRole('link', { name: 'Stats' }).click();
  await page.getByText('Performance report', { exact: true }).click();
  await page.getByRole('combobox', { name: 'Table', exact: true }).selectOption('Fabi');
  await page.getByRole('button', { name: 'Apply filters' }).click();
  await expect(page.getByText(/Avg opponent Elo/).filter({ visible: true })).toHaveCount(4);
  await page.setViewportSize({ width: 320, height: 768 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
});

test('a lost draw is retried once by the organiser and confirms even when its response is lost', async ({ page }) => {
  await page.goto('/tournaments');
  await login(page, 'Draw recovery admin');
  const users = await (await page.request.get('/api/users')).json() as { id: number; name: string }[];
  const result = await page.request.post('/api/play/events', { data: {
    name: 'Retry Cup', tables: ['Fabi', 'Garlando'], goals: 5, target: 4,
    player_ids: users.filter(u => u.name.startsWith('Draw recovery player')).map(u => u.id),
  } });
  expect(result.status()).toBe(201);
  await page.reload();
  await page.getByRole('button', { name: 'Start', exact: true }).click();
  const pattern = /\/draw-now$/;
  let requestId = '';
  await page.route(pattern, async (route) => {
    requestId = route.request().postDataJSON().request_id;
    await route.abort();
  }, { times: 1 });
  await page.getByRole('button', { name: 'Draw next games' }).click();
  await expect(page.getByRole('button', { name: 'Retry draw' })).toBeEnabled();
  await page.reload();
  await expect(page.getByRole('button', { name: 'Retry draw' })).toBeEnabled();
  expect((await (await page.request.get('/api/play')).json()).assignments).toHaveLength(0);
  await page.route(pattern, async (route) => {
    expect(route.request().postDataJSON().request_id).toBe(requestId);
    expect((await route.fetch()).ok()).toBe(true);
    await route.abort();
  }, { times: 1 });
  await page.getByRole('button', { name: 'Retry draw' }).click();
  await expect(page.getByText('Draw published.', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Save result' })).toHaveCount(2);
  const table = page.getByRole('article').filter({ has: page.getByRole('heading', { name: 'Fabi', exact: true }) });
  await table.getByLabel('Team 1 goals').fill('5');
  await table.getByLabel('Team 2 goals').fill('2');
  await table.getByRole('button', { name: 'Save result' }).click();
  const nextDraw = responseTo(page, pattern);
  await page.getByRole('button', { name: 'Draw next games' }).click();
  const response = await nextDraw;
  expect(response.request().postDataJSON().request_id).not.toBe(requestId);
  expect((await response.json()).assignment_ids).toHaveLength(1);
  await expect(page.getByRole('button', { name: 'Save result' })).toHaveCount(2);
  await table.getByLabel('Team 1 goals').fill('5');
  await table.getByLabel('Team 2 goals').fill('1');
  await table.getByRole('button', { name: 'Save result' }).click();
  await page.route(pattern, (route) => route.abort(), { times: 1 });
  await page.getByRole('button', { name: 'Draw next games' }).click();
  await expect(page.getByRole('button', { name: 'Retry draw' })).toBeEnabled();
  await page.getByRole('button', { name: 'End the draw' }).click();
  await page.getByRole('button', { name: 'Confirm ending the draw' }).click();
  await expect(page.getByRole('region', { name: 'Tournament draw' })).toHaveCount(0);
  expect(await page.evaluate(() => Object.keys(sessionStorage).some(key => key.startsWith('kicker:draw:')))).toBe(false);
});

test('one-game setup selects Win Rate and an empty export explains why', async ({ page }) => {
  await page.goto('/stats/games');
  await login(page, 'Quick cup admin');
  await page.getByRole('button', { name: 'Import / Export' }).click();
  await page.getByRole('button', { name: 'Export JSON' }).click();
  await expect(page.getByRole('alert')).toHaveText('No results to export');
  await page.getByRole('button', { name: 'Close', exact: true }).click();
  await page.getByRole('link', { name: 'Tournaments' }).click();
  const create = page.getByRole('button', { name: 'New tournament' });
  await create.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByLabel('Name', { exact: true })).toBeFocused();
  await page.getByLabel('Name', { exact: true }).fill('One-game Cup');
  await page.getByLabel('Tables (comma-separated)').fill('fabi');
  const ranking = page.getByRole('combobox', { name: 'Ranking rule' });
  await expect(ranking).toHaveValue('fair_dyp');
  await page.getByLabel('Games per player').fill('1');
  await expect(ranking).toHaveValue('win_rate');
  await expect(page.getByText(/Fair DYP needs at least two results/)).toBeVisible();
  for (let n = 1; n <= 4; n++) {
    await page.getByRole('checkbox', { name: `Quick cup player ${n}`, exact: true }).check();
  }
  await page.getByRole('button', { name: 'Create', exact: true }).click();
  await page.getByRole('button', { name: 'Start', exact: true }).click();
  await page.getByLabel('Team 1 goals').fill('5');
  await page.getByLabel('Team 2 goals').fill('2');
  await page.getByRole('button', { name: 'Save result' }).click();
  await expect(page.getByRole('heading', { name: 'Standings · Win rate' })).toBeVisible();
  await expect(page.getByRole('list', { name: 'Tournament standings' }).getByText('#1', { exact: true })).toHaveCount(2);
  await page.getByRole('link', { name: 'Results', exact: true }).click();
  await page.getByRole('combobox', { name: 'Table', exact: true }).selectOption('fabi');
  await page.getByRole('button', { name: 'Filter', exact: true }).click();
  await expect(page).toHaveURL(/table=fabi/);
});
