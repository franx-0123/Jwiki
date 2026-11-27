// L5 端到端校验（不依赖大模型）：
//   --generate 用"抽取式基线"按检索结果拼答案（只搬页面里带 id 的逐字引用）
//   --check    校验答案协议：引用是否来自检索结果、引文能否在素材里逐字找到、该拒时是否拒
// 也可用 --check 校验真实模型产出的答案（按同一 JSONL 格式）。
//
// 用法:
//   node answer-eval.mjs <corpus> --generate review/评测集.json --out review/答案.jsonl [--limit 60]
//   node answer-eval.mjs <corpus> --check review/答案.jsonl [--out review/答案校验.json]
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CTL = path.join(HERE, 'jwiki.mjs');

const [, , dir, ...rest] = process.argv;
if (!dir) { console.error('用法见文件头'); process.exit(2); }
const opt = {};
for (let i = 0; i < rest.length; i++) if (rest[i].startsWith('--')) opt[rest[i].slice(2)] = rest[i + 1] && !rest[i + 1].startsWith('--') ? rest[++i] : true;

function walk(d, out = []) {
  if (!fs.existsSync(d)) return out;
  for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    const p = path.join(d, e.name);
    if (e.isDirectory()) walk(p, out); else out.push(p);
  }
  return out;
}

// 素材原文缓存：id → 正文
const rawCache = new Map();
function rawText(id) {
  if (rawCache.has(id)) return rawCache.get(id);
  const f = walk(path.join(dir, 'raw')).find((p) => path.basename(p).startsWith(id + ' '));
  const t = f ? fs.readFileSync(f, 'utf8').replace(/^---\n[\s\S]*?\n---\n?/, '') : '';
  rawCache.set(id, t);
  return t;
}

const norm = (s) => s.replace(/\s+/g, '').replace(/[「」""'']/g, '');

// 从页面正文里抽出"带 id 的逐字引用"
function extractRefs(body) {
  const out = [];
  const reA = /（([A-Z]\d{3})[：:]\s*「([^」]+)」）/g;   // （Q123：「…」）
  const reB = /「([^」]+)」（([A-Z]\d{3})）/g;            // 「…」（Q123）
  let m;
  while ((m = reA.exec(body))) out.push({ id: m[1], quote: m[2] });
  while ((m = reB.exec(body))) out.push({ id: m[2], quote: m[1] });
  return out;
}

if (opt.generate) {
  const suitePath = path.isAbsolute(opt.generate) ? opt.generate : path.join(dir, opt.generate);
  const cases = JSON.parse(fs.readFileSync(suitePath, 'utf8')).cases || [];
  const limit = Number(opt.limit || cases.length);
  const lines = [];
  for (const c of cases.slice(0, limit)) {
    const r = JSON.parse(execFileSync(process.execPath, [CTL, 'query', dir, c.q, '--k', '3'], { encoding: 'utf8' }));
    const retrieved = (r.pages || []).map((p) => p.id);
    let answer, refs = [];
    if (r.sufficient === false) {
      answer = '知识库中没有找到可靠依据，建议补充资料或咨询专业人士。';
    } else {
      for (const p of (r.pages || []).slice(0, 2)) {
        const np = path.join(dir, p.file);
        if (!fs.existsSync(np)) continue;
        const body = fs.readFileSync(np, 'utf8');
        const rs = extractRefs(body).slice(0, 2);
        for (const x of rs) { refs.push(x); }
      }
      answer = (r.pages || []).slice(0, 2).map((p) => `- 关于「${p.title}」：` + (refs.filter((x) => rawText(x.id)).slice(0, 2).map((x) => `「${x.quote}」（${x.id}）`).join('；') || '（该页暂无可引用的逐字结论）')).join('\n');
      if (!refs.length) answer = '该主题在库中有相关页面，但没有可逐字引用的结论。';
    }
    // 记录"该答案可用的来源集合"：命中页面的 sources（用于校验引用是否来自检索结果）
    const retrievedSources = new Set();
    for (const p of (r.pages || []).slice(0, 2)) {
      const np0 = path.join(dir, p.file);
      if (!fs.existsSync(np0)) continue;
      const fm0 = (fs.readFileSync(np0, "utf8").match(/^---\n([\s\S]*?)\n---/) || [])[1] || "";
      for (const id of (fm0.match(/[A-Z]\d{3}/g) || [])) retrievedSources.add(id);
    }
    lines.push(JSON.stringify({ q: c.q, kind: c.kind, sufficient: r.sufficient, retrieved, retrievedSources: [...retrievedSources], answer, refs }));
  }
  const out = path.isAbsolute(opt.out) ? opt.out : path.join(dir, opt.out);
  fs.writeFileSync(out, lines.join('\n') + '\n', 'utf8');
  console.log(`已生成 ${lines.length} 条答案：${out}`);
  process.exit(0);
}

if (opt.check) {
  const p = path.isAbsolute(opt.check) ? opt.check : path.join(dir, opt.check);
  const rows = fs.readFileSync(p, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  const stats = { 合计: rows.length, 引用总数: 0, 引用合法: 0, 引用逐字命中: 0, 应拒而拒: 0, 应拒总数: 0, 保守拒答: 0, 有引用作答: 0, 无引用作答: 0, 空答案: 0 };
  const bad = [];
  for (const r of rows) {
    const refs = r.refs || [];
    stats.引用总数 += refs.length;
    if (!r.answer || !r.answer.trim()) stats.空答案++;
    const saysNo = /没有找到可靠依据|没有可靠依据|无法确认/.test(r.answer || '');
    if (r.sufficient === false) {
      stats.应拒总数++;
      if (saysNo) stats.应拒而拒++;
    } else if (saysNo) stats.保守拒答++;
    else if (!refs.length) stats.无引用作答++;
    else stats.有引用作答++;
    for (const x of refs) {
      const inRetrieved = (r.retrieved || []).includes(x.id) || (r.retrievedSources || []).includes(x.id);
      const src = rawText(x.id);
      const verbatim = src && norm(src).includes(norm(x.quote));
      if (inRetrieved) stats.引用合法++;
      if (verbatim) stats.引用逐字命中++;
      if (!verbatim || !inRetrieved) bad.push({ q: r.q, id: x.id, inRetrieved, verbatim, quote: x.quote.slice(0, 40) });
    }
  }
  const pct = (a, b) => ((b ? (a / b) * 100 : 100).toFixed(1) + '%');
  const report = {
    合计: stats.合计,
    引用合法率: pct(stats.引用合法, stats.引用总数),
    引用逐字率: pct(stats.引用逐字命中, stats.引用总数),
    应答有引用率: pct(stats.有引用作答, stats.有引用作答 + stats.无引用作答),
    拒答一致率: pct(stats.应拒而拒, stats.应拒总数),
    空答案: stats.空答案,
    保守拒答: stats.保守拒答,
    无引用作答: stats.无引用作答,
    问题明细: bad.slice(0, 10),
  };
  console.log(JSON.stringify(report, null, 2));
  if (opt.out) {
    const o = path.isAbsolute(opt.out) ? opt.out : path.join(dir, opt.out);
    fs.writeFileSync(o, JSON.stringify(report, null, 2) + '\n', 'utf8');
    console.log('已写入 ' + o);
  }
  process.exit(0);
}

console.error('需要 --generate 或 --check'); process.exit(2);
