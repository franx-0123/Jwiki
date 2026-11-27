// 保守拒答归因：sufficient=true 但模型答"没有依据"的样本，逐条判是"页面缺可引用结论"还是"检索选错页"。
// 用法: node analyze-refusals.mjs <corpus> --answers review/答案-模型-全量.jsonl --cases review/检索评测集.json
import fs from 'node:fs';
import path from 'node:path';

const [, , dir, ...rest] = process.argv;
if (!dir) { console.error('用法: node analyze-refusals.mjs <corpus> --answers <jsonl> --cases <json>'); process.exit(2); }
const opt = {};
for (let i = 0; i < rest.length; i++) if (rest[i].startsWith('--')) opt[rest[i].slice(2)] = rest[i + 1] && !rest[i + 1].startsWith('--') ? rest[++i] : true;

const answers = fs.readFileSync(path.join(dir, opt.answers), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
const cases = new Map((JSON.parse(fs.readFileSync(path.join(dir, opt.cases), 'utf8')).cases || []).map((c) => [c.q, c]));

function walk(d, out = []) {
  if (!fs.existsSync(d)) return out;
  for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    const p = path.join(d, e.name);
    if (e.isDirectory()) walk(p, out); else if (e.name.endsWith('.md')) out.push(p);
  }
  return out;
}
const pageByName = new Map();
for (const f of walk(path.join(dir, 'wiki'))) {
  const t = fs.readFileSync(f, 'utf8');
  const body = t.replace(/^---\n[\s\S]*?\n---\n?/, '');
  const quotes = (body.match(/「[^」]+」/g) || []).length;
  const cites = (body.match(/（[A-Z]\d{3}[：:]/g) || []).length + (body.match(/」（[A-Z]\d{3}）/g) || []).length;
  pageByName.set(path.basename(f, '.md'), { quotes, cites, chars: body.length });
}

const saysNo = (r) => /没有找到可靠依据|没有可靠依据|无法确认/.test(r.answer || '');
const rows = [];
for (const r of answers) {
  if (r.sufficient !== true || !saysNo(r)) continue;
  const c = cases.get(r.q) || {};
  const expected = Array.isArray(c.expects) ? c.expects : (c.expect ? [c.expect] : []);
  const retrieved = r.retrieved || [];
  const expectedInTop = expected.filter((e) => retrieved.includes(e));
  const firstExpectedRank = expectedInTop.length ? Math.min(...expectedInTop.map((e) => retrieved.indexOf(e) + 1)) : null;
  const citeCount = Math.max(0, ...retrieved.map((p) => pageByName.get(p)?.cites || 0));
  let 归因;
  if (!expected.length) 归因 = '样本无期望页（对抗/歧义类）';
  else if (firstExpectedRank === null) 归因 = '检索选错页（期望页未进前 3）';
  else if (citeCount === 0) 归因 = '页面缺可引用结论（无带 id 的引文）';
  else if (firstExpectedRank > 1) 归因 = '排序不佳（期望页在第 2–3 位，首位页无可引用内容）';
  else 归因 = '资料相关但不足以作答（内容缺口）';
  rows.push({ q: r.q, 归因, 期望页: expected.join(' / ') || '—', 期望页名次: firstExpectedRank ?? '未进前3', 召回页: retrieved.slice(0, 3).join(' / '), 最多引文数: citeCount });
}

const tally = rows.reduce((m, r) => (m[r.归因] = (m[r.归因] || 0) + 1, m), {});
console.log(JSON.stringify({ 保守拒答总数: rows.length, 归因分布: tally, 明细: rows }, null, 2));
if (opt.out) fs.writeFileSync(path.join(dir, opt.out), JSON.stringify({ 归因分布: tally, 明细: rows }, null, 2) + '\n', 'utf8');
