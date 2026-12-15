// Live progress viewer for monthly_ingest.js. Read-only: parses ledger.csv and run.log.
// Usage: node progress_viewer.js  (env: PORT=8899, RUN=2026-01-01_2026-01-31)
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

const PORT = Number(process.env.PORT || 8899);
// RUN pins a run; without it the viewer follows the most recently updated ledger (the month being processed).
const outRoot = path.join(__dirname, 'output');
function currentRun() {
  if (process.env.RUN) return process.env.RUN;
  const runs = fs.existsSync(outRoot) ? fs.readdirSync(outRoot).filter(d => fs.existsSync(path.join(outRoot, d, 'ledger.csv'))) : [];
  runs.sort((a, b) => fs.statSync(path.join(outRoot, b, 'ledger.csv')).mtimeMs - fs.statSync(path.join(outRoot, a, 'ledger.csv')).mtimeMs);
  return runs[0] || '2026-01-01_2026-01-31';
}

function parseLine(line) {
  return (line.match(/("([^"]|"")*"|[^,]*)(,|$)/g) || []).map(c => c.replace(/,$/, '').replace(/^"|"$/g, '').replace(/""/g, '"'));
}

function progress() {
  const RUN = currentRun(); const dir = path.join(outRoot, RUN);
  const counts = {}; const recent = [];
  const ledger = path.join(dir, 'ledger.csv');
  if (fs.existsSync(ledger)) {
    const lines = fs.readFileSync(ledger, 'utf8').replace(/^﻿/, '').split('\n').slice(1).filter(l => l.trim());
    for (const l of lines) {
      const c = parseLine(l);
      counts[c[4]] = (counts[c[4]] || 0) + 1;
      recent.push({ uid: c[0].slice(-10), date: c[1], status: c[4], note: c[10], at: c[11] });
    }
  }
  let total = 0;
  const log = path.join(dir, 'run.log');
  if (fs.existsSync(log)) {
    const m = fs.readFileSync(log, 'utf8').match(/\(MG\): (\d+)/);
    if (m) total = Number(m[1]);
  }
  const totalFile = path.join(dir, 'total.txt');
  if (!total && fs.existsSync(totalFile)) total = Number(fs.readFileSync(totalFile, 'utf8')) || 0;
  const done = Object.values(counts).reduce((a, b) => a + b, 0);
  return { run: RUN, total, done, counts, recent: recent.slice(-12).reverse() };
}

const PAGE = `<!doctype html><meta charset="utf-8"><title>MIRAI ingest progress</title>
<style>body{font:15px system-ui;background:#111;color:#eee;max-width:760px;margin:30px auto;padding:0 16px}
.bar{background:#333;border-radius:8px;height:26px;overflow:hidden}.fill{background:#e91e4d;height:100%;transition:width .5s}
.k{display:flex;gap:14px;margin:16px 0;flex-wrap:wrap}.k div{background:#1c1c1c;padding:10px 16px;border-radius:8px}
.k b{display:block;font-size:24px}table{width:100%;border-collapse:collapse}td{padding:4px 8px;border-bottom:1px solid #2a2a2a}
.ingested{color:#4caf50}.error,.check{color:#ff9800}.duplicate{color:#90a4ae}</style>
<h2 id="t">MIRAI ingest</h2><div class="bar"><div class="fill" id="f" style="width:0"></div></div>
<div class="k" id="k"></div><table id="r"></table>
<script>
async function tick(){const p=await (await fetch('/api/progress')).json();
const pct=p.total?(p.done/p.total*100):0;
document.getElementById('t').textContent='MIRAI ingest '+p.run+' - '+p.done+' / '+p.total+' ('+pct.toFixed(1)+'%)';
document.getElementById('f').style.width=pct+'%';
document.getElementById('k').innerHTML=Object.entries(p.counts).map(([s,n])=>'<div><b class="'+s+'">'+n+'</b>'+s+'</div>').join('');
document.getElementById('r').innerHTML=p.recent.map(r=>'<tr><td>'+r.at.slice(11,19)+'</td><td>'+r.date+'</td><td>..'+r.uid+'</td><td class="'+r.status+'">'+r.status+'</td><td>'+(r.note||'')+'</td></tr>').join('');}
tick();setInterval(tick,3000);
</script>`;

http.createServer((req, res) => {
  if (req.url === '/api/progress') {
    res.writeHead(200, { 'content-type': 'application/json' });
    return res.end(JSON.stringify(progress()));
  }
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
  res.end(PAGE);
}).listen(PORT, '127.0.0.1', () => console.log(`Viewer: http://localhost:${PORT}`));
