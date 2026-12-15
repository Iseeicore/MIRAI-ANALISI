// Read-only discovery: logs into MedDream and dumps the date filter and pagination markup.
require('dotenv').config({ path: require('path').join(__dirname, '../../../.env') });
const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');

const BASE = (process.env.PLAYWRITE_RUTA || '').replace(/\/$/, '');
const USER = process.env.PLAYWRITE_USUARIO;
const PASS = process.env.PLAYWRITE_PASSWORD;
if (!BASE || !USER || !PASS) {
  console.error('Missing PLAYWRITE_RUTA / PLAYWRITE_USUARIO / PLAYWRITE_PASSWORD in the root .env');
  process.exit(1);
}

(async () => {
  const outDir = path.join(__dirname, 'output');
  fs.mkdirSync(outDir, { recursive: true });
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1600, height: 900 } });
  try {
    await page.goto(`${BASE}/search.html`, { waitUntil: 'networkidle' });
    if (await page.locator('#username').count()) {
      await page.fill('#username', USER);
      await page.fill('#password', PASS);
      await page.click('button.button-control-primary');
    }
    await page.waitForSelector('.list-row:not(.header)', { timeout: 30000 });
    await page.waitForTimeout(1500);
    await page.screenshot({ path: path.join(outDir, 'discover_search.png') });

    const info = await page.evaluate(() => {
      const pick = (sel) => Array.from(document.querySelectorAll(sel)).map(e => e.outerHTML.slice(0, 600));
      return {
        url: location.href,
        inputs: pick('input:not([type=checkbox])'),
        periodButtons: pick('button').filter(h => /\b(1d|3d|1w|1m|1y|Any)\b/.test(h)).slice(0, 10),
        pagination: pick('[class*=pag], [data-testid*=pag], [class*=footer], [data-testid*=page]'),
        rows: document.querySelectorAll('.list-row:not(.header)').length,
        headerText: Array.from(document.querySelectorAll('.list-row.header .item')).map(e => e.innerText.trim()),
      };
    });
    fs.writeFileSync(path.join(outDir, 'discover.json'), JSON.stringify(info, null, 2));
    console.log(JSON.stringify({ url: info.url, rows: info.rows, inputs: info.inputs.length, pagination: info.pagination.length }));
  } finally {
    await browser.close();
  }
})().catch(e => { console.error('discover failed:', e.message); process.exit(1); });
