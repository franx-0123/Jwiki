// 簇级形态判定：把未编译素材按"归属页 / 域 + 主题重叠"聚成簇，
// 簇内存量 ≥ N 条时，把簇拼成一篇"虚拟文档"跑形态识别，输出建议骨架 + 理由 + 置信度。
// 这是"入库不判形态、簇成型才判形态"的实现。
// 用法: node cluster-format.mjs <corpusDir> [--min 3] [--top 12] [--write]
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DETECT = path.join(HERE, 'format-detect.mjs');
const CTL = path.join(HERE, 'jwiki.mjs');

const [, , dir, ...rest] = process.argv;
if (!dir) { console.error('用法: node cluster-format.mjs <corpusDir> [--min 3] [--top 12] [--write]'); process.exit(2); }
const opt = {};
for (let i = 0; i < rest.length; i++) if (rest[i].startsWith('--')) opt[rest[i].slice(2)] = rest[i + 1] && !rest[i + 1].startsWith('--') ? rest[++i] : true;
const MIN = Number(opt.min || 3);
const TOP = Number(opt.top || 12);
const WRITE = Boolean(opt.write);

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
const jaccard = (a, b) => { if (!a.size || !b.size) return 0; let n = 0; for (const x of a) if (b.has(x)) n++; return n / (a.size + b.size - n); };

// 已引用的素材
const pages = walk(path.join(dir, 'wiki')).map((f) => {
  const t = fs.readFileSync(f, 'utf8');
  const fm = (t.match(/^---\n([\s\S]*?)\n---/) || [])[1] || '';
  return {
    name: path.basename(f, '.md'), file: f,
    sources: [...((fm.match(/^sources:\s*(.+)$/m) || [])[1] || '').matchAll(/[A-Z]\d{3}/g)].map((m) => m[0]),
  };
});
const cited = new Set(pages.flatMap((p) => p.sources));

const items = manifest.items.map((it) => {
  const abs = path.join(dir, it.file);
  const body = fs.existsSync(abs) ? fs.readFileSync(abs, 'utf8').replace(/^---\n[\s\S]*?\n---\n?/, '') : '';
  return { ...it, body, tokens: tokenize(`${it.title || ''} ${body}`) };
}).filter((it) => !cited.has(it.id) && it.privacy === 'public');

// 按域分桶，桶内按关键词重叠聚类（贪心，阈值 0.12）
const clusters = [];
for (const it of items) {
  let placed = false;
  for (const c of clusters) {
    if (c.domain !== it.domain) continue;
    if (jaccard(it.tokens, c.tokens) >= 0.12) { c.items.push(it); for (const t of it.tokens) c.tokens.add(t); placed = true; break; }
  }
  if (!placed) clusters.push({ domain: it.domain, items: [it], tokens: new Set(it.tokens) });
}

const ready = clusters.filter((c) => c.items.length >= MIN)
  .map((c) => {
    // 逐条判定再投票（把多条拼成一篇会把各条的编号列表误读成"操作步骤"）
    const votes = new Map();
    const labels = new Map();
    const perItem = [];
    for (const it of c.items) {
      const tmp = path.join(HERE, `.tmp-cluster-${Date.now()}-${Math.random().toString(36).slice(2)}.md`);
      fs.writeFileSync(tmp, it.body, 'utf8');
      let d;
      try {
        d = JSON.parse(execFileSync(process.execPath, [DETECT, dir, tmp], { encoding: 'utf8' }));
      } finally { fs.unlinkSync(tmp); }
      perItem.push({ id: it.id, type: d.type, confidence: d.confidence });
      const w = 1 + d.confidence;
      votes.set(d.type, (votes.get(d.type) || 0) + w);
      labels.set(d.type, d.label);
    }
    const ranked = [...votes.entries()].sort((a, b) => b[1] - a[1]);
    const totalWeight = ranked.reduce((s, [, v]) => s + v, 0) || 1;
    const topType = ranked[0][0];
    const share = +(ranked[0][1] / totalWeight).toFixed(2);
    return {
      domain: c.domain, count: c.items.length, ids: c.items.map((i) => i.id),
      sampleTitles: c.items.map((i) => (i.title || '').slice(0, 24)).slice(0, 4),
      suggested: topType,
      suggestedLabel: labels.get(topType) || topType,
      agreeCount: perItem.filter((p) => p.type === topType).length,
      share,
      needsReview: share < 0.6,
      perItem,
    };
  })
  .sort((a, b) => b.count - a.count)
  .slice(0, TOP);

console.log(JSON.stringify({
  corpus: cfg.name,
  uncoveredPublic: items.length,
  clustersTotal: clusters.length,
  clustersReady: clusters.filter((c) => c.items.length >= MIN).length,
  minSize: MIN,
  proposals: ready,
}, null, 2));

if (WRITE) {
  const out = path.join(dir, 'review', '簇级形态建议.json');
  fs.writeFileSync(out, JSON.stringify({ generatedAt: new Date().toISOString(), minSize: MIN, proposals: ready }, null, 2) + '\n', 'utf8');
  console.log(`\n已写入 ${out}`);
}
