// 规模压测：把语料按倍数扩充到临时库，测检索延迟与候选规模随体量的变化。
// 用法: node scale-test.mjs <corpus> [--mults 1,2,5,10] [--queries 20] [--k 10]
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CTL = path.join(HERE, 'jwiki.mjs');

const [, , src, ...rest] = process.argv;
if (!src) { console.error('用法: node scale-test.mjs <corpus> [--mults 1,2,5,10] [--queries 20]'); process.exit(2); }
const opt = {};
for (let i = 0; i < rest.length; i++) if (rest[i].startsWith('--')) opt[rest[i].slice(2)] = rest[i + 1] && !rest[i + 1].startsWith('--') ? rest[++i] : true;
const MULTS = String(opt.mults || '1,2,5,10').split(',').map(Number).filter((x) => x > 0);
const NQ = Number(opt.queries || 20);

function walk(d, out = []) {
  if (!fs.existsSync(d)) return out;
  for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    const p = path.join(d, e.name);
    if (e.isDirectory()) walk(p, out); else out.push(p);
  }
  return out;
}
const rawFiles = walk(path.join(src, 'raw'));
const pageFiles = walk(path.join(src, 'wiki'));

// 查询样本：从页面标题与关键词借一批真实问法
const queries = [];
for (const f of pageFiles.slice(0, NQ)) {
  const t = fs.readFileSync(f, 'utf8');
  const fm = (t.match(/^---\n([\s\S]*?)\n---/) || [])[1] || '';
  const title = ((fm.match(/^title:\s*(.+)$/m) || [])[1] || '').replace(/^"|"$/g, '');
  const kws = ((fm.match(/^keywords:\s*(.+)$/m) || [])[1] || '').replace(/^\[|\]$/g, '').split(',').map((s) => s.trim()).filter(Boolean);
  if (title) queries.push(title);
  else if (kws.length) queries.push(kws.slice(0, 2).join(' '));
}
const Q = queries.slice(0, NQ);

const results = [];
for (const mult of MULTS) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), `jwiki-scale-${mult}x-`));
  // corpus.json
  fs.copyFileSync(path.join(src, 'corpus.json'), path.join(tmp, 'corpus.json'));
  // raw 与 wiki 复制 mult 份（每份独立 id，避免重名）
  const manifest = { version: 1, items: [] };
  for (let c = 0; c < mult; c++) {
    for (const f of rawFiles) {
      const base = path.basename(f);
      const m = base.match(/^([A-Z])(\d{3})\s*(.*)$/);
      const srcId = m ? `${m[1]}${m[2]}` : base.replace(/\.md$/, '');
      const title = m ? m[3] : '';
      const newId = c === 0 ? srcId : `${String.fromCharCode(65 + (c % 24))}${String(900 - (c % 900)).padStart(3, '0')}${c}`;
      const dirRel = path.relative(path.join(src, 'raw'), path.dirname(f));
      const dstDir = path.join(tmp, 'raw', dirRel);
      fs.mkdirSync(dstDir, { recursive: true });
      let text = fs.readFileSync(f, 'utf8');
      if (c > 0) text = text.replace(/^(---[\s\S]*?)(\n---)/, (s, a, b) => a.replace(/^(q|id):.*$/m, `$1: ${newId}`) + b);
      const dst = path.join(dstDir, `${newId} ${title}.md`);
      fs.writeFileSync(dst, text, 'utf8');
      manifest.items.push({ q: newId, title, privacy: 'public', path: path.relative(tmp, dst).split(path.sep).join('/') });
    }
    for (const f of pageFiles) {
      const rel = path.relative(path.join(src, 'wiki'), f);
      const dst = path.join(tmp, 'wiki', rel);
      fs.mkdirSync(path.dirname(dst), { recursive: true });
      const text = fs.readFileSync(f, 'utf8');
      fs.writeFileSync(dst, c === 0 ? text : text.replace(/^(title:\s*)(.+)$/m, `$1$2（副本${c}）`), 'utf8');
    }
  }
  fs.writeFileSync(path.join(tmp, 'manifest.json'), JSON.stringify(manifest), 'utf8');

  // 预热一次，再计时
  const time = [];
  let lastCandidates = 0;
  for (const q of Q) {
    const t0 = process.hrtime.bigint();
    const out = execFileSync(process.execPath, [CTL, 'query', tmp, q, '--k', String(opt.k || 10), '--debug'], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
    const ms = Number(process.hrtime.bigint() - t0) / 1e6;
    time.push(ms);
    try { lastCandidates = JSON.parse(out).debug?.候选数 || lastCandidates; } catch {}
  }
  time.sort((a, b) => a - b);
  const p50 = time[Math.floor(time.length * 0.5)];
  const p95 = time[Math.floor(time.length * 0.95)] ?? time[time.length - 1];
  results.push({
    倍数: mult,
    文档数: manifest.items.length + pageFiles.length * mult,
    素材数: manifest.items.length,
    页面数: pageFiles.length * mult,
    候选数: lastCandidates,
    'P50(ms)': +p50.toFixed(0),
    'P95(ms)': +p95.toFixed(0),
    '均值(ms)': +(time.reduce((a, b) => a + b, 0) / time.length).toFixed(0),
    磁盘MB: +(walk(tmp).reduce((s, f) => s + fs.statSync(f).size, 0) / 1e6).toFixed(1),
  });
  fs.rmSync(tmp, { recursive: true, force: true });
  console.error(`完成 ${mult}x：文档 ${results[results.length - 1].文档数}，P50 ${results[results.length - 1]['P50(ms)']}ms`);
}

console.log(JSON.stringify({ 查询数: Q.length, 结果: results }, null, 2));
if (opt.out) fs.writeFileSync(path.resolve(opt.out), JSON.stringify({ 查询数: Q.length, 结果: results }, null, 2) + '\n', 'utf8');
