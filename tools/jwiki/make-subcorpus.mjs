// 拆专库：把一个域（或几个域）的页面与它们引用的素材，复制成一个独立知识库。
// 用法: node make-subcorpus.mjs <源库> <目标库> --domains 商业团队[,另一域] [--fix-links] [--dry-run]
import fs from 'node:fs';
import path from 'node:path';

const [, , src, dst, ...rest] = process.argv;
if (!src || !dst) { console.error('用法: node make-subcorpus.mjs <源库> <目标库> --domains A[,B] [--fix-links] [--dry-run]'); process.exit(2); }
const opt = {};
for (let i = 0; i < rest.length; i++) if (rest[i].startsWith('--')) opt[rest[i].slice(2)] = rest[i + 1] && !rest[i + 1].startsWith('--') ? rest[++i] : true;
const DOMAINS = String(opt.domains || '').split(',').map((s) => s.trim()).filter(Boolean);
if (!DOMAINS.length) { console.error('需要 --domains'); process.exit(2); }
const DRY = Boolean(opt['dry-run']);

const srcCfg = JSON.parse(fs.readFileSync(path.join(src, 'corpus.json'), 'utf8'));
const keepDomains = (srcCfg.domains || []).filter((d) => DOMAINS.includes(d.key));

function walk(d, out = []) {
  if (!fs.existsSync(d)) return out;
  for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    const p = path.join(d, e.name);
    if (e.isDirectory()) walk(p, out); else if (e.name.endsWith('.md')) out.push(p);
  }
  return out;
}

const pageFiles = [];
for (const d of keepDomains) pageFiles.push(...walk(path.join(src, d.dir)));
const cited = new Set();
for (const f of pageFiles) for (const m of fs.readFileSync(f, 'utf8').match(/[A-Z]\d{3}/g) || []) cited.add(m);

// 直接扫描 raw/：按 id 建索引（不依赖源清单字段差异）
const rawFiles = new Map();   // id → 源文件
for (const f of walk(path.join(src, 'raw'))) {
  const id = (path.basename(f).match(/^[A-Z]\d{3}/) || [])[0];
  if (id && cited.has(id)) rawFiles.set(id, f);
}
const items = [];
for (const [id, f] of rawFiles) {
  const t = fs.readFileSync(f, 'utf8');
  const fm = (t.match(/^---\n([\s\S]*?)\n---/) || [])[1] || '';
  const g = (k) => (fm.match(new RegExp(`^${k}:\\s*(.+)$`, 'm')) || [])[1] || '';
  items.push({ id, q: id, title: g('title') || path.basename(f).replace(/^[A-Z]\d{3}\s*/, '').replace(/\.md$/, ''), privacy: g('privacy') || 'public', file: path.relative(src, f).split(path.sep).join('/') });
}

const plan = {
  目标库: dst,
  域: keepDomains.map((d) => d.key),
  页面数: pageFiles.length,
  素材数: items.length,
  缺失素材: [],
};

// 建库
fs.mkdirSync(path.join(dst, 'raw'), { recursive: true });
fs.mkdirSync(path.join(dst, 'review'), { recursive: true });
// 专库自带清单：不沿用源库的 manifestFile/adoptedFrom，否则会去源库找清单
const newCfg = { ...srcCfg, name: path.basename(dst), domains: keepDomains, adoptedFrom: null, manifestFile: 'manifest.json', createdAt: new Date().toISOString() };
fs.writeFileSync(path.join(dst, 'corpus.json'), JSON.stringify(newCfg, null, 2), 'utf8');

for (const d of keepDomains) {
  fs.mkdirSync(path.join(dst, d.dir), { recursive: true });
  for (const f of walk(path.join(src, d.dir))) {
    const rel = path.relative(src, f);
    const outPath = path.join(dst, rel);
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    let text = fs.readFileSync(f, 'utf8');
    if (opt['fix-links']) {
      // 指向未复制页面的双链降级为纯文本，避免断链
      text = text.replace(/\[\[([^\]]+)\]\]/g, (m, name) => {
        const exists = keepDomains.some((dd) => fs.existsSync(path.join(src, dd.dir, `${name}.md`)));
        return exists ? m : name;
      });
    }
    fs.writeFileSync(outPath, text, 'utf8');
  }
}

const newManifest = { version: manifest.version || 1, items: [] };
for (const it of items) {
  const f = rawFiles.get(it.q);
  if (!f) continue;
  const rel = path.relative(src, f);
  const outPath = path.join(dst, rel);
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.copyFileSync(f, outPath);
  newManifest.items.push({ ...it, id: idOf(it), file: path.relative(dst, outPath).split(path.sep).join('/') });
}
fs.writeFileSync(path.join(dst, 'manifest.json'), JSON.stringify(newManifest, null, 2), 'utf8');

console.log(JSON.stringify({ ...plan, 已复制页面: pageFiles.length, 已复制素材: newManifest.items.length, 修复断链: Boolean(opt['fix-links']) }, null, 2));
