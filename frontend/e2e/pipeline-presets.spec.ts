import { expect, test } from '@playwright/test'
import { GATES_PIPELINE, mockApi } from './fixtures/api'

const preset = {
  id: 'review-release',
  name: 'Reviewed release',
  description: 'Prepare a release with a human review step.',
  enabled: true,
  schema: { stages: [{ name: 'Build image' }, { name: 'Approve release' }] },
}

test('a pipeline preset previews its stages and creates an editable pipeline without dispatching a run', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await mockApi(page)
  await page.route('**/api/v1/templates', (route) => route.fulfill({
    json: [preset, { ...preset, id: 'disabled', name: 'Disabled preset', enabled: false }],
  }))
  const writes: { path: string; body: unknown }[] = []
  page.on('request', (request) => {
    const path = new URL(request.url()).pathname
    if (request.method() === 'POST' && path.startsWith('/api/v1/pipelines')) {
      writes.push({ path, body: request.postDataJSON() })
    }
  })
  const pipeline = { ...GATES_PIPELINE, id: 'reviewed-release', name: 'Internal release' }
  await page.route('**/api/v1/pipelines/from-template/review-release', (route) => route.fulfill({
    status: 201, json: { templateId: preset.id, pipeline },
  }))
  await page.route('**/api/v1/pipelines/reviewed-release', (route) => route.fulfill({ json: pipeline }))

  await page.goto('/pipelines')
  await page.getByRole('button', { name: '＋ New pipeline' }).click()
  const form = page.getByRole('form', { name: 'Create a pipeline' })
  await expect(form.getByLabel('Pipeline name')).toBeFocused()
  const startingPoint = form.getByLabel('Starting point')
  await expect(startingPoint.getByRole('option', { name: 'Reviewed release' })).toHaveCount(1)
  await expect(startingPoint.getByRole('option', { name: 'Disabled preset' })).toHaveCount(0)
  await startingPoint.selectOption('review-release')
  await expect(form.getByRole('list', { name: 'Preset steps' }).getByRole('listitem')).toHaveText(['Build image', 'Approve release'])
  await expect(form.getByText('review-release', { exact: true })).toBeVisible()
  expect(await form.evaluate((element) => element.scrollWidth)).toBeLessThanOrEqual(
    await form.evaluate((element) => element.clientWidth),
  )
  await form.getByLabel('Pipeline name').fill('Internal release')
  await page.screenshot({ path: testInfo.outputPath('pipeline-preset-mobile.png'), fullPage: true })
  expect(writes).toEqual([])
  await form.getByRole('button', { name: 'Create pipeline' }).click()
  await expect(page).toHaveURL(/\/pipelines\/reviewed-release\/edit$/)
  await expect(page.getByRole('heading', { name: 'Internal release', exact: true })).toBeVisible()
  expect(writes).toEqual([{ path: '/api/v1/pipelines/from-template/review-release', body: { name: 'Internal release' } }])
})

test('catalog errors leave blank creation usable and cancelling returns focus', async ({ page }) => {
  await mockApi(page)
  await page.route('**/api/v1/templates', (route) => route.fulfill({ status: 503, json: { error: 'unavailable' } }))
  const pipeline = { ...GATES_PIPELINE, id: 'blank', name: 'Blank draft', stages: [], edges: [] }
  const calls: unknown[] = []
  await page.route('**/api/v1/pipelines', (route) => {
    if (route.request().method() !== 'POST') return route.fallback()
    calls.push(route.request().postDataJSON())
    return route.fulfill({ status: 201, json: pipeline })
  })
  await page.route('**/api/v1/pipelines/blank', (route) => route.fulfill({ json: pipeline }))

  await page.goto('/pipelines')
  const newButton = page.getByRole('button', { name: '＋ New pipeline' })
  await newButton.click()
  const form = page.getByRole('form', { name: 'Create a pipeline' })
  await expect(form.getByRole('status')).toHaveText('Presets are unavailable. You can still create a blank pipeline.')
  await form.getByRole('button', { name: 'Cancel', exact: true }).click()
  await expect(newButton).toBeFocused()
  await newButton.click()
  await form.getByLabel('Pipeline name').fill('Blank draft')
  await form.getByRole('button', { name: 'Create pipeline' }).click()
  await expect(page).toHaveURL(/\/pipelines\/blank\/edit$/)
  expect(calls).toEqual([{ name: 'Blank draft', stages: [], edges: [], variables: {} }])
})
