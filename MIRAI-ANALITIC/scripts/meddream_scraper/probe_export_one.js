// Probe: export ONE January MG study through the UI and log the network calls + zip size.
require('dotenv').config({ path: require('path').join(__dirname, '../../../.env') });
const { chromium } = require('playwright');
const fs = require('fs'), path = require('path');
const BASE = (process.env.PLAYWRITE_RUTA || '').replace(/\/$/, '');
(async () => {
  const outDir = path.join(__dirname, 'output'); fs.mkdirSync(outDir, { recursive: true });
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1600, height: 900 }, acceptDownloads: true });
  const calls = [];
  page.on('request', r => { const u = r.url(); if (!/\.(js|css|png|svg|woff2?|ico)(\?|$)/.test(u)) calls.push(`${r.method()} ${u.replace(BASE, '').slice(0, 160)}`); });
  try {
    await page.goto(`${BASE}/search.html`, { waitUntil: 'networkidle' });
    if (await page.locator('#username').count()) {
      await page.fill('#username', process.env.PLAYWRITE_USUARIO);
      await page.fill('#password', process.env.PLAYWRITE_PASSWORD);
      await page.click('button.button-control-primary');
    }
    await page.waitForSelector('.list-row.header', { timeout: 30000 });
    await page.locator('input.start-date').fill('2026-01-31'); await page.locator('input.start-date').press('Enter');
    await page.locator('input.end-date').fill('2026-01-31'); await page.locator('input.end-date').press('Enter');
    await page.locator('input[name="modality"]').fill('MG'); await page.locator('input[name="modality"]').press('Enter');
    await page.waitForSelector('.list-row:not(.header)', { timeout: 20000 });
    await page.waitForTimeout(1500);
    await page.locator('.list-row:not(.header) input[type="checkbox"]').first().check();
    calls.length = 0;
    await page.locator('button[title="Export"]').first().click();
    await page.waitForTimeout(800);
    await page.screenshot({ path: path.join(outDir, 'export_dialog.png') });
    const dialogHtml = await page.evaluate(() => Array.from(document.querySelectorAll('#burn, [id*=export], [class*=export] button, [class*=dialog] button, [class*=modal] button')).map(e => e.outerHTML.slice(0, 160)));
    await page.click('#burn');
    const dl = page.getByText('Download', { exact: true }).locator('visible=true').first();
    await dl.waitFor({ state: 'visible', timeout: 180000 });
    const [download] = await Promise.all([page.waitForEvent('download', { timeout: 120000 }), dl.click()]);
    const p = path.join(outDir, 'probe_one.zip'); await download.saveAs(p);
    console.log(JSON.stringify({ zipBytes: fs.statSync(p).size, downloadUrl: download.url().replace(BASE, '').replace(/[A-Za-z0-9_=-]{30,}/g, '<token>'), calls: calls.slice(0, 12).map(c => c.replace(/[A-Za-z0-9_=-]{30,}/g, '<token>')) }, null, 1));
  } finally { await browser.close(); }
})().catch(e => { console.error('probe failed:', e.message); process.exit(1); });
