// 暂存页归位：把错投到某暂存页的证据，按"它真正的目标页"重新分配。
// 用法:
//   node refile-staging.mjs <corpus> <父页名> [--min 0.40] [--dry-run|--write]
//   node refile-staging.mjs <corpus> --all [--min 0.40] [--dry-run|--write]
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CTL = path.join(HERE, 'jwiki.mjs');
const [, , dir, ...rest] = process.argv;
if (!dir) { console.error('用法见文件头'); process.exit(2); }
const opt = {};
const pos = [];
for (let i = 0; i < rest.length; i++) {
  if (rest[i].startsWith('--')) opt[rest[i].slice(2)] = rest[i + 1] && !rest[i + 1].startsWith('--') ? rest[++i] : true;
  else pos.push(rest[i]);
}
const MIN = Number(opt.min || 0.4);
const WRITE = Boolean(opt.write);

function walk(d, out = []) {
  if (!fs.existsSync(d)) return out;
  for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    const p = path.join(d, e.name);
    if (e.isDirectory()) walk(p, out); else if (e.name.endsWith('.md')) out.push(p);
  }
  return out;
}
const parse = (file) => {
  const t = fs.readFileSync(file, 'utf8');
  const fm = (t.match(/^---\n([\s\S]*?)\n---/) || [])[1] || '';
  return { fm, body: t.replace(/^---\n[\s\S]*?\n---\n?/, ''), file };
};
const evRe = /^-\s+\*\*([A-Z]\d{3})\*\*｜.*｜「(.+)」\s*$/;
// 归一化：把任意层级的暂存页名剥回主页面名，防止再拼出 X·待整合素材·待整合素材
const MAIN = (n) => String(n || '').replace(/(·待整合素材)+$/, '');

const stages = walk(path.join(dir, 'wiki'))
  .filter((f) => path.basename(f, '.md').endsWith('·待整合素材'))
  .filter((f) => opt.all || path.basename(f, '.md') === `${pos[0]}·待整合素材`);
if (!stages.length) { console.error('没有匹配的暂存页'); process.exit(2); }

// 缓存 classify 结果，同一素材只判定一次
const clsCache = new Map();
const classify = (id) => {
  if (clsCache.has(id)) return clsCache.get(id);
  let r = null;
  try { r = JSON.parse(execFileSync(process.execPath, [CTL, 'classify', dir, id], { encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 })); } catch { r = null; }
  // 暂存页本身也可能被 match 到，统一去掉后缀再比较
  const raw = r?.match?.page || null;
  const v = { page: raw ? MAIN(raw) : null, score: r?.match?.score || 0 };
  clsCache.set(id, v);
  return v;
};

const report = [];
for (const sf of stages) {
  const parentName = MAIN(path.basename(sf, '.md'));
  const st = parse(sf);
  const lines = st.body.split('\n');
  const rows = [];
  for (const l of lines) {
    const m = l.match(evRe);
    if (!m) continue;
    const [_, id, quote] = m;
    const c = classify(id);
    let verdict;
    if (c.page === parentName) verdict = '保留（本来就对）';
    else if (c.page && c.score >= MIN) verdict = '归位→' + c.page;
    else verdict = '孤立（无合适父页）';
    rows.push({ id, quote, best: c.page, score: +c.score.toFixed(3), verdict });
  }
  const keep = rows.filter((r) => r.verdict.startsWith('保留'));
  const move = rows.filter((r) => r.verdict.startsWith('归位'));
  const orphan = rows.filter((r) => r.verdict.startsWith('孤立'));
  report.push({
    暂存页: path.basename(sf, '.md'), 父页: parentName, 证据: rows.length,
    保留: keep.length, 需归位: move.length, 孤立: orphan.length,
    归位目标: [...new Set(move.map((r) => r.best))].slice(0, 6),
    样例: move.slice(0, 3).map((r) => ({ id: r.id, 分数: r.score, 去往: r.best })),
  });

  if (!WRITE) continue;

  // 1) 归位：并入真正的父页暂存页（目标名统一剥到主页面，避免再套一层）
  const movedIds = new Set();
  for (const r of move) {
    const dest = `${MAIN(r.best)}·待整合素材`;
    if (dest === `${parentName}·待整合素材`) continue;   // 同一页，无需搬
    try {
      execFileSync(process.execPath, [CTL, 'apply', dir, r.id, '--to', dest], { encoding: 'utf8' });
      movedIds.add(r.id);
    } catch { /* 目标页可能不存在，跳过 */ }
  }
  // 2) 孤立：留原处并打标，不强行搬
  const keptLines = lines.filter((l) => { const m = l.match(evRe); return !(m && movedIds.has(m[1])); });
  const remainIds = [...new Set((keptLines.join('\n').match(/[A-Z]\d{3}/g) || []))];
  const fm = st.fm.replace(/^sources:.*$/m, `sources: [${remainIds.map((x) => `"${x}"`).join(', ')}]`);
  fs.writeFileSync(sf, `---\n${fm}\n---\n\n${keptLines.join('\n').replace(/\n+$/, '')}\n`, 'utf8');
}

console.log(JSON.stringify({
  模式: WRITE ? '写入' : 'dry-run',
  门限: MIN,
  汇总: {
    暂存页: report.length,
    证据: report.reduce((s, x) => s + x.证据, 0),
    保留: report.reduce((s, x) => s + x.保留, 0),
    需归位: report.reduce((s, x) => s + x.需归位, 0),
    孤立: report.reduce((s, x) => s + x.孤立, 0),
  },
  明细: report,
}, null, 2));
