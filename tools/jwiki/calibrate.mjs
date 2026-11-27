// 标定：用"已被人引用的素材"作正样本、未被引用的随机素材作负样本，
// 反推 M（归属匹配）的分布与建议阈值。
// 用法: node calibrate.mjs <corpusDir> [负样本数]
import fs from 'node:fs';
import path from 'node:path';

const [, , dir, negArg] = process.argv;
const NEG = Number(negArg || 120);
const cfg = JSON.parse(fs.readFileSync(path.join(dir, 'corpus.json'), 'utf8'));
const manifest = JSON.parse(fs.readFileSync(path.join(dir, cfg.manifestFile || 'manifest.json'), 'utf8'));

function walk(d, out = []) {
  if (!fs.existsSync(d)) return out;
  for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    const p = path.join(d, e.name);
    if (e.isDirectory()) walk(p, out); else if (e.name.endsWith('.md')) out.push(p);
  }
  return out;
}
function tokenize(s) {
  const out = new Set();
  for (const w of String(s).split(/[\s，。、；：？！,.;:?!（）()\[\]{}"'“”‘’「」<>《》/\\|—–\-]+/)) {
    if (!w) continue;
    if (/[\u4e00-\u9fa5]/.test(w)) { if (w.length <= 4) out.add(w); for (let i = 0; i + 2 <= w.length; i++) out.add(w.slice(i, i + 2)); }
    else if (w.length >= 2) out.add(w.toLowerCase());
  }
  return out;
}
const coverage = (a, b) => { if (!a.size) return 0; let n = 0; for (const x of a) if (b.has(x)) n++; return n / a.size; };

// 页面索引（与 jwiki.mjs 的 buildPageIndex 口径一致）
const pages = walk(path.join(dir, 'wiki')).map((f) => {
  const t = fs.readFileSync(f, 'utf8');
  const fm = (t.match(/^---\n([\s\S]*?)\n---/) || [])[1] || '';
  const body = t.replace(/^---\n[\s\S]*?\n---\n?/, '');
  const title = (fm.match(/^title:\s*(.+)$/m) || [])[1] || path.basename(f, '.md');
  const topics = (fm.match(/^topics:\s*(.+)$/m) || [])[1] || '';
  const kwLine = (fm.match(/^keywords:\s*(.+)$/m) || [])[1] || '';
  let keywords = [...kwLine.matchAll(/[^\s,\[\]"']+/g)].map((m) => m[0]).filter((k) => k.length >= 2);
  if (!keywords.length) {
    const seg = `${title.replace(/[（(].*?[)）]/g, '')} ${topics}`
      .split(/[\s，,、;；:：\-—()（）\[\]【】]+|与|和|及|跟/).map((w) => w.trim())
      .filter((w) => w.length >= 2 && !/^(的|之|等|类)$/.test(w));
    keywords = [...new Set(seg)].slice(0, 8);
  }
  return {
    name: path.basename(f, '.md'), title, keywords,
    domain: (topics.match(/[^\s,\[\]]+/) || [])[0] || path.basename(path.dirname(f)),
    tokens: tokenize(`${title} ${topics} ${body}`),
    sources: [...((fm.match(/^sources:\s*(.+)$/m) || [])[1] || '').matchAll(/[A-Z]\d{3}/g)].map((m) => m[0]),
  };
});

function Mof(body, p) {
  const matTokens = tokenize(body);
  const hits = p.keywords.filter((k) => body.includes(k) || matTokens.has(k));
  const kwHit = p.keywords.length ? hits.length / p.keywords.length : 0;
  const bodyCov = Math.min(1, coverage(matTokens, p.tokens) / 0.35);
  const sameDomain = (p.domain || '') === (p.domain || '') ? 1 : 1; // 单列举口径：同域按 1
  return +(0.6 * kwHit + 0.3 * bodyCov + 0.1 * sameDomain).toFixed(3);
}

const byId = new Map(manifest.items.map((i) => [i.id, i]));
const readBody = (it) => {
  const abs = path.join(dir, it.file);
  return fs.existsSync(abs) ? fs.readFileSync(abs, 'utf8').replace(/^---\n[\s\S]*?\n---\n?/, '') : '';
};

// 正样本：每条被引用的素材 vs 引用它的页面
const pos = [];
for (const p of pages) for (const sid of p.sources) {
  const it = byId.get(sid); if (!it) continue;
  pos.push({ id: sid, page: p.name, M: Mof(readBody(it), p) });
}
// 负样本：未被引用的素材 vs 它"最像"的页面（取最大 M）
const cited = new Set(pos.map((x) => x.id));
const uncited = manifest.items.filter((i) => !cited.has(i.id));
const step = Math.max(1, Math.floor(uncited.length / NEG));
const neg = [];
for (let i = 0; i < uncited.length; i += step) {
  const it = uncited[i]; const body = readBody(it);
  let best = 0; let bestPage = null;
  for (const p of pages) { const m = Mof(body, p); if (m > best) { best = m; bestPage = p.name; } }
  neg.push({ id: it.id, page: bestPage, M: best });
  if (neg.length >= NEG) break;
}

const pct = (arr, q) => { const s = [...arr].sort((a, b) => a - b); return s.length ? s[Math.min(s.length - 1, Math.max(0, Math.floor(q * (s.length - 1))))] : null; };
const posM = pos.map((x) => x.M); const negM = neg.map((x) => x.M);

// 扫阈值：在"漏判正样本"与"误收负样本"之间取平衡
const grid = [];
for (let th = 0.2; th <= 0.8; th += 0.05) {
  const tp = posM.filter((m) => m >= th).length;
  const fp = negM.filter((m) => m >= th).length;
  grid.push({ threshold: +th.toFixed(2), positiveRecall: +(tp / pos.length).toFixed(3), negativeLeak: +(fp / neg.length).toFixed(3) });
}
// 建议阈值：以"保住 ≥90% 已知正样本"为准。
// 注意：负样本取自"尚未编译"的素材，同质语料里它们本身也是相关内容，
// 所以不能用它们算精度——只用来观察分布差异。
const pick = [...grid].filter((g) => g.positiveRecall >= 0.90).sort((a, b) => b.threshold - a.threshold)[0]
  || grid[0];

console.log(JSON.stringify({
  corpus: cfg.name,
  positivePairs: pos.length,
  negativeSamples: neg.length,
  positives: { min: pct(posM, 0), p10: pct(posM, 0.1), p25: pct(posM, 0.25), median: pct(posM, 0.5), p75: pct(posM, 0.75), max: pct(posM, 1) },
  negatives: { min: pct(negM, 0), p25: pct(negM, 0.25), median: pct(negM, 0.5), p75: pct(negM, 0.75), p90: pct(negM, 0.9), max: pct(negM, 1) },
  sweep: grid,
  suggested: { mMerge: pick.threshold, reason: `保住 ${(pick.positiveRecall * 100).toFixed(0)}% 已知正样本；此时未编译样本误入率 ${(pick.negativeLeak * 100).toFixed(0)}%（该数字偏保守，因未编译样本多数仍是相关内容）` },
  currentConfig: cfg.routing,
}, null, 2));
