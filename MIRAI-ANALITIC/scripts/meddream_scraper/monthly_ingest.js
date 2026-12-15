// Monthly MedDream -> MIRAI ingestion. One study at a time, resumable, duplicates reported.
// Does not modify any deployed service: it only calls the existing POST /ingest.
//
// Env (root .env): PLAYWRITE_RUTA, PLAYWRITE_USUARIO, PLAYWRITE_PASSWORD
// Optional: SCRAPE_FROM (YYYY-MM-DD), SCRAPE_TO, LIMIT (max studies this run), INGEST_URL, HEADLESS=false
require('dotenv').config({ path: require('node:path').join(__dirname, '../../../.env') });
const { chromium } = require('playwright');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const BASE = (process.env.PLAYWRITE_RUTA || '').replace(/\/$/, '');
const USER = process.env.PLAYWRITE_USUARIO;
const PASS = process.env.PLAYWRITE_PASSWORD;
const FROM = process.env.SCRAPE_FROM || '2026-01-01';
const TO = process.env.SCRAPE_TO || '2026-01-31';
const LIMIT = Number(process.env.LIMIT || 0);
const INGEST_URL = process.env.INGEST_URL || 'http://localhost:8889/ingest?multiple_view_choice=first';
if (!BASE || !USER || !PASS) { console.error('Missing PLAYWRITE_* in the root .env'); process.exit(1); }

const outDir = path.join(__dirname, 'output', `${FROM}_${TO}`);
const workDir = path.join(outDir, 'work');
fs.mkdirSync(workDir, { recursive: true });
const ledgerPath = path.join(outDir, 'ledger.csv');
const COLS = ['uid', 'date', 'accession', 'patientId', 'status', 'total_exams', 'full_exams', 'incomplete_exams',
  'duplicates_removed', 'mirai_errors', 'note', 'processed_at', 'zip_name'];

const csv = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
function loadLedger() {
  const map = new Map();
  if (!fs.existsSync(ledgerPath)) return map;
  for (const line of fs.readFileSync(ledgerPath, 'utf8').replace(/^﻿/, '').split('\n').slice(1)) {
    if (!line.trim()) continue;
    const cells = line.match(/("([^"]|"")*"|[^,]*)(,|$)/g).map(c => c.replace(/,$/, '').replace(/^"|"$/g, '').replace(/""/g, '"'));
    map.set(cells[0], Object.fromEntries(COLS.map((c, i) => [c, cells[i]])));
  }
  return map;
}
function saveLedger(map) {
  const rows = [COLS.join(',')].concat([...map.values()].map(r => COLS.map(c => csv(r[c])).join(',')));
  fs.writeFileSync(ledgerPath, '﻿' + rows.join('\n') + '\n');
}

async function login(page) {
  await page.goto(`${BASE}/search.html`, { waitUntil: 'networkidle' });
  if (await page.locator('#username').count()) {
    await page.fill('#username', USER);
    await page.fill('#password', PASS);
    await page.click('button.button-control-primary');
  }
  await page.waitForSelector('.list-row.header', { timeout: 30000 });
}

// MedDream /search returns at most 1000 studies per query (a whole month can hit that cap and silently
// drop studies), so ask one day at a time and merge. A single day reaching the cap is reported loudly.
async function fetchStudies(page) {
  const out = []; const seen = new Set();
  for (let d = new Date(`${FROM}T00:00:00Z`); d <= new Date(`${TO}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + 1)) {
    const day = d.toISOString().slice(0, 10).replace(/-/g, '');
    const res = await page.request.get(`${BASE}/search?studyDate=${day}-${day}&modality=MG&size=1000`);
    if (!res.ok()) throw new Error(`/search failed for ${day}: ${res.status()}`);
    const studies = (await res.json()).studies || [];
    if (studies.length >= 1000) console.log(`WARNING: ${day} returned ${studies.length} studies (cap reached, some may be missing)`);
    for (const s of studies) {
      if (seen.has(s.uid)) continue;
      seen.add(s.uid);
      out.push({ uid: s.uid, date: s.date, accession: s.accessionNumber || '', patientId: s.patientId || '' });
    }
  }
  return out;
}

async function setFilter(page, sel, val) {
  const el = page.locator(sel);
  await el.fill(val);
  await el.press('Enter');
}

async function exportStudy(page, study, zipPath) {
  await setFilter(page, 'input.start-date', study.date);
  await setFilter(page, 'input.end-date', study.date);
  await setFilter(page, 'input[name="modality"]', 'MG');
  await setFilter(page, 'input[name="id"]', study.patientId);
  const row = page.locator(`.list-row:not(.header) input[type="checkbox"][value="${study.uid}"]`);
  await row.waitFor({ state: 'attached', timeout: 30000 });
  await row.check();
  await page.locator('button[title="Export"]').first().click();
  await page.waitForTimeout(800);
  await page.click('#burn');
  const dl = page.getByText('Download', { exact: true }).locator('visible=true').first();
  // MedDream shows "Building ISO image has failed" within ~40 s when it cannot build the export: fail fast
  // instead of waiting 5 minutes for a Download button that will never appear.
  const outcome = await Promise.race([
    dl.waitFor({ state: 'visible', timeout: 300000 }).then(() => 'ok'),
    page.getByText(/has failed/i).first().waitFor({ state: 'visible', timeout: 300000 }).then(() => 'failed'),
  ]);
  if (outcome === 'failed') {
    const ref = await page.getByText(/Reason reference/i).first().innerText().catch(() => '');
    throw new Error(`MedDream export failed: ${ref.replace(/\s+/g, ' ').slice(0, 90)}`);
  }
  const [download] = await Promise.all([page.waitForEvent('download', { timeout: 180000 }), dl.click()]);
  await download.saveAs(zipPath);
  await page.getByText('Close', { exact: true }).locator('visible=true').first().click().catch(() => {});
  await page.reload({ waitUntil: 'networkidle' });
  await page.waitForSelector('.list-row.header', { timeout: 30000 });
}

function normalizeZip(inZip, outZip) {
  const img = execFileSync('docker', ['inspect', 'dicom-analyzer-api', '--format', '{{.Config.Image}}']).toString().trim();
  const script = path.join(__dirname, 'normalize_view.py');
  execFileSync('docker', ['run', '--rm', '--network', 'none', '--user', `${process.getuid()}:${process.getgid()}`,
    '-v', `${workDir}:/work`, '-v', `${script}:/normalize_view.py:ro`, '--entrypoint', 'python', img,
    '-I', '/normalize_view.py', `/work/${path.basename(inZip)}`, `/work/${path.basename(outZip)}`], { stdio: 'pipe' });
}

function ingest(zipPath) {
  const out = execFileSync('curl', ['-s', '-S', '-m', '1800', '-X', 'POST', INGEST_URL, '-F', `file=@${zipPath};type=application/zip`]).toString();
  return JSON.parse(out);
}

(async () => {
  const ledger = loadLedger();
  const browser = await chromium.launch({ headless: process.env.HEADLESS !== 'false' });
  const page = await browser.newPage({ viewport: { width: 1600, height: 900 }, acceptDownloads: true });
  try {
    await login(page);
    const studies = await fetchStudies(page);
    console.log(`Studies ${FROM}..${TO} (MG): ${studies.length}`);
    fs.writeFileSync(path.join(outDir, 'total.txt'), String(studies.length));

    // Duplicate detection inside the list: same accession, or same patient + same date.
    const seenAcc = new Map(); const seenPat = new Map(); const dupes = [];
    for (const s of studies) {
      const a = s.accession && seenAcc.get(s.accession);
      const p = seenPat.get(`${s.patientId}|${s.date}`);
      if (a || p) { s.duplicateOf = a || p; dupes.push(s); }
      if (s.accession) seenAcc.set(s.accession, s.uid);
      seenPat.set(`${s.patientId}|${s.date}`, s.uid);
    }
    console.log(`Repeated in list: ${dupes.length}`);
    for (const d of dupes) console.log(`  DUPLICATE uid=${d.uid} accession=${d.accession} patient=${d.patientId} date=${d.date} (first seen: ${d.duplicateOf})`);

    let done = 0;
    for (const [i, s] of studies.entries()) {
      if (LIMIT && done >= LIMIT) break;
      const prev = ledger.get(s.uid);
      if (prev && ['ingested', 'duplicate'].includes(prev.status)) continue;
      const row = { uid: s.uid, date: s.date, accession: s.accession, patientId: s.patientId, processed_at: new Date().toISOString() };
      if (s.duplicateOf) {
        Object.assign(row, { status: 'duplicate', note: `repeated of ${s.duplicateOf}` });
        ledger.set(s.uid, row); saveLedger(ledger); continue;
      }
      // <YYYYMMDD>_<last 8 digits of the StudyInstanceUID>.zip: lets the study be found again in MedDream and
      // carries no patient name. The API stores this name next to the scores.
      const zipName = `${s.date.replace(/-/g, '')}_${s.uid.replace(/\D/g, '').slice(-8).padStart(8, '0')}.zip`;
      row.zip_name = zipName;
      const zip = path.join(workDir, `raw_${zipName}`); const fixed = path.join(workDir, zipName);
      try {
        await exportStudy(page, s, zip);
        normalizeZip(zip, fixed);
        const r = ingest(fixed);
        const ok = r.full_exams > 0 && !r.mirai_errors;
        Object.assign(row, { status: ok ? 'ingested' : 'check', total_exams: r.total_exams, full_exams: r.full_exams,
          incomplete_exams: r.incomplete_exams, duplicates_removed: r.duplicates_removed, mirai_errors: r.mirai_errors,
          note: ok ? '' : JSON.stringify(r).slice(0, 200) });
        console.log(`[${i + 1}/${studies.length}] ${s.uid.slice(-8)} -> ${row.status} full=${r.full_exams} dup_views=${r.duplicates_removed}`);
      } catch (e) {
        // A dead browser is not a per-study failure: abort without touching the ledger so a supervisor
        // (systemd Restart=on-failure) relaunches and resumes from the ledger.
        if (!browser.isConnected() || /has been closed/.test(String(e.message))) {
          throw new Error(`Browser closed at study ${i + 1}/${studies.length}; aborting to be resumed`);
        }
        Object.assign(row, { status: 'error', note: String(e.message).split('\n')[0].slice(0, 200) });
        console.log(`[${i + 1}/${studies.length}] ${s.uid.slice(-8)} -> ERROR ${row.note}`);
        await login(page).catch(() => {});
      } finally {
        fs.rmSync(zip, { force: true }); fs.rmSync(fixed, { force: true });
      }
      ledger.set(s.uid, row); saveLedger(ledger); done++;
    }
    const counts = {};
    for (const r of ledger.values()) counts[r.status] = (counts[r.status] || 0) + 1;
    console.log('Ledger:', ledgerPath, JSON.stringify(counts));
  } finally {
    await browser.close();
  }
})().catch(e => { console.error('Failed:', e.message); process.exit(1); });
