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

// ---------- 3D 节点布局（球面分布，带 z 深度） ----------
const W = 2000, H = 1200, cx = W / 2, cy = H / 2;
const nodes = [], edges = [];
const domains = [...new Set(pages.map((p) => p.topics[0] || p.dir))];
const DOM_COLORS = ['#5eead4', '#7dd3fc', '#c4b5fd', '#fda4af', '#fcd34d', '#86efac', '#f0abfc', '#93c5fd'];
const jr = (i) => { const s = Math.sin(i * 127.1 + 311.7) * 43758.5453; return s - Math.floor(s); };

const R_DOM = 345, R_PAGE = 545, R_RAW = 195;

// 斐波那契球：域在 3D 球面上均匀分布
const domPos = new Map();
domains.forEach((d, i) => {
  const n = domains.length;
  const y = n === 1 ? 0 : 1 - (i / (n - 1)) * 2;
  const rr = Math.sqrt(Math.max(0, 1 - y * y));
  const th = i * 2.39996323;
  const ux = Math.cos(th) * rr, uy = y, uz = Math.sin(th) * rr;
  domPos.set(d, [ux, uy, uz]);
  nodes.push({
    id: 'D:' + d, t: 'domain', label: d, domain: d,
    x: ux * R_DOM, y: uy * R_DOM, z: uz * R_DOM, r: 7,
    c: DOM_COLORS[i % DOM_COLORS.length],
  });
  edges.push({ s: '__hub__', t: 'D:' + d, k: 'tree' });
});

// 切向基：在域周围撒页面，避免全堆在径向上（3D 才有"厚度"）
function tangentBasis(ux, uy, uz) {
  let ax = 1, ay = 0, az = 0;
  if (Math.abs(ux) > 0.9) { ax = 0; ay = 1; }
  let t1x = uy * az - uz * ay, t1y = uz * ax - ux * az, t1z = ux * ay - uy * ax;
  const l1 = Math.hypot(t1x, t1y, t1z) || 1;
  t1x /= l1; t1y /= l1; t1z /= l1;
  const t2x = uy * t1z - uz * t1y, t2y = uz * t1x - ux * t1z, t2z = ux * t1y - uy * t1x;
  return [[t1x, t1y, t1z], [t2x, t2y, t2z]];
}

const byDomain = new Map();
pages.forEach((p) => { const d = p.topics[0] || p.dir; if (!byDomain.has(d)) byDomain.set(d, []); byDomain.get(d).push(p); });

let pi = 0;
for (const d of domains) {
  const [ux, uy, uz] = domPos.get(d) || [0, 0, 1];
  const [t1, t2] = tangentBasis(ux, uy, uz);
  const list = byDomain.get(d) || [];
  list.forEach((p, j) => {
    const ring = 0.18 + (j / Math.max(1, list.length)) * 0.52;
    const ang = j * 1.9 + pi * 0.31;
    const rad = R_PAGE * (0.86 + jr(pi) * 0.36);
    const ca = Math.cos(ang), sa = Math.sin(ang);
    const x = (ux + (t1[0] * ca + t2[0] * sa) * ring) * rad;
    const y = (uy + (t1[1] * ca + t2[1] * sa) * ring) * rad;
    const z = (uz + (t1[2] * ca + t2[2] * sa) * ring) * rad;
    const id = 'P:' + p.name;
    nodes.push({
      id, t: 'page', label: p.title, domain: d,
      x, y, z,
      r: 3.4 + Math.min(4.2, Math.sqrt(p.sources.length) * 0.62),
      c: '#e8f6ff', sources: p.sources.length, links: p.links.length,
    });
    edges.push({ s: 'D:' + d, t: id, k: 'tree' });
    p.links.forEach((l) => { if (pages.some((q) => q.name === l)) edges.push({ s: id, t: 'P:' + l, k: 'link' }); });
    pi++;
  });
}

nodes.push({ id: '__hub__', t: 'hub', label: `${KB_NAME} · jwiki`, x: 0, y: 0, z: 0, r: 16, c: '#ffffff' });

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
  let x, y, z;
  if (owners.length) {
    const base = owners[Math.floor(rndm() * owners.length) % owners.length];
    const a = rndm() * Math.PI * 2;
    const b = Math.acos(2 * rndm() - 1);
    const d = 45 + Math.pow(rndm(), 0.7) * R_RAW;
    x = base.x + Math.sin(b) * Math.cos(a) * d;
    y = base.y + Math.cos(b) * d * 0.75;      // 略压扁：星云更像盘状而不是球
    z = base.z + Math.sin(b) * Math.sin(a) * d;
  } else {
    const a = rndm() * Math.PI * 2;
    const b = Math.acos(2 * rndm() - 1);
    const d = 520 + rndm() * 180;
    x = Math.sin(b) * Math.cos(a) * d;
    y = Math.cos(b) * d;
    z = Math.sin(b) * Math.sin(a) * d;
  }
  const id = 'R:' + r.id;
  nodes.push({
    id, t: 'raw', label: r.title || r.id, domain: '',
    x, y, z, r: 2.0 + rndm() * 1.6, c: '#5f9ad6', refs: owners.length,
  });
  for (const pn of owners) edges.push({ s: pn.id, t: id, k: 'source' });
}

// ---------- 预置查询：跑真实检索 ----------
// gen-answers 用来拿"答案文本"（星云里点完路径要能看到答案，而不是只有节点亮起）
const GEN = path.join(path.dirname(CTL), 'gen-answers.mjs');
function genAnswer(q) {
  try {
    const r = JSON.parse(execFileSync(process.execPath, [GEN, dir, '--ask', q], { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 }));
    return { text: r.答案 || '', can: Boolean(r.可回答), reason: r.原因 || '', cites: r.引用数 || 0 };
  } catch { return null; }
}

// 默认查询从当前库派生：优先评测集（真实问题），其次按来源数取页面标题。
// 不再硬编码任何示例问题，避免把某个库的内容带进另一个库。
function defaultQueries() {
  const suite = ['review/检索评测集.json', 'review/评测集.json', 'review/评测集-难例.json']
    .map((x) => path.join(dir, x)).find((f) => fs.existsSync(f));
  if (suite) {
    try {
      const cases = (JSON.parse(fs.readFileSync(suite, 'utf8')).cases || []);
      const spoken = cases.filter((c) => c.expect && !Array.isArray(c.expects) && /spoken|anchored/.test(c.kind || '')).map((c) => c.q);
      const any = cases.filter((c) => c.expect && !Array.isArray(c.expects)).map((c) => c.q);
      const qs = spoken.length ? spoken : any;
      if (qs.length) return [...new Set(qs)].slice(0, 5);
    } catch { /* 损坏就退回页面标题 */ }
  }
  const sorted = [...pages].sort((a, b) => b.sources.length - a.sources.length);
  return sorted.slice(0, 5).map((p) => p.title);
}
const defaultQ = defaultQueries();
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
      answer: genAnswer(q),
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
