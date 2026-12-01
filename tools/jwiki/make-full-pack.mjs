// 生成"完整知识包"：所有页面全文（不截断、不删表）+ 全部素材原文 + 素材索引 + 提示词
// 用法: node make-full-pack.mjs <corpus> <outDir>
import fs from 'node:fs';
import path from 'node:path';

const [, , corpus, outDir] = process.argv;
if (!corpus || !outDir) { console.error('用法: node make-full-pack.mjs <corpus> <outDir>'); process.exit(2); }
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
  const raw = fs.readFileSync(f, 'utf8');
  const fm = (raw.match(/^---\n([\s\S]*?)\n---/) || [])[1] || '';
  const body = raw.replace(/^---\n[\s\S]*?\n---\n?/, '');
  const get = (k) => (fm.match(new RegExp(`^${k}:\\s*(.+)$`, 'm')) || [])[1] || '';
  return { raw, body, get, name: path.basename(f, '.md'), rel: path.relative(path.join(corpus, 'wiki'), f).split(path.sep).join('/') };
};

const pages = walk(path.join(corpus, 'wiki'))
  .filter((f) => !/待整合素材$/.test(path.basename(f, '.md')) && !/^_/.test(path.basename(f)))
  .map(parse)
  .sort((a, b) => a.rel.localeCompare(b.rel, 'zh'));

fs.mkdirSync(outDir, { recursive: true });

// ① 全部页面：完整正文，逐页 + 合并
const dirPages = path.join(outDir, '02-页面-逐页完整');
fs.mkdirSync(dirPages, { recursive: true });
const chunks = [];
let pageChars = 0;
for (const p of pages) {
  const title = p.get('title').replace(/^"|"$/g, '') || p.name;
  const text = `<!-- 文件：${p.rel} -->\n# ${title}\n\n${p.body.trim()}\n`;
  const safe = p.rel.replace(/[\\/:*?"<>|]/g, '-');
  const dst = path.join(dirPages, safe);
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  fs.writeFileSync(dst, text, 'utf8');
  chunks.push(text);
  pageChars += text.length;
}
fs.writeFileSync(path.join(outDir, '01-全部页面-完整.md'),
  `# ${KB_NAME} · 全部页面（完整，未删减）\n\n> 共 ${pages.length} 页。每页正文与主库一致：结论、引用、分级、边界、来源。\n\n` + chunks.join('\n\n---\n\n'),
  'utf8');

// ② 素材原文：全量
const rawSrc = path.join(corpus, 'raw');
const rawDst = path.join(outDir, '04-素材原文');
let rawCount = 0;
for (const f of walk(rawSrc)) {
  const rel = path.relative(rawSrc, f);
  const dst = path.join(rawDst, rel);
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  fs.copyFileSync(f, dst);
  rawCount++;
}

// ③ 素材索引（Q编号 + 标题 + 日期），便于"查原文"
const manifestPath = ['manifest.json', 'manifest.wikictl.json']
  .map((n) => path.join(corpus, n)).find((p) => fs.existsSync(p));
const m = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
const items = (m.items || []).map((x) => ({
  id: x.q || x.id, title: x.title || '', date: x.date || x.added || '', file: x.path || x.file || '',
})).filter((x) => x.id).sort((a, b) => a.id.localeCompare(b.id));
const idx = ['# 素材索引（完整）', '', `共 ${items.length} 条。格式：编号 · 标题 · 日期 · 文件`, '',
  ...items.map((x) => `- **${x.id}** · ${x.title} · ${x.date} · \`${x.file}\``), ''];
fs.writeFileSync(path.join(outDir, '05-素材索引完整.md'), idx.join('\n'), 'utf8');

const total = fs.readdirSync(outDir).length;
console.log(JSON.stringify({
  页面数: pages.length,
  页面完整字数: pageChars,
  素材条数: rawCount,
  素材索引条数: items.length,
}, null, 2));
