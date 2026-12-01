// 生成"迷你包"：每页只留 一句话结论 + 前 5 条结论（引用 40 字），便于一次性粘进对话框
// 用法: node make-mini-pack.mjs <corpus> <outFile>
import fs from 'node:fs';
import path from 'node:path';

const [, , corpus, outFile] = process.argv;
if (!corpus || !outFile) { console.error('用法: node make-mini-pack.mjs <corpus> <outFile>'); process.exit(2); }
// 库名从 corpus.json 取，避免把某个项目名硬编码进通用工具
const KB_NAME = (() => {
  try { return JSON.parse(fs.readFileSync(path.join(corpus, 'corpus.json'), 'utf8')).name || path.basename(corpus); }
  catch { return path.basename(corpus); }
})();

function walk(d, out = []) {
  if (!fs.existsSync(d)) return out;
  for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    const p = path.join(d, e.name);
    if (e.isDirectory()) walk(p, out); else if (e.name.endsWith('.md')) out.push(p);
  }
  return out;
}
const parse = (f) => {
  const t = fs.readFileSync(f, 'utf8');
  const fm = (t.match(/^---\n([\s\S]*?)\n---/) || [])[1] || '';
  const body = t.replace(/^---\n[\s\S]*?\n---\n?/, '');
  const get = (k) => (fm.match(new RegExp(`^${k}:\\s*(.+)$`, 'm')) || [])[1] || '';
  return { body, get, name: path.basename(f, '.md'), rel: path.relative(path.join(corpus, 'wiki'), f).split(path.sep).join('/') };
};

const pages = walk(path.join(corpus, 'wiki'))
  .filter((f) => !/待整合素材$/.test(path.basename(f, '.md')) && !/^_/.test(path.basename(f)))
  .map(parse);

const out = [`# ${KB_NAME} · 迷你包`, '', '> 每条结论后的（来源编号：「…」）是原文出处编号，可要求查原文。', ''];
let chars = 0;
for (const p of pages) {
  const title = p.get('title').replace(/^"|"$/g, '') || p.name;
  const one = (p.body.match(/^>\s*一句话[:：]\s*(.+)$/m) || [])[1] || '';
  const bullets = [];
  for (const line of p.body.split('\n')) {
    const m = line.trim().match(/^[-*]\s+(.+?)（([A-Z]\d{3})[：:]\s*「([^」]*)」）\s*$/);
    if (m && bullets.length < 5) {
      const q = m[3].length > 40 ? m[3].slice(0, 40) + '…' : m[3];
      bullets.push(`  - ${m[1]}（${m[2]}：「${q}」）`);
    }
  }
  if (!one && !bullets.length) continue;
  const block = [`## ${title}`, one ? `> ${one.trim()}` : '', ...bullets, ''].filter(Boolean).join('\n');
  out.push(block);
  chars += block.length;
}
fs.writeFileSync(outFile, out.join('\n'), 'utf8');
console.log(JSON.stringify({ 页数: pages.length, 输出字数: chars, 文件: path.basename(outFile) }, null, 2));
