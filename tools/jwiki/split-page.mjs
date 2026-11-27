// 页面拆分：把一个"装满了"的页面拆成 父页（导航 + 结论）+ 若干子页（细节）
// 用法:
//   node split-page.mjs <corpus> <页名> --children "子页A:节1,节2;子页B:节3" [--write]
//   node split-page.mjs <corpus> <页名> --list          # 只看小节与行数，便于决定怎么拆
import fs from 'node:fs';
import path from 'node:path';

const [, , dir, pageName, ...rest] = process.argv;
if (!dir || !pageName) { console.error('用法见文件头'); process.exit(2); }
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
const target = walk(path.join(dir, 'wiki')).find((f) => path.basename(f, '.md') === pageName);
if (!target) { console.error('找不到页面: ' + pageName); process.exit(2); }
const raw = fs.readFileSync(target, 'utf8');
const fm = (raw.match(/^---\n([\s\S]*?)\n---/) || [])[1] || '';
const body = raw.replace(/^---\n[\s\S]*?\n---\n?/, '');
const get = (k) => (fm.match(new RegExp(`^${k}:\\s*(.+)$`, 'm')) || [])[1] || '';

// 按 H2 切节
const lines = body.split('\n');
const sections = [];
let cur = null;
for (const line of lines) {
  if (/^##\s+/.test(line)) {
    if (cur) sections.push(cur);
    cur = { title: line.replace(/^##\s+/, '').trim(), lines: [line] };
  } else {
    if (!cur) { cur = { title: '(前言)', lines: [] }; }
    cur.lines.push(line);
  }
}
if (cur) sections.push(cur);

if (opt.list || !opt.children) {
  console.log(JSON.stringify({
    页面: pageName, 总行数: body.split('\n').length,
    小节: sections.map((s) => ({ 标题: s.title, 行数: s.lines.length, 引用: (s.lines.join('\n').match(/[A-Z]\d{3}/g) || []).length })),
  }, null, 2));
  if (!opt.children) console.error('\n（加 --children "子页A:节1,节2;子页B:节3" 执行拆分）');
  process.exit(0);
}

const specs = String(opt.children).split(';').map((s) => s.trim()).filter(Boolean).map((s) => {
  const [name, list] = s.split(':');
  return { name: name.trim(), sections: (list || '').split(/[,，]/).map((x) => x.trim()).filter(Boolean) };
});

const titleOf = (name) => get('title').replace(/^"|"$/g, '') || pageName;
const domainDir = path.dirname(target);
const assign = new Map();
for (const sp of specs) for (const t of sp.sections) assign.set(t, sp.name);
const missing = [...assign.keys()].filter((t) => !sections.some((s) => s.title === t));
if (missing.length) { console.error('这些小节不存在：\n  ' + missing.join('\n  ')); process.exit(2); }

const citeIds = (text) => [...new Set(text.match(/[A-Z]\d{3}/g) || [])];
const children = [];
const kept = [];
for (const s of sections) {
  const owner = assign.get(s.title);
  if (owner) {
    let c = children.find((x) => x.name === owner);
    if (!c) { c = { name: owner, lines: [] }; children.push(c); }
    c.lines.push(...s.lines);
  } else kept.push(...s.lines);
}

const out = [];
for (const c of children) {
  const childBody = c.lines.join('\n').replace(/\n{3,}/g, '\n\n').replace(/\n+$/, '');
  const ids = citeIds(childBody);
  const childFm = [
    '---',
    `title: ${c.name}`,
    `type: ${get('type') || 'concept'}`,
    `status: ${get('status') || 'draft'}`,
    `topics: ${get('topics')}`,
    `keywords: ${get('keywords')}`,
    `aliases: []`,
    `sources: [${ids.map((x) => `"${x}"`).join(', ')}]`,
    `parent: ${pageName}`,
    `updated: ${new Date().toISOString().slice(0, 10)}`,
    '---',
  ].join('\n');
  const childText = `${childFm}\n\n# ${c.name}\n\n> 本页是 [[${pageName}]] 的子页，只讲这一块；整体判断见父页。\n\n${childBody}\n`;
  out.push({ file: path.join(domainDir, `${c.name}.md`), text: childText, lines: childText.split('\n').length, sources: ids });
}

// 父页：保留其余小节 + 子页导航
const navLines = ['## 子页导航', '', ...children.map((c) => `- [[${c.name}]] —— 本页拆出的子页，细节在那里`)];
const keptBody = kept.join('\n').replace(/\n{3,}/g, '\n\n').replace(/\n+$/, '');
const parentText = (() => {
  const parentIds = citeIds(keptBody);
  const parentFm = fm.split('\n').filter((l) => !/^sources:/.test(l)).join('\n') +
    `\nsources: [${parentIds.map((x) => `"${x}"`).join(', ')}]`;
  return `---\n${parentFm}\n---\n\n${keptBody}\n\n${navLines.join('\n')}\n`;
})();

if (!opt.write) {
  console.log(JSON.stringify({
    页面: pageName,
    父页: { 行数: parentText.split('\n').length, 保留小节: sections.filter((s) => !assign.has(s.title)).map((s) => s.title), 保留来源: citeIds(kept.join('\n')).length },
    子页: out.map((c) => ({ 名称: path.basename(c.file, '.md'), 行数: c.lines, 来源: c.sources.length, 移入小节: specs.find((s) => s.name === path.basename(c.file, '.md'))?.sections })),
    提示: '（dry-run，未写入；加 --write 执行）',
  }, null, 2));
  process.exit(0);
}

fs.writeFileSync(target, parentText, 'utf8');
for (const c of out) fs.writeFileSync(c.file, c.text, 'utf8');
fs.appendFileSync(path.join(dir, 'log.md'),
  `\n## ${new Date().toISOString().slice(0, 10)} · 拆页\n\n- ${pageName} → ${out.map((c) => path.basename(c.file, '.md')).join('、')}\n`, 'utf8');
console.log(JSON.stringify({ 已拆分: pageName, 父页行数: parentText.split('\n').length, 子页: out.map((c) => ({ 名称: path.basename(c.file, '.md'), 行数: c.lines })) }, null, 2));
