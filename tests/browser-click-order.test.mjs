import test from 'node:test';
import assert from 'node:assert/strict';
import { setupBrowser } from './helpers/real-browser.mjs';

// The default click sends mouseMoved and mousePressed back to back (the move
// ack is not awaited before the press). The page must still see the events in
// order, hover state must be applied when the press hit-tests, and an
// element revealed by the move must receive the click.
test('default click delivers move, press, release, click in order on the main frame', {
  skip: process.env.BROWSER_RELAY_E2E !== '1', timeout: 45000,
}, async t => {
  const env = await setupBrowser();
  t.after(env.close);
  const { page, tab } = env;
  await page.evaluate(() => {
    document.body.insertAdjacentHTML('beforeend', `
      <button id="ord" style="position:fixed;left:40px;top:300px;width:120px;height:40px">order</button>
      <div id="wrap" style="position:fixed;left:300px;top:300px;width:200px;height:60px"><button id="hov" style="width:200px;height:60px">hover</button></div>`);
    window.__log = [];
    const log = (n) => () => window.__log.push(n);
    const b = document.getElementById('ord');
    for (const n of ['mousemove', 'mousedown', 'mouseup', 'click']) b.addEventListener(n, log(n));
    const h = document.getElementById('hov');
    h.addEventListener('mousemove', () => { h.dataset.hovered = '1'; });
    h.addEventListener('click', () => { window.__hovClick = h.dataset.hovered === '1'; });
  });
  for (let i = 0; i < 5; i++) {
    await page.evaluate(() => { window.__log = []; });
    const res = await tab.act([{ type: 'click', target: { selector: '#ord' } }]);
    assert.equal(res.results[0].strategy, 'mouse');
    const log = await page.evaluate(() => window.__log);
    assert.deepEqual(log.filter((n) => n !== 'mousemove'), ['mousedown', 'mouseup', 'click']);
    assert.equal(log[0], 'mousemove', `move reached the page before the press (run ${i}): ${log}`);
  }
  await tab.act([{ type: 'click', target: { selector: '#hov' } }]);
  assert.equal(await page.evaluate(() => window.__hovClick), true);
  await env.browser.dispose();
});
