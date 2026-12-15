// Read-only discovery: filters January 2026 + MG and reports how the list paginates/scrolls.
require('dotenv').config({ path: require('path').join(__dirname, '../../../.env') });
const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');

const BASE = (process.env.PLAYWRITE_RUTA || '').replace(/\/$/, '');
const USER = process.env.PLAYWRITE_USUARIO;
const PASS = process.env.PLAYWRITE_PASSWORD;
const FROM = process.env.SCRAPE_FROM || '2026-01-01';
const TO = process.env.SCRAPE_TO || '2026-01-31';

(async () => {
  const outDir = path.join(__dirname, 'output');
  fs.mkdirSync(outDir, { recursive: true });
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1600, height: 900 } });
  const requests = [];
  page.on('request', r => { if (/\/(api|rest|study|search|query)/i.test(r.url()) && r.method() !== 'GET' || /study|query/i.test(r.url())) requests.push(`${r.method()} ${r.url().slice(0, 200)}`); });
  try {
    await page.goto(`${BASE}/search.html`, { waitUntil: 'networkidle' });
    if (await page.locator('#username').count()) {
      await page.fill('#username', USER);
      await page.fill('#password', PASS);
      await page.click('button.button-control-primary');
    }
    await page.waitForSelector('.list-row.header', { timeout: 30000 });
    for (const [sel, val] of [['input.start-date', FROM], ['input.end-date', TO]]) {
      const el = page.locator(sel);
      await el.click();
      await el.fill(val);
      await el.press('Enter');
      await page.waitForTimeout(500);
    }
    await page.locator('input[name="modality"]').fill('MG');
    await page.locator('input[name="modality"]').press('Enter');
    await page.waitForTimeout(4000);
    await page.screenshot({ path: path.join(outDir, 'discover_jan.png') });

    const count = () => page.locator('.list-row:not(.header)').count();
    const first = await count();
    // try scrolling the list to see whether it lazy-loads
    await page.mouse.move(800, 500);
    for (let i = 0; i < 5; i++) { await page.mouse.wheel(0, 4000); await page.waitForTimeout(1200); }
    const afterScroll = await count();
    const bottom = await page.evaluate(() => Array.from(document.querySelectorAll('button, a, [class*=pag], [class*=load], [class*=more]'))
      .map(e => e.outerHTML.slice(0, 200)).filter(h => /next|prev|page|more|load|›|»|>|<\/?svg/i.test(h)).slice(0, 15));
    await page.screenshot({ path: path.join(outDir, 'discover_jan_scrolled.png') });
    console.log(JSON.stringify({ dates: await page.locator('input.start-date').inputValue() + ' -> ' + await page.locator('input.end-date').inputValue(),
      firstRows: first, afterScroll, bottomControls: bottom, requests: requests.slice(-8) }, null, 1));
  } finally {
    await browser.close();
  }
})().catch(e => { console.error('discover failed:', e.message); process.exit(1); });
