// 生成"可直接喂给手机端 Agent"的知识包：索引 + 精简知识正文 + 素材原文目录 + 提示词
// 用法: node make-knowledge-pack.mjs <corpus> <outDir>
import fs from 'node:fs';
import path from 'node:path';

const [, , corpus, outDir] = process.argv;
if (!corpus || !outDir) { console.error('用法: node make-knowledge-pack.mjs <corpus> <outDir>'); process.exit(2); }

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
  return { fm, body, get, name: path.basename(f, '.md'), rel: path.relative(path.join(corpus, 'wiki'), f).split(path.sep).join('/') };
};

const pages = walk(path.join(corpus, 'wiki'))
  .filter((f) => !/待整合素材$/.test(path.basename(f, '.md')) && !/^_/.test(path.basename(f)))
  .map(parse);

fs.mkdirSync(outDir, { recursive: true });
const dirPages = path.join(outDir, '02-页面正文');
fs.mkdirSync(dirPages, { recursive: true });

// ① 索引：页名 + 一句话 + 关键词
const idxLines = ['# 知识包索引', '', '> 用法：先看本索引找相关页，再打开 02-页面正文 里对应文件。', ''];
let totalChars = 0;
for (const p of pages) {
  const title = p.get('title').replace(/^"|"$/g, '') || p.name;
  const kws = (p.get('keywords') || '').replace(/[\[\]"]/g, '');
  const one = (p.body.match(/^>\s*一句话[:：]\s*(.+)$/m) || [])[1] || '';
  idxLines.push(`- **${title}**（${p.rel}）`);
  if (one) idxLines.push(`  - ${one.trim()}`);
  if (kws) idxLines.push(`  - 关键词：${kws}`);
  totalChars += p.body.length;
}
fs.writeFileSync(path.join(outDir, '01-知识包索引.md'), idxLines.join('\n') + '\n', 'utf8');

// ② 精简知识正文：每页保留 标题/一句话/各级小节标题/条目结论（引用截断到 60 字）
function slim(body) {
  const out = [];
  for (const raw of body.split('\n')) {
    const line = raw.trimEnd();
    if (!line) { if (out.length && out[out.length - 1] !== '') out.push(''); continue; }
    if (/^#{1,3}\s/.test(line)) { out.push(line); continue; }
    if (/^>\s*一句话[:：]/.test(line)) { out.push(line); continue; }
    // 条目：保留结论，引用截断
    if (/^[-*]\s/.test(line)) {
      const m = line.match(/^([-*]\s*)(.+?)（([A-Z]\d{3})[：:]\s*「([^」]*)」）\s*$/);
      if (m) {
        const q = m[4].length > 60 ? m[4].slice(0, 60) + '…' : m[4];
        out.push(`${m[1]}${m[2]}（${m[3]}：「${q}」）`);
        continue;
      }
      if (line.length <= 160) { out.push(line); continue; }
      continue;
    }
    if (/^\|/.test(line)) continue;              // 表格丢弃（手机端读起来占地方）
    if (line.length <= 200) out.push(line);
  }
  return out.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

const allFiles = [];
for (const p of pages) {
  const title = p.get('title').replace(/^"|"$/g, '') || p.name;
  const text = `# ${title}\n\n> 来源页：${p.rel}\n\n${slim(p.body)}\n`;
  const safe = p.rel.replace(/[\\/:*?"<>|]/g, '-');
  const f = path.join(dirPages, safe);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, text, 'utf8');
  allFiles.push({ rel: safe, chars: text.length });
}
// 合并单文件（方便整包丢给 agent）
const merged = allFiles.slice().sort((a, b) => a.rel.localeCompare(b.rel, 'zh'))
  .map((x) => fs.readFileSync(path.join(dirPages, x.rel), 'utf8')).join('\n\n---\n\n');
fs.writeFileSync(path.join(outDir, '02-知识包-全量合并.md'), merged, 'utf8');

// ③ 素材原文（按需查证用）
const rawSrc = path.join(corpus, 'raw');
const rawDst = path.join(outDir, '03-素材原文');
fs.mkdirSync(rawDst, { recursive: true });
let rawCount = 0;
for (const f of walk(rawSrc)) {
  const rel = path.relative(rawSrc, f);
  const dst = path.join(rawDst, rel);
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  fs.copyFileSync(f, dst);
  rawCount++;
}

console.log(JSON.stringify({
  页面数: pages.length,
  页面正文合计字: totalChars,
  合并文件字: merged.length,
  素材原文条: rawCount,
  单页最大: allFiles.sort((a, b) => b.chars - a.chars)[0],
}, null, 2));
