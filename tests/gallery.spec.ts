import { expect, test } from '@playwright/test'

const themes = ['light', 'dark'] as const

for (const theme of themes) {
  test(`component gallery — ${theme}`, async ({ page }) => {
    await page.goto(`/?view=gallery&theme=${theme}`)

    await expect(
      page.getByRole('heading', { name: 'Component gallery' }),
    ).toBeVisible()
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme)

    // Web fonts must settle before the first pixels are recorded.
    await page.evaluate(() => document.fonts.ready)

    await expect(page).toHaveScreenshot(`gallery-${theme}.png`, {
      animations: 'disabled',
      caret: 'hide',
    })
  })
}

test('permission card escapes bidi controls instead of reordering them', async ({ page }) => {
  await page.goto('/?view=gallery&theme=light')

  const card = page.locator('section', { hasText: 'Permission / bidi attempt' })
  const detail = card.locator('pre')

  await expect(detail).toContainText('\\u202E')
  await expect(detail).not.toContainText('\u202E')
})

test('project memory dialog escapes bidi controls instead of reordering them', async ({ page }) => {
  await page.goto('/?view=gallery&memory=1&theme=light')

  const dialog = page.getByRole('dialog', { name: 'Project instructions' })
  const content = dialog.locator('pre')

  await expect(content).toContainText('\\u202E')
  await expect(content).not.toContainText('\u202E')
})
