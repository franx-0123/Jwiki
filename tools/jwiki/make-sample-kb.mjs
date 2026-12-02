// 从真实库生成「可对外分发的示例库」：只保留 privacy=public 的素材，以及只引用这些素材的页面。
// 用途：让别人拿到代码后，能完整复刻 页面结构 / 全库文档版 / 星云可视化 的效果。
//
// 用法: node make-sample-kb.mjs <源库> <目标目录> [--pages 30] [--name 示例库]
//
// 说明
//   - 只复制素材原文与页面文件，不改写内容（否则「」逐字校验会失败）；
//   - 剔除 privacy != public 的条目；引用了非公开素材的页面整页跳过；
//   - 按域均衡抽样，避免示例库只剩一个领域。
import fs from 'node:fs';
import path from 'node:path';

const [, , src, dst, ...rest] = process.argv;
if (!src || !dst) { console.error('用法: node make-sample-kb.mjs <源库> <目标目录> [--pages 30] [--name 示例库]'); process.exit(2); }
const opt = {};
for (let i = 0; i < rest.length; i++) if (rest[i].startsWith('--')) opt[rest[i].slice(2)] = rest[++i];

const SRC = path.resolve(src), DST = path.resolve(dst);
// --pages 0 / 省略 = 全选所有合格页面（推荐：断链最少，效果最完整）
const MAX_PAGES = opt.pages === undefined ? Infinity : (Number(opt.pages) || Infinity);
const NAME = opt.name || `${path.basename(SRC)} 示例`;
// --exclude "备孕生殖,商业团队" 按域目录名排除；--exclude-match "备孕|生殖" 按页面标题正则排除
const EXCLUDE_DIRS = new Set(String(opt.exclude || '').split(',').map((s) => s.trim()).filter(Boolean));
const EXCLUDE_RE = opt['exclude-match'] ? new RegExp(String(opt['exclude-match'])) : null;
const excluded = (p) => EXCLUDE_DIRS.has(p.dir) || (EXCLUDE_RE && EXCLUDE_RE.test(p.title + ' ' + p.name));

const readJSON = (p, fb) => (fs.existsSync(p) ? JSON.parse(fs.readFileSync(p, 'utf8')) : fb);
const writeJSON = (p, o) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, JSON.stringify(o, null, 2) + '\n', 'utf8'); };
const writeText = (p, s) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, s, 'utf8'); };
function walk(d, out = []) {
  if (!fs.existsSync(d)) return out;
  for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    const p = path.join(d, e.name);
    if (e.isDirectory()) walk(p, out); else if (e.name.endsWith('.md')) out.push(p);
  }
  return out;
}
const fm = (t) => (t.match(/^---\n([\s\S]*?)\n---/) || [])[1] || '';
const field = (f, k) => (f.match(new RegExp(`^${k}:\\s*(.+)$`, 'm')) || [])[1] || '';
const arr = (s) => (s.match(/\[(.*?)\]/) || [])[1]?.split(',').map((x) => x.trim().replace(/^"|"$/g, '')).filter(Boolean) || [];

// ---------- 1. 源库清单 ----------
const cfgSrc = readJSON(path.join(SRC, 'corpus.json'), {});
const manFile = cfgSrc.manifestFile || 'manifest.json';
const man = readJSON(path.join(SRC, manFile), { items: [] });
const items = man.items || [];
const pubIds = new Set(items.filter((i) => (i.privacy || 'public') === 'public').map((i) => i.id));
console.log(`源库：素材 ${items.length}，public ${pubIds.size}`);

// ---------- 2. 页面：只保留 sources 全为 public 的 ----------
const pageFiles = walk(path.join(SRC, 'wiki'));
const pages = pageFiles.map((f) => {
  const t = fs.readFileSync(f, 'utf8');
  const f0 = fm(t);
  return {
    file: f, text: t,
    name: path.basename(f, '.md'),
    dir: path.basename(path.dirname(f)),
    title: field(f0, 'title').replace(/^"|"$/g, ''),
    type: field(f0, 'type').trim(),
    sources: arr(field(f0, 'sources')),
  };
});
const usable = pages.filter((p) => p.sources.length && p.sources.every((s) => pubIds.has(s)));
console.log(`页面 ${pages.length}，其中只引用公开素材的 ${usable.length}`);

// 按域均衡抽样
const byDir = new Map();
for (const p of usable) { if (!byDir.has(p.dir)) byDir.set(p.dir, []); byDir.get(p.dir).push(p); }
const dirs = [...byDir.keys()];
const perDir = Math.max(1, Math.ceil(MAX_PAGES / Math.max(1, dirs.length)));
const chosen = [];
for (const d of dirs) {
  const list = byDir.get(d).slice().sort((a, b) => b.sources.length - a.sources.length); // 取引用多的页更有内容
  chosen.push(...list.slice(0, perDir));
}
const picked = chosen.slice(0, MAX_PAGES).filter((p) => !excluded(p));
const dropped = chosen.slice(0, MAX_PAGES).length - picked.length;
console.log(`选中页面 ${picked.length}，覆盖 ${new Set(picked.map((p) => p.dir)).size} 个域${dropped ? `（按排除规则去掉 ${dropped} 页）` : ''}`);
// ---------- 3. 素材：被选中页面引用的 public 素材 ----------
const needIds = new Set();
for (const p of picked) for (const s of p.sources) needIds.add(s);
const need = items.filter((i) => needIds.has(i.id));
console.log(`需要素材 ${need.length} 条`);

// ---------- 4. 写目标库 ----------
fs.rmSync(DST, { recursive: true, force: true });
fs.mkdirSync(DST, { recursive: true });

// 4.1 corpus.json（复制配置，改名字、去掉执行期字段）
const cfg = { ...cfgSrc, name: NAME, manifestFile: 'manifest.json' };
delete cfg.adoptedFrom;
writeJSON(path.join(DST, 'corpus.json'), cfg);

// 4.2 素材原文（保持原相对路径）
let copiedRaw = 0;
for (const it of need) {
  const relPath = it.path || it.file;
  if (!relPath) continue;
  const from = path.join(SRC, relPath);
  if (!fs.existsSync(from)) continue;
  const to = path.join(DST, relPath);
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.copyFileSync(from, to);
  copiedRaw++;
}
console.log(`复制素材原文 ${copiedRaw} 个文件`);

// 4.3 manifest（只留需要的条目）
writeJSON(path.join(DST, 'manifest.json'), { version: man.version || 1, items: need });

// 4.4 页面：把指向"未收录页"的双链改写成「待建：」，否则 verify 会报断链
const pickedNames = new Set(picked.map((p) => p.name));
const rawIdSet = new Set(need.map((i) => i.id));
let relinked = 0;
for (const p of picked) {
  const text = p.text.replace(/\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g, (all, name, alias) => {
    const n = name.trim().replace(/\.md$/, '');
    if (pickedNames.has(n) || rawIdSet.has(n)) return all;
    relinked++;
    return alias ? `待建：\`${n}\`（${alias}）` : `待建：\`${n}\``;
  });
  const to = path.join(DST, 'wiki', p.dir, `${p.name}.md`);
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.writeFileSync(to, text, 'utf8');
}
console.log(`复制页面 ${picked.length} 个文件，改写断链 ${relinked} 处`);

// 4.5 目录页 / 日志 / AGENTS.md / 审核队列
const byDomain = new Map();
for (const p of picked) { if (!byDomain.has(p.dir)) byDomain.set(p.dir, []); byDomain.get(p.dir).push(p); }
writeText(path.join(DST, 'index.md'), `# ${NAME} · 总目录\n\n| 指标 | 数量 |\n| --- | --- |\n| 素材 | ${need.length} |\n| 页面 | ${picked.length} |\n| 待审 | 0 |\n\n` +
  [...byDomain.entries()].map(([d, list]) => `## ${d}\n\n` + list.map((p) => `- [[${p.name}]]`).join('\n')).join('\n\n') + '\n');
writeText(path.join(DST, 'log.md'), `# 操作日志\n\n- ${new Date().toISOString().slice(0, 10)} 由 make-sample-kb.mjs 从真实库生成示例库（仅保留公开素材）\n`);
if (fs.existsSync(path.join(SRC, 'AGENTS.md'))) fs.copyFileSync(path.join(SRC, 'AGENTS.md'), path.join(DST, 'AGENTS.md'));
// 评测集 / 检索日志按需复制（gen-answers、星云回放会用到；不存在就跳过）
for (const rel of ['review/检索评测集.json', 'review/检索日志.jsonl']) {
  const from = path.join(SRC, rel);
  if (fs.existsSync(from)) { fs.mkdirSync(path.dirname(path.join(DST, rel)), { recursive: true }); fs.copyFileSync(from, path.join(DST, rel)); }
}
writeJSON(path.join(DST, 'review', 'queue.json'), { version: 1, items: [] });
for (const d of ['raw', 'wiki', 'entities', 'maps', 'review']) fs.mkdirSync(path.join(DST, d), { recursive: true });

// ---------- 5. 自检提示 ----------
console.log(`\n已生成示例库：${DST}`);
console.log(`  素材 ${copiedRaw} · 页面 ${picked.length} · 域 ${byDomain.size}`);
console.log(`\n下一步：`);
console.log(`  node jwiki.mjs verify ${DST}`);
console.log(`  node export-docs.mjs ${DST} --out 文档版.html`);
console.log(`  node jwiki.mjs nebula ${DST} --out 星云.html`);
