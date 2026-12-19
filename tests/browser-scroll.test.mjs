import test from 'node:test';
import assert from 'node:assert/strict';
import { setupBrowser } from './helpers/real-browser.mjs';

// Guards the wheel path: the scroll wait ends as soon as the viewport moved,
// and viewportMoved must still be true after a real wheel scroll and false
// once the page is already at its end.
test('foreground wheel scroll reports viewportMoved from the settled position', {
  skip: process.env.BROWSER_RELAY_E2E !== '1', timeout: 45000,
}, async t => {
  const env = await setupBrowser();
  t.after(env.close);
  const { page, tab } = env;
  await page.evaluate(() => { document.body.style.minHeight = '3000px'; window.scrollTo(0, 0); });
  const first = (await tab.scroll(300, { x: 200, y: 200 })).results[0];
  assert.equal(first.strategy, 'wheel');
  assert.equal(first.viewportMoved, true);
  assert((await page.evaluate(() => scrollY)) > 0);
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  const atEnd = (await tab.scroll(300, { x: 200, y: 200 })).results[0];
  assert.equal(atEnd.viewportMoved, false);
  const withWait = (await tab.scroll(-300, { x: 200, y: 200, waitForChange: true, timeoutMs: 100 })).results[0];
  assert.equal(withWait.viewportMoved, true);
  assert.equal(typeof withWait.contentChanged, 'boolean');
  await env.browser.dispose();
});
