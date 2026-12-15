// Read-only probe: calls MedDream's own /search endpoint with the logged-in session and prints only the shape.
require('dotenv').config({ path: require('path').join(__dirname, '../../../.env') });
const { chromium } = require('playwright');
const fs = require('fs'), path = require('path');
const BASE = (process.env.PLAYWRITE_RUTA || '').replace(/\/$/, '');
(async () => {
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage();
  try {
    await page.goto(`${BASE}/search.html`, { waitUntil: 'networkidle' });
    if (await page.locator('#username').count()) {
      await page.fill('#username', process.env.PLAYWRITE_USUARIO);
      await page.fill('#password', process.env.PLAYWRITE_PASSWORD);
      await page.click('button.button-control-primary');
    }
    await page.waitForSelector('.list-row.header', { timeout: 30000 });
    const res = await page.request.get(`${BASE}/search?studyDate=20260101-20260131&modality=MG&size=1000`);
    const body = await res.json();
    const arr = Array.isArray(body) ? body : (body.data || body.studies || body.results || body.items || []);
    const outDir = path.join(__dirname, 'output'); fs.mkdirSync(outDir, { recursive: true });
    fs.writeFileSync(path.join(outDir, 'probe_january.json'), JSON.stringify(body));
    console.log(JSON.stringify({ status: res.status(), topKeys: Array.isArray(body) ? 'array' : Object.keys(body), count: arr.length, sampleKeys: arr[0] ? Object.keys(arr[0]) : null, sampleDates: arr.slice(0, 2).map(s => s.studyDate || s.createDatetime || s.date) }));
  } finally { await browser.close(); }
})().catch(e => { console.error('probe failed:', e.message); process.exit(1); });
