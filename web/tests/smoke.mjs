import { chromium } from 'playwright'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import path from 'node:path'

import { createServer } from 'node:http'
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH })
const page = await browser.newPage({ viewport: { width: 1440, height: 950 } })
const root = path.resolve('dist')
let ranges = 0
let missing = false
const errors = []
page.on('pageerror', (err) => errors.push(err.message))
page.on('console', (msg) => {
  if (msg.type() === 'error' && !missing) errors.push(msg.text().slice(0, 400))
})
const files = new Map()
const server = createServer(async (req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1')

  const file = path.resolve(
    root,
    '.' + (['/', '/app', '/search'].includes(url.pathname) ? '/index.html' : url.pathname),
  )
  if (!file.startsWith(root + path.sep) || (missing && file.endsWith('manifest.json')))
    return res.writeHead(404).end()
  if (!files.has(file)) files.set(file, await readFile(file).catch(() => null))
  const data = files.get(file)
  if (!data) return res.writeHead(404).end()
  const headers = {
    'Accept-Ranges': 'bytes',
    'Content-Type':
      {
        '.html': 'text/html',
        '.js': 'text/javascript',
        '.css': 'text/css',
        '.json': 'application/json',
        '.svg': 'image/svg+xml',
        '.woff2': 'font/woff2',
      }[path.extname(file)] ?? 'application/octet-stream',
  }
  const match = req.headers.range?.match(/bytes=(\d+)-(\d*)/)
  let body = data
  if (match) {
    const start = +match[1],
      end = match[2] ? +match[2] : data.length - 1
    body = data.subarray(start, end + 1)
    headers['Content-Range'] = `bytes ${start}-${end}/${data.length}`
    if (
      file.endsWith('.parquet') &&
      req.method === 'GET' &&
      body.length > 1 &&
      body.length < data.length
    )
      ranges++
  }
  headers['Content-Length'] = String(body.length)
  res.writeHead(match ? 206 : 200, headers).end(req.method === 'HEAD' ? undefined : body)
})
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
const origin = 'http://127.0.0.1:' + server.address().port
page.on('request', (req) => {
  if (req.url().startsWith('https:')) errors.push(req.url())
})
const click = (name) => page.getByRole('button', { name, exact: true }).click()
const results = async () => {
  await page.locator('.results tbody tr').first().waitFor({ timeout: 30000 })
  console.log(await page.locator('.toolbar [role=status]').innerText())
}
try {
  page.setDefaultTimeout(7500)
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write'], { origin })
  const widthCheck = async () => {
    assert.equal(
      await page.evaluate(() => document.documentElement.scrollWidth),
      page.viewportSize().width,
    )
  }
  const checkInstrument = async () => {
    const { width, height } = await page.locator('.instrument').boundingBox()
    assert.ok(height < width * 1.2, 'Tester controls should fit under the tape')
    await page.mouse.move(0, 0)
  }
  const overview = async () => {
    await page.getByRole('link', { name: 'Partscope', exact: true }).click()
    await page.locator('.instrument').waitFor()
    assert.equal(page.url(), origin + '/')
  }
  const low = page.getByRole('slider', { name: 'Lower voltage' })
  const high = page.getByRole('slider', { name: 'Upper voltage' })
  const drag = async (control, volts) => {
    const { x, y, width, height } = await control.boundingBox()
    const scale = 3
    await page.mouse.move(x + width / 2, y + height / 2)
    await page.mouse.down()
    await page.mouse.move(x + width / 2 + volts * scale, y + height / 2, { steps: 5 })
    await page.mouse.up()
  }

  // Hold back the manifest until the embedded samples have responded to input.
  let release
  const gate = new Promise((resolve) => {
    release = resolve
  })
  await page.route(
    '**/manifest.json',
    async (route) => {
      await gate
      await route.continue()
    },
    { times: 1 },
  )
  await page.goto(origin)
  await low.waitFor()
  await page.evaluate(() => document.fonts.ready)
  await widthCheck()

  await page.locator('.tape button').nth(3).click()
  await page.getByText('Blind below 0 V').waitFor()
  await drag(low, 1)
  await page.getByText('4 of 5 fit').waitFor()
  await page.getByText('Range covered').waitFor()
  await click('Reset voltage')
  await drag(high, 36)
  await page.getByText('2 of 5 fit').waitFor()
  await page.getByText('Misses both ends').waitFor()
  await click('Find matches')
  assert.equal(page.url(), origin + '/search?preset=current-sense&lo=-1&hi=48')
  await page.locator('.startup').waitFor()
  release()
  await results()
  await widthCheck()
  assert.match(await page.locator('.scale strong').first().innerText(), /-1 V .*48 V/)
  await overview()
  await page.getByText('Loaded snapshot').waitFor()
  await page.evaluate(() => document.fonts.ready)
  await checkInstrument()
  if (process.env.CAPTURE)
    await page.screenshot({ path: 'dist/landing-quirky.png', fullPage: true })
  await click('Random part')
  await page.locator('.rolled').waitFor({ timeout: 30000 })
  const code = (await page.locator('.rolled').innerText()).split(' ')[0]
  await page.locator('.rolled').click()
  await page.locator('.results small', { hasText: code }).first().waitFor()
  await overview()
  for (const name of ['Browser', 'CLI', 'MCP server', 'Agent skill', 'DuckDB SQL']) {
    await click(name)
    for (const snippet of await page.locator('.example .snippet').all()) {
      const expected = await snippet.locator('pre').textContent()
      await snippet.locator('button').click()
      await page.waitForFunction(
        (value) => navigator.clipboard.readText().then((s) => s.replaceAll('\r\n', '\n') === value),
        expected,
      )
    }
    await widthCheck()
  }
  await click('Run this search')
  await results()
  assert.equal(page.url(), origin + '/search?preset=current-sense&lo=-1&hi=12')
  await overview()
  for (const [i, key] of ['ldo', 'current-sense', 'resistor'].entries()) {
    await page.locator('.tickets button').nth(i).click()
    await results()
    assert.equal(page.url(), origin + '/search?preset=' + key)
    assert.equal(await page.locator('.presets button[aria-pressed=true]').count(), 1)
    await page.goBack()
    await low.waitFor()
  }
  await low.waitFor()
  await page.setViewportSize({ width: 390, height: 844 })
  await page.evaluate(() => window.scrollTo(0, 0))
  await widthCheck()
  await checkInstrument()
  if (process.env.CAPTURE)
    await page.screenshot({ path: 'dist/landing-quirky-mobile.png', fullPage: true })
  for (const name of ['CLI', 'MCP server', 'Agent skill', 'DuckDB SQL', 'Browser']) {
    await click(name)
    await widthCheck()
  }
  await high.press('End')
  await widthCheck()
  await click('Reset voltage')
  await low.press('ArrowRight')
  await click('Find matches')
  await results()
  await widthCheck()
  assert.match(await page.locator('.scale strong').first().innerText(), /^0 V .*12 V/)
  await overview()
  const lookup = page.getByRole('searchbox', { name: 'Search all parts' })
  await lookup.fill('C2060769')
  await lookup.press('Enter')
  await page.locator('.results small', { hasText: 'C2060769' }).waitFor()
  await widthCheck()
  await overview()
  await page.locator('.spec button').click()
  await page.locator('.results small', { hasText: 'C129949' }).waitFor()
  await page.setViewportSize({ width: 1440, height: 950 })
  await overview()
  await click('Open workbench')
  await results()
  await overview()
  await lookup.fill('INA240')
  await click('Search')
  await results()
  assert.match(await page.locator('.mpn').first().innerText(), /INA240/)
  await page.goto(origin + '/app')
  await results()
  await overview()
  await page.goto(origin + '/#/workbench')
  await page.locator('.results, [role=alert]').first().waitFor()
  assert.equal(await page.locator('[role=alert]').count(), 0)
  await results()
  assert.ok(await page.locator('.trace').count())
  if (process.env.CAPTURE) await page.screenshot({ path: 'dist/bench.png' })
  for (const [label, pattern] of [
    ['Copy CLI', /bandwidth:min:400000/],
    ['Copy SQL', /read_parquet/],
    ['Copy filter JSON', /"covers"/],
  ]) {
    await click(label)
    await page.waitForFunction(
      (source) => navigator.clipboard.readText().then((s) => new RegExp(source).test(s)),
      pattern.source,
    )
  }
  await click('SQL Workbench')
  const query = page.getByRole('textbox', { name: 'SQL query' })
  assert.match(await query.inputValue(), /val_min <= -1 AND val_max >= 12/)
  await click('Run query')
  await page.locator('dialog tbody tr').first().waitFor()
  await query.fill('SELECT 9900027061::BIGINT AS code')
  await click('Run query')
  await page.getByText('9900027061', { exact: true }).waitFor()
  await query.fill('SELECT i FROM range(1000) r(i)')
  await click('Run query')
  await page.getByText(/First 500 rows/).waitFor()
  assert.equal(await page.locator('dialog tbody tr').count(), 500)
  await query.fill('DELETE FROM category_stats')
  await click('Run query')
  await page.getByText('Run one read-only query at a time.').waitFor()
  await click('Close')
  for (const name of ['Linear regulator', 'Basic resistor']) {
    await page.getByRole('button', { name: new RegExp(name) }).click()
    await results()
  }
  await click('Reset')
  await results()
  const search = page.getByRole('searchbox', { name: 'Search all parts' })
  for (const q of ['INA240', 'current sense']) {
    await search.fill(q)
    await search.press('Enter')
    await results()
  }
  await search.fill('C2060769')
  await search.press('Enter')
  await page.locator('.results small', { hasText: 'C2060769' }).waitFor()
  await page.locator('.mpn').first().click()
  await page.getByRole('link', { name: 'Datasheet' }).waitFor()
  assert.equal(await page.locator('dialog table').first().locator('tbody tr').count(), 6)
  assert.ok(await page.locator('dialog table').nth(1).locator('tbody tr').count())
  await page.keyboard.press('Escape')
  await page.setViewportSize({ width: 375, height: 812 })
  await page.getByRole('button', { name: /Inline current/ }).click()
  await results()
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 375)
  assert.ok((await page.locator('.plot').first().boundingBox()).x < 180)
  if (process.env.CAPTURE) await page.screenshot({ path: 'dist/mobile.png' })
  await click('Open categories')
  await page.getByRole('searchbox', { name: 'Find categories' }).fill('Resistors')
  await page
    .locator('dialog .node span')
    .filter({ hasText: /^Resistors$/ })
    .first()
    .click()
  await click('Parameter')
  await page.getByRole('searchbox', { name: 'Find an attribute' }).fill('resistance')
  await page.getByLabel('Condition').selectOption('eq')
  await page.getByLabel('Value', { exact: true }).fill('10kΩ')
  await click('Apply filter')
  await results()
  assert.ok(ranges > 0)
  console.log(ranges, 'Parquet range requests')
  missing = true
  await page.reload()
  await page.getByText('lcsc-db export-web web/public/data').waitFor()
  assert.deepEqual(errors, [])
} catch (e) {
  console.log(errors, (await page.locator('body').innerText()).slice(-1450))
  throw e
} finally {
  server.close()
  await browser.close()
}
