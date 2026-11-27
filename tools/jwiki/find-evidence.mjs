// 找证据：在某个页面已引用的素材里，按关键词找可逐字引用的句子。
// 用法: node find-evidence.mjs <corpus> --page 页面名 --terms "镁,缺镁,表现" [--top 8] [--minlen 12]
import fs from 'node:fs';
import path from 'node:path';

const [, , dir, ...rest] = process.argv;
if (!dir) { console.error('用法: node find-evidence.mjs <corpus> --page 名称 --terms a,b [--top 8]'); process.exit(2); }
const opt = {};
for (let i = 0; i < rest.length; i++) if (rest[i].startsWith('--')) opt[rest[i].slice(2)] = rest[i + 1] && !rest[i + 1].startsWith('--') ? rest[++i] : true;

function walk(d, out = []) {
  if (!fs.existsSync(d)) return out;
  for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    const p = path.join(d, e.name);
    if (e.isDirectory()) walk(p, out); else if (e.name.endsWith('.md')) out.push(p);
  }
  return out;
}
const page = walk(path.join(dir, 'wiki')).find((f) => path.basename(f, '.md') === opt.page);
if (!page) { console.error('找不到页面: ' + opt.page); process.exit(2); }
const t = fs.readFileSync(page, 'utf8');
const fm = (t.match(/^---\n([\s\S]*?)\n---/) || [])[1] || '';
const sources = opt.all ? walk(path.join(dir, 'raw')).map((f) => (path.basename(f).match(/^[A-Z]\d{3}/) || [''])[0]) : [...new Set((fm.match(/[A-Z]\d{3}/g) || []))];
const body = t.replace(/^---\n[\s\S]*?\n---\n?/, '');
const used = new Set((body.match(/[A-Z]\d{3}/g) || []));

const terms = String(opt.terms || '').split(/[,，\s]+/).filter(Boolean);
const minlen = Number(opt.minlen || 12);
const top = Number(opt.top || 8);

const scored = [];
for (const id of sources) {
  const f = walk(path.join(dir, 'raw')).find((p) => path.basename(p).startsWith(id + ' '));
  if (!f) continue;
  const text = fs.readFileSync(f, 'utf8').replace(/^---\n[\s\S]*?\n---\n?/, '');
  const sentences = text.split(/[。！？\n]+/).map((s) => s.trim()).filter((s) => s.length >= minlen);
  for (const s of sentences) {
    const hit = terms.filter((k) => s.includes(k));
    if (!hit.length) continue;
    // 越短越像"结论句"，同时要求命中多个词
    scored.push({ id, hits: hit.length, len: s.length, s, 已被引用: used.has(id) });
  }
}
scored.sort((a, b) => b.hits - a.hits || a.len - b.len);
console.log(JSON.stringify({
  页面: opt.page, 来源数: sources.length, 已被正文引用: used.size,
  候选: scored.slice(0, top).map((x) => ({ id: x.id, 命中: x.hits, 字数: x.len, 已被引用: x.已被引用, 句子: x.s })),
}, null, 2));
