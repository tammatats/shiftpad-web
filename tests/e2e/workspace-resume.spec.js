const { test, expect } = require('@playwright/test');

test.use({ serviceWorkers: 'block' });
test.beforeEach(async ({ context }) => {
  await context.route('**/api/public-config.js', route => route.fulfill({ contentType: 'application/javascript', body: '' }));
});

async function expectPad(page, key) {
  await expect(page.locator('#workspace-title')).toHaveText(key === 'day' ? 'DayPad' : 'ShiftPad');
  await expect(page.locator('#notepad-editor')).toHaveAttribute('data-workspace-key', key);
}

test('a stale tab closing cannot undo the most recent pad switch', async ({ page, context }) => {
  await page.goto('/?e2e=1');
  await expectPad(page, 'shift');
  const other = await context.newPage();
  await other.goto('/?e2e=1');
  await expectPad(other, 'shift');
  await page.locator('#workspace-switcher').click();
  await expectPad(page, 'day');
  await page.reload();
  await expectPad(page, 'day');
  await page.close();
  await other.evaluate(() => flushLocalStateSave());
  await other.close();
  const reopened = await context.newPage();
  await reopened.goto('/?e2e=1');
  await expectPad(reopened, 'day');
  await reopened.locator('#workspace-switcher').click();
  await reopened.goto('/?e2e=1');
  await expectPad(reopened, 'shift');
});

test('a reminder opens its own pad without changing the last manual choice', async ({ page }) => {
  await page.goto('/?e2e=1');
  await page.locator('#workspace-switcher').click();
  await expectPad(page, 'day');
  await page.goto('/?e2e=1&view=timeline&workspace=shift');
  await expectPad(page, 'shift');
  await expect(page.locator('#timeline-view')).toBeVisible();
  await page.goto('/?e2e=1');
  await expectPad(page, 'day');
  await page.evaluate(() => switchWorkspace('archive'));
  await expect(page.locator('#workspace-switcher')).toHaveAttribute('data-switch-label', 'To DayPad');
  await page.locator('#workspace-switcher').click();
  await expectPad(page, 'day');
});

test('the pad choice survives an immediate exit and stays scoped to the account', async ({ page, browser }) => {
  await page.goto('/?e2e=1');
  const saved = await page.evaluate(() => {
    switchWorkspace('day');
    // Capture storage before the debounced note save or a pagehide event.
    return Object.entries(localStorage);
  });
  const restored = await browser.newPage({
    serviceWorkers: 'block',
    storageState: { cookies: [], origins: [{
      origin: new URL(page.url()).origin, localStorage: saved.map(([name, value]) => ({ name, value }))
    }] }
  });
  await restored.route('**/api/public-config.js', route => route.fulfill({ contentType: 'application/javascript', body: '' }));
  await restored.goto(new URL('/?e2e=1', page.url()).href);
  await expectPad(restored, 'day');
  await restored.evaluate(() => {
    authState.user = { id: 'other-local-test-user' };
    appState = createBlankAppState();
    state = getActiveWorkspaceState(appState);
    applyUrlOverrides();
    render();
  });
  await expectPad(restored, 'shift');
  await restored.close();
});
