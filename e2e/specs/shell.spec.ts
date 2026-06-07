import { expect, test } from '@playwright/test';

// Web shell smoke (Story 1.3). Real-browser checks for the things jsdom can't
// prove: actual responsive breakpoints, real keyboard focus, and the brand
// tokens resolving to real computed colors (AC1/AC2/AC4).

test.describe('web shell', () => {
  test('redirects to Portfolio and exposes all four destinations', async ({ page }) => {
    await page.goto('/');
    await expect(page.getByRole('heading', { level: 1, name: 'Portfolio' })).toBeVisible();
    for (const name of ['Portfolio', 'Sessions', 'Decisions', 'Settings']) {
      await expect(page.getByRole('link', { name })).toBeVisible();
    }
  });

  test('navigates between surfaces and shows empty states (AC3)', async ({ page }) => {
    await page.goto('/portfolio');
    await expect(page.getByText('No projects yet.')).toBeVisible();
    await page.getByRole('link', { name: 'Decisions' }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'Decisions' })).toBeVisible();
    await expect(page.getByText('Nothing needs you right now.')).toBeVisible();
  });

  test('collapses the rail into a Sheet on small screens; Esc closes it (AC2/AC4)', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 800 });
    await page.goto('/portfolio');
    // The rail is hidden at sm — its landmark is not in the accessibility tree.
    await expect(page.getByRole('complementary', { name: 'Sidebar' })).toBeHidden();
    await page.getByRole('button', { name: 'Open navigation' }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole('link', { name: 'Sessions' })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
  });

  test('rail is keyboard-reachable in reading order with a visible focus ring (AC4)', async ({
    page,
  }) => {
    await page.goto('/portfolio');
    // The surface auto-focuses its heading on navigation (SR announcement), so
    // start from the top of the reading order — the rail is first in the DOM.
    await page.evaluate(() => document.querySelector<HTMLElement>('a[href],button')?.focus());
    await expect(page.locator(':focus')).toHaveAccessibleName('Portfolio');
    for (const name of ['Sessions', 'Decisions', 'Settings']) {
      await page.keyboard.press('Tab');
      await expect(page.locator(':focus')).toHaveAccessibleName(name);
    }
    // A keyboard-focused destination renders the visible ring (a box-shadow).
    const shadow = await page.locator(':focus').evaluate((el) => getComputedStyle(el).boxShadow);
    expect(shadow).not.toBe('none');
  });

  test('applies the Action Azure primary token in light mode (AC1)', async ({ page }) => {
    await page.goto('/portfolio');
    const cta = page.getByRole('button', { name: 'Register a host' });
    await expect(cta).toBeVisible();
    await expect(cta).toHaveCSS('background-color', 'rgb(37, 99, 235)'); // #2563EB
  });

  test('dark mode reaches token parity in a real browser (AC1)', async ({ page }) => {
    await page.goto('/portfolio');
    const toggle = page.getByRole('button', { name: /theme:/i });
    await toggle.click(); // system → light
    await toggle.click(); // light → dark
    await expect(page.locator('html')).toHaveClass(/dark/);
    const cta = page.getByRole('button', { name: 'Register a host' });
    await expect(cta).toHaveCSS('background-color', 'rgb(91, 141, 239)'); // #5B8DEF
  });
});
