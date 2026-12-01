// 导出星云动画所需数据：节点/边/预置查询的真实检索路径，全部内嵌进单文件 HTML。
// 用法: node export-nebula.mjs <corpus> [--queries "问1|问2|…"] [--out 文件]
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CTL = path.join(HERE, 'jwiki.mjs');
const [, , dir, ...rest] = process.argv;
if (!dir) { console.error('用法: node export-nebula.mjs <corpus> [--queries "a|b"] [--out f.html]'); process.exit(2); }
// 库名从 corpus.json 取，避免把某个项目名硬编码进通用工具
const KB_NAME = (() => {
  try { return JSON.parse(fs.readFileSync(path.join(dir, 'corpus.json'), 'utf8')).name || path.basename(dir); }
  catch { return path.basename(dir); }
})();
const opt = {};
for (let i = 0; i < rest.length; i++) if (rest[i].startsWith('--')) opt[rest[i].slice(2)] = rest[i + 1] && !rest[i + 1].startsWith('--') ? rest[++i] : true;
const OUT = opt.out || path.join(dir, '..', 'nebula-demo.html');

function walk(d, out = []) {
  if (!fs.existsSync(d)) return out;
  for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    const p = path.join(d, e.name);
    if (e.isDirectory()) walk(p, out); else if (e.name.endsWith('.md')) out.push(p);
  }
  return out;
}
const fmOf = (t) => { const m = t.match(/^---\n([\s\S]*?)\n---/); return m ? m[1] : ''; };
const field = (fm, k) => {
  const m = fm.match(new RegExp(`^${k}:\\s*(.*)$`, 'm'));
  return m ? m[1].trim() : '';
};
const arr = (s) => {
  const t = String(s).replace(/^\[|\]$/g, '').trim();
  if (!t) return [];
  return t.split(',').map((x) => x.trim().replace(/^["']|["']$/g, '')).filter(Boolean);
};

const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
// 清单字段是 q（不是 id）；兼容两种写法
const raws = (manifest.items || [])
  .map((x) => ({ ...x, id: x.q || x.id }))
  .filter((x) => x.id && x.privacy === 'public');

const pageFiles = walk(path.join(dir, 'wiki')).filter((f) => {
  const b = path.basename(f, '.md');
  return !b.includes('·待整合素材') && !b.startsWith('_');
});
const pages = [];
for (const f of pageFiles) {
  const t = fs.readFileSync(f, 'utf8');
  const fm = fmOf(t);
  const body = t.replace(/^---\n[\s\S]*?\n---\n?/, '');
  const title = field(fm, 'title') || path.basename(f, '.md');
  const topics = arr(field(fm, 'topics'));
  const sources = arr(field(fm, 'sources'));
  const links = [...new Set([...body.matchAll(/\[\[([^\]|]+)/g)].map((m) => m[1].trim()))];
  pages.push({ title, name: path.basename(f, '.md'), dir: path.basename(path.dirname(f)), topics, sources, links, body });
}

// ---------- 节点与边 ----------
const W = 2000, H = 1200, cx = W / 2, cy = H / 2;
const nodes = [], edges = [];
const domains = [...new Set(pages.map((p) => p.topics[0] || p.dir))];
const DOM_COLORS = ['#5eead4', '#7dd3fc', '#c4b5fd', '#fda4af', '#fcd34d', '#86efac', '#f0abfc', '#93c5fd'];

nodes.push({ id: '__hub__', t: 'hub', label: `${KB_NAME} · jwiki`, x: cx, y: cy, r: 15, c: '#ffffff' });

// 域扇区按"页面数"加权分配，避免小域占满大扇区、大域挤成一点
const byDomain = new Map();
pages.forEach((p) => { const d = p.topics[0] || p.dir; if (!byDomain.has(d)) byDomain.set(d, []); byDomain.get(d).push(p); });
const domSpan = new Map();
let acc = -Math.PI / 2;
for (const d of domains) {
  const n = (byDomain.get(d) || []).length || 1;
  const span = (n / Math.max(1, pages.length)) * Math.PI * 2;
  domSpan.set(d, { start: acc, span });
  acc += span;
}
domains.forEach((d, i) => {
  const { start, span } = domSpan.get(d);
  const a = start + span / 2;
  nodes.push({
    id: 'D:' + d, t: 'domain', label: d, domain: d,
    x: cx + Math.cos(a) * 300, y: cy + Math.sin(a) * 300, r: 7,
    c: DOM_COLORS[i % DOM_COLORS.length],
  });
  edges.push({ s: '__hub__', t: 'D:' + d, k: 'tree' });
});

let pi = 0;
const jr = (i) => { const s = Math.sin(i * 127.1 + 311.7) * 43758.5453; return s - Math.floor(s); };
for (const d of domains) {
  const { start, span } = domSpan.get(d);
  const list = byDomain.get(d) || [];
  list.forEach((p, j) => {
    const base = list.length === 1
      ? start + span / 2
      : start + span * (0.14 + 0.72 * (j / (list.length - 1)));
    const a = base + (jr(pi + 7) - 0.5) * 0.13;      // 角度抖动，打破规整同心环
    const rad = 455 + jr(pi) * 120;                   // 半径抖动，形成星云厚度
    const id = 'P:' + p.name;   // 用文件名：query 返回的 id 就是文件名，title 可能含空格/顿号差异
    nodes.push({
      id, t: 'page', label: p.title, domain: d,
      x: cx + Math.cos(a) * rad, y: cy + Math.sin(a) * rad,
      r: 3.4 + Math.min(4.2, Math.sqrt(p.sources.length) * 0.62),
      c: '#e8f6ff', sources: p.sources.length, links: p.links.length,
    });
    edges.push({ s: 'D:' + d, t: id, k: 'tree' });
    p.links.forEach((l) => { if (pages.some((q) => q.name === l)) edges.push({ s: id, t: 'P:' + l, k: 'link' }); });
    pi++;
  });
}

// ---------- 局部松弛（轻量力导向）：同域页面互相推开，避免标签重叠；向心项防止被推散 ----------
const pageNodes = nodes.filter((n) => n.t === 'page');
for (let it = 0; it < 90; it++) {
  for (let i = 0; i < pageNodes.length; i++) {
    for (let j = i + 1; j < pageNodes.length; j++) {
      const a = pageNodes[i], b = pageNodes[j];
      const dx = b.x - a.x, dy = b.y - a.y;
      const d = Math.hypot(dx, dy) || 1;
      const MIN_D = 155;
      if (d < MIN_D) {
        const f = ((MIN_D - d) / d) * 0.45;
        a.x -= dx * f; a.y -= dy * f;
        b.x += dx * f; b.y += dy * f;
      }
    }
  }
  for (const p of pageNodes) { p.x += (cx - p.x) * 0.005; p.y += (cy - p.y) * 0.005; }
}

// 素材：紧贴各自的引用页面，形成"簇内星云"（而不是全局外圈，避免放射蛛网）
const rawOwners = new Map();   // rawId -> [页面节点]
for (const p of pages) {
  const pn = nodes.find((n) => n.id === 'P:' + p.name);
  if (!pn) continue;
  for (const s of p.sources) {
    if (!rawOwners.has(s)) rawOwners.set(s, []);
    if (!rawOwners.get(s).includes(pn)) rawOwners.get(s).push(pn);
  }
}
let rnd = 1234567;
const rndm = () => ((rnd = (rnd * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);

for (const r of raws) {
  const owners = rawOwners.get(r.id) || [];
  let x, y;
  if (owners.length) {
    const base = owners[Math.floor(rndm() * owners.length) % owners.length];
    const a = rndm() * Math.PI * 2;
    const d = 30 + Math.pow(rndm(), 0.75) * 170;
    x = base.x + Math.cos(a) * d;
    y = base.y + Math.sin(a) * d;
  } else {
    const a = rndm() * Math.PI * 2;
    const d = 380 + rndm() * 170;
    x = cx + Math.cos(a) * d;
    y = cy + Math.sin(a) * d;
  }
  const id = 'R:' + r.id;
  nodes.push({
    id, t: 'raw', label: r.title || r.id, domain: '',
    x, y, r: 2.0 + rndm() * 1.6, c: '#5f9ad6', refs: owners.length,
  });
  for (const pn of owners) edges.push({ s: pn.id, t: id, k: 'source' });
}

// ---------- 预置查询：跑真实检索 ----------
const defaultQ = ['深睡怎么变多', '肚子上的肉怎么减', '艾灸后起泡正常吗', '血脂高怎么办', '皮质醇高怎么办'];
const qs = (opt.queries ? String(opt.queries).split('|') : defaultQ).filter(Boolean);
const queries = [];
for (const q of qs) {
  try {
    const r = JSON.parse(execFileSync(process.execPath, [CTL, 'query', dir, q, '--k', '5'], { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 }));
    queries.push({
      q,
      sufficient: r.sufficient,
      why: r.sufficientWhy,
      pages: (r.pages || []).map((h) => ({ id: h.id, score: +(h.score || 0).toFixed(2), hk: h.hk || 0, strongHk: h.strongHk || 0 })),
      evidence: (r.evidence || []).map((h) => ({ id: h.id })),
    });
  } catch (e) {
    queries.push({ q, error: String(e.message || e).slice(0, 120) });
  }
}

const data = {
  meta: { W, H, name: opt.name || KB_NAME, pages: pages.length, raws: raws.length, domains: domains.length, edges: edges.length },
  nodes, edges, queries,
  replay: buildReplay(dir, pages, raws),
};

// 日志回放：读 review/检索日志.jsonl，把 top[] 里的 wiki/raw id 映射成节点 id。
// 日志里已含 candidates / sufficient，不需要重跑检索。
function buildReplay(root, pages, raws) {
  const p = path.join(root, 'review', '检索日志.jsonl');
  if (!fs.existsSync(p)) return [];
  const pageNames = new Set(pages.map((x) => x.name));
  const rawIds = new Set(raws.map((x) => x.id));
  const out = [];
  for (const line of fs.readFileSync(p, 'utf8').split('\n')) {
    const s = line.trim();
    if (!s) continue;
    let r; try { r = JSON.parse(s); } catch { continue; }
    const top = (r.top || []);
    const pagesHit = top.filter((t) => t.kind === 'wiki' && pageNames.has(t.id))
      .map((t) => ({ id: t.id, score: +(t.score || 0).toFixed(2), hk: t.hk || 0, strongHk: t.strongHk || 0 }));
    const evHit = top.filter((t) => t.kind === 'raw' && rawIds.has(t.id)).map((t) => ({ id: t.id }));
    if (!pagesHit.length && !evHit.length) continue;
    out.push({
      q: r.query || '(空查询)', ts: r.ts || '', sufficient: Boolean(r.sufficient),
      candidates: r.candidates || 0, why: r.why || '',
      pages: pagesHit, evidence: evHit,
    });
  }
  return out.slice(-30);
}
const tpl = fs.readFileSync(path.join(HERE, 'nebula-template.html'), 'utf8');
const payload = JSON.stringify(data).replace(/</g, '\\u003c');   // 防 </script> 提前闭合
const html = tpl.replace('/*__DATA__*/', payload);
fs.writeFileSync(OUT, html, 'utf8');
console.log(JSON.stringify({
  输出: OUT, 大小MB: +(fs.statSync(OUT).size / 1024 / 1024).toFixed(2),
  节点: nodes.length, 边: edges.length, 页面: pages.length, 素材: raws.length,
  边分布: edges.reduce((a, e) => ((a[e.k] = (a[e.k] || 0) + 1), a), {}),
  被引用素材: rawOwners.size,
  回放条数: data.replay.length,
  查询: queries.map((x) => ({
    q: x.q, sufficient: x.sufficient, pages: x.pages?.length ?? 0,
    命中节点: (x.pages || []).filter((p) => nodes.some((n) => n.id === 'P:' + p.id)).length,
  })),
}, null, 2));
