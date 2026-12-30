// Run with Node from any directory. Uses the adjacent office-preview Playwright install.
const assert = require('node:assert/strict')
const { join } = require('node:path')
const { pathToFileURL } = require('node:url')
let chromium
try {
  ;({ chromium } = require('../office-preview/node_modules/playwright'))
} catch (error) {
  if (error.code !== 'MODULE_NOT_FOUND') throw error
  ;({ chromium } = require('playwright'))
}

async function verify() {
  const browser = await chromium.launch({ channel: 'chrome' })
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, locale: 'zh-CN' })
    page.setDefaultTimeout(5000)
    const failures = []
    page.on('pageerror', error => failures.push(error.message))
    page.on('requestfailed', request => failures.push(request.url()))
    await page.goto(pathToFileURL(join(__dirname, 'index.html')).href)
    await page.evaluate(() => document.fonts.ready)
    assert.equal(await page.locator('#viewport').evaluate(el => el.clientHeight === innerHeight), true)
    const input = page.locator('textarea')
    async function at(fraction) {
      await page.waitForFunction(f => Math.abs(document.querySelector('#viewport').scrollLeft - f * innerWidth) < 1, fraction)
    }
    async function shot(name) {
      await page.mouse.move(0, 0)
      await page.screenshot({ path: join(__dirname, name + '.png'), animations: 'disabled', caret: 'hide' })
    }

    await at(0)
    await shot('first')
    await page.mouse.move(1020, 470)
    await page.mouse.wheel(648, 0)
    await at(.45)
    await shot('seam')
    await page.click('#panorama')
    await at(.91)
    await shot('team')
    await page.click('#workbench')
    await at(0)

    const log = page.locator('#log')
    assert.ok(await log.evaluate(el => {
      const before = el.scrollTop
      el.scrollTop = before > 0 ? 0 : el.scrollHeight
      const moved = before !== el.scrollTop
      el.scrollTop = before
      return moved && el.clientWidth >= el.scrollWidth - 1
    }), '聊天记录应可纵向滚动，且无横向溢出')

    const draft = '保留草稿，检查长消息换行。'.repeat(18)
    await input.fill(draft)
    await page.click('#panorama')
    await at(.91)
    await page.click('#workbench')
    await at(0)
    assert.equal(await input.inputValue(), draft)

    await input.evaluate(el => el.setSelectionRange(el.value.length, el.value.length))
    await page.click('#mention')
    await page.click('[data-name="阿晴"]')
    const text = (await input.inputValue()).trim()
    assert.ok(text.includes('@阿晴') && text.includes(draft))
    const previous = await log.locator('.msg').count()
    await input.press('Enter')
    await log.locator('.mine').filter({ hasText: text }).last().waitFor()
    assert.equal(await input.inputValue(), '')
    await log.locator('.msg').nth(previous + 1).waitFor()
    assert.ok(await log.evaluate(el => el.clientWidth >= el.scrollWidth - 1))

    await page.click('#panorama')
    await at(.91)
    await page.locator('.station').first().click()
    await page.locator('.assignments:visible .ask').first().click()
    await at(0)
    assert.match(await input.inputValue(), /@\S+/)
    assert.deepEqual(failures, [])
    console.log('PASS · 1440×900 · first.png / seam.png / team.png · 横向往返、纵向滚动、草稿、@、长消息发送、工位邀请')
  } finally {
    await browser.close()
  }
}

verify().catch(error => {
  console.error(error)
  process.exitCode = 1
})
