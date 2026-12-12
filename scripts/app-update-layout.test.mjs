// #1346: measure the actual line boxes rather than the flex item's box: the latter
// already fits even when its nowrap text is painted underneath Restart now.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { findChrome, launch, newPage } from './headless.mjs'

test('the desktop update message fits beside Restart now', async t => {
  let chrome
  try { chrome = findChrome() } catch { return t.skip('Chrome is not installed') }
  const { browser, close } = await launch({ chrome })
  t.after(close)
  const page = await newPage(browser)
  const css = ['tokens.css', 'styles.css', 'css/app-update.css', 'css/close-x.css', 'css/dot.css']
    .map(file => readFileSync(new URL('../web/' + file, import.meta.url), 'utf8')).join('\n')
  await page.eval(css => {
    document.head.appendChild(document.createElement('style')).textContent = css
    // The downloaded-update variant from App.tsx, including the Windows key labels.
    document.body.innerHTML = '<div class="update-banner app-update" role="status"><span class="dot info"></span>' +
      '<span class="update-text"><strong>Update ready</strong><span></span></span>' +
      '<button class="update-now">Restart now <span class="update-keys"><kbd>Shift</kbd><kbd>U</kbd></span></button>' +
      '<button class="icon-btn xs" aria-label="Not now">×</button></div>'
  }, css)
  for (const width of [1024, 320]) {
    await page.view({ w: width })
    const fits = await page.eval(() => {
      const message = document.querySelector('.update-text > span')
      message.textContent = 'Taskdesk 0.4.0 (build 127) is applied when the app restarts'
      const range = document.createRange()
      range.selectNodeContents(message)
      const action = document.querySelector('.update-now').getBoundingClientRect()
      return [...range.getClientRects()].every(line => line.right <= action.left)
    })
    assert.ok(fits, `update message overlaps Restart now at ${width}px`)
  }
})
