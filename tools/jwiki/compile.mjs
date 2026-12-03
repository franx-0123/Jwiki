#!/usr/bin/env node
/**
 * compile.mjs —— 主题合并编译：把"一条素材一页"的碎片库，合并成"一个主题一页"
 *
 * 为什么需要
 *   1 条素材 = 1 个页面时，同一主题的 N 篇文档变成 N 个页面互相竞争名次，
 *   检索的主题覆盖（hk）永远上不去，问"制度/总纲"类问题会被某个具体文档抢走。
 *   合并成主题页后：来源从 1 条变 N 条，词覆盖更全，hk 才可能 ≥2。
 *
 * 两种模式
 *   --from-pages     已有 1:1 碎片页 → 反向合并成主题页（默认）
 *   --from-uncovered manifest 里没被任何页面引用的素材 → 聚类建主题页
 *
 * 用法
 *   node compile.mjs <库> [--min 3] [--dry-run] [--write] [--domain 域] [--backup]
 *
 * 安全
 *   默认 --dry-run，只打印计划；--write 会先把被合并的页面备份到
 *   review/.compile-backup/<时间戳>/，再写入新页并重写双链。
 */
import fs from 'node:fs';
import path from 'node:path';

const [, , dirArg, ...rest] = process.argv;
if (!dirArg) {
  console.error(`用法: node compile.mjs <库> [--min 3] [--dry-run|--write] [--domain 域]

  --min N         一个主题至少合并 N 个碎片页才成页（默认 3）
  --domain 域      只处理某个域
  --write         真正写入（默认只打印计划）
  --no-backup     写入时不备份（不建议）
  --from-uncovered 从"未被引用的素材"编译，而不是合并已有碎片页`);
  process.exit(2);
}
const opt = {};
for (let i = 0; i < rest.length; i++) if (rest[i].startsWith('--')) opt[rest[i].slice(2)] = rest[i + 1] && !rest[i + 1].startsWith('--') ? rest[++i] : true;

const DIR = path.resolve(dirArg);
const MIN = Number(opt.min || 3);
const WRITE = Boolean(opt.write) && !opt['dry-run'];
const ONLY_DOMAIN = opt.domain ? String(opt.domain) : null;
const FROM_UNCOVERED = Boolean(opt['from-uncovered']);

const readJSON = (p, fb) => (fs.existsSync(p) ? JSON.parse(fs.readFileSync(p, 'utf8')) : fb);
const writeText = (p, s) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, s, 'utf8'); };
const today = () => new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10);

if (!fs.existsSync(path.join(DIR, 'corpus.json'))) { console.error(`错误：不是知识库：${DIR}`); process.exit(2); }
const cfg = readJSON(path.join(DIR, 'corpus.json'), {});
const manifest = readJSON(path.join(DIR, cfg.manifestFile || 'manifest.json'), { items: [] });
const byId = new Map(manifest.items.map((i) => [i.id, i]));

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
    if (/[\u4e00-\u9fa5]/.test(w)) {
      if (w.length <= 4) out.add(w);
      for (let i = 0; i + 2 <= w.length; i++) out.add(w.slice(i, i + 2));
    } else if (w.length >= 2) out.add(w.toLowerCase());
  }
  return out;
}
const jaccard = (a, b) => { if (!a.size || !b.size) return 0; let n = 0; for (const x of a) if (b.has(x)) n++; return n / (a.size + b.size - n); };

// ---- 读页面 ----
function readPage(f) {
  const t = fs.readFileSync(f, 'utf8');
  const fm = (t.match(/^---\n([\s\S]*?)\n---/) || [])[1] || '';
  const body = t.replace(/^---\n[\s\S]*?\n---\n?/, '');
  const get = (k) => (fm.match(new RegExp(`^${k}:\\s*(.+)$`, 'm')) || [])[1] || '';
  return {
    file: f,
    rel: path.relative(DIR, f).split(path.sep).join('/'),
    name: path.basename(f, '.md'),
    domain: path.basename(path.dirname(f)),
    title: get('title').replace(/^"|"$/g, '') || path.basename(f, '.md'),
    type: get('type').trim() || 'concept',
    status: get('status').trim(),
    sources: [...get('sources').matchAll(/[A-Za-z]\d{3,}/g)].map((m) => m[0]),
    body,
  };
}
const allPages = walk(path.join(DIR, 'wiki')).map(readPage);
const cited = new Set(allPages.flatMap((p) => p.sources));

// ---- 清洗标题：去掉日期前缀、序号前缀、项目代号括号 ----
function cleanTitle(s) {
  return String(s)
    .replace(/^【[^】]{1,20}】/, '')
    .replace(/^\d{6,8}[_\-.]/, '')
    .replace(/^\d{1,3}[.\-、_]/, '')
    .replace(/[（(]\s*(副本|模板|1|2|3)\s*[)）]/g, '')
    .trim();
}

// ---- 选主题名：簇内最短且不含日期/序号的标题 ----
function pickTitle(cluster) {
  const cands = cluster.map((p) => cleanTitle(p.title)).filter((t) => t.length >= 3);
  if (!cands.length) return cleanTitle(cluster[0].title) || '未命名主题';
  cands.sort((a, b) => a.length - b.length);
  const shortest = cands[0];
  // 太短（<4 字）时退回归一化后的域名 + 最短标题
  return shortest.length >= 4 ? shortest : `${cluster[0].domain}-${shortest}`;
}

// ---- 推断主题页形态 ----
function inferType(cluster) {
  const votes = {};
  for (const p of cluster) votes[p.type] = (votes[p.type] || 0) + 1;
  const ranked = Object.entries(votes).sort((a, b) => b[1] - a[1]);
  const top = ranked[0]?.[0] || 'concept';
  const share = ranked[0] ? ranked[0][1] / cluster.length : 0;
  return { type: top, share: +share.toFixed(2), mixed: share < 0.6 };
}

// ---- 从素材里取"核心句" ----
function coreSentence(item) {
  const abs = path.join(DIR, item.file);
  if (!fs.existsSync(abs)) return '';
  const body = fs.readFileSync(abs, 'utf8').replace(/^---\n[\s\S]*?\n---\n?/, '');
  const lines = body.split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#') && !l.startsWith('|') && !l.startsWith('>'));
  const pick = lines.find((l) => l.length >= 12 && l.length <= 160) || lines[0] || '';
  return pick.replace(/^\s*[-*]\s*/, '').slice(0, 160);
}

// ---- 生成主题页 ----
function buildThemePage(cluster, title, typeInfo) {
  const ids = cluster.flatMap((p) => p.sources);
  const uniqIds = [...new Set(ids)];
  const sec = (cfg.pageSkeletons?.[typeInfo.type] || [['概述'], ['关键结论'], ['相关文档'], ['来源']]).map((s) => s[0]);
  const L = [];
  L.push('---');
  L.push(`title: "${title}"`);
  L.push(`type: ${typeInfo.type}`);
  L.push('status: draft');
  L.push(`topics: [${cluster[0].domain}]`);
  L.push(`sources: [${uniqIds.map((i) => `"${i}"`).join(', ')}]`);
  L.push('confidence: extracted');
  L.push(`updated: ${today()}`);
  L.push(`mergedFrom: [${cluster.map((p) => `"${p.name}"`).join(', ')}]`);
  // 关键：把被合并的原页名全部写进 aliases。
  // 否则用户按原文档名去搜，主题页标题对不上就检索不到——这是合并后指标反而下降的主因。
  const aliasList = [...new Set(cluster.map((p) => p.name).filter((n) => n && n !== title))];
  L.push(`aliases: [${aliasList.slice(0, 40).map((n) => `"${n}"`).join(', ')}]`);
  L.push(`keywords: [${[...new Set(cluster.flatMap((p) => cleanTitle(p.title).split(/[\s，。、；：]+/).filter((w) => w.length >= 2)))].slice(0, 20).map((n) => `"${n}"`).join(', ')}]`);
  L.push('---');
  L.push('');
  L.push(`# ${title}`);
  L.push('');
  L.push(`> 一句话：本页合并了 ${cluster.length} 份同主题文档（${uniqIds.length} 条来源）。　适用：${cluster[0].domain}　更新：${today()}`);
  L.push('');

  const useSec = (name) => sec.includes(name) ? name : null;
  const sOverview = useSec('概述') || useSec('一句话结论') || sec[0];
  const sKey = useSec('关键结论') || useSec('要点') || sec[1] || sec[0];
  const sSrc = useSec('来源') || sec[sec.length - 1];

  // 概述：把簇内各篇的主题首句拼成一段
  L.push(`## ${sOverview}`);
  L.push('');
  const briefs = cluster.map((p) => `- ${cleanTitle(p.title)}`).slice(0, 12);
  L.push(`本主题由以下 ${cluster.length} 份文档合并而成：`);
  L.push('');
  L.push(...briefs);
  if (cluster.length > 12) L.push(`- …另 ${cluster.length - 12} 份`);
  L.push('');

  // 关键结论：每条素材一句核心内容 + 来源编号
  L.push(`## ${sKey}`);
  L.push('');
  let n = 0;
  for (const p of cluster) {
    for (const id of p.sources) {
      const it = byId.get(id);
      if (!it) continue;
      const sent = coreSentence(it);
      if (!sent) continue;
      L.push(`- ${sent}（${id}）\`extracted\``);
      n++;
      if (n >= 40) break;
    }
    if (n >= 40) break;
  }
  if (!n) L.push('- 待补充：合并来源暂无可用摘要（整理后补）');
  L.push('');

  // 其他骨架节：留空占位，避免 verify 缺节
  for (const s of sec) {
    if (s === sOverview || s === sKey || s === sSrc) continue;
    L.push(`## ${s}`);
    L.push('');
    L.push('（待整合：合并页初版，本节留空由人工或下一轮编译补充）');
    L.push('');
  }

  // 来源
  L.push(`## ${sSrc}`);
  L.push('');
  for (const p of cluster) {
    for (const id of p.sources) {
      const it = byId.get(id);
      if (!it) continue;
      L.push(`- **${id}**｜${(it.title || '').replace(/^"|"$/g, '')}`);
    }
  }
  L.push('');
  return L.join('\n');
}

// ---- 主流程 ----
let candidates, clusters;

if (FROM_UNCOVERED) {
  candidates = manifest.items
    .filter((it) => !cited.has(it.id) && (it.privacy || 'public') === 'public')
    .map((it) => {
      const abs = path.join(DIR, it.file);
      const body = fs.existsSync(abs) ? fs.readFileSync(abs, 'utf8').replace(/^---\n[\s\S]*?\n---\n?/, '') : '';
      return { item: it, tokens: tokenize(`${it.title || ''} ${body}`) };
    });
} else {
  // 只看"一条素材一页"的碎片页
  candidates = allPages
    .filter((p) => p.sources.length === 1)
    .filter((p) => !ONLY_DOMAIN || p.domain === ONLY_DOMAIN)
    .map((p) => ({ page: p, tokens: tokenize(`${p.title} ${p.body}`) }));
}

clusters = [];
for (const c of candidates) {
  const domain = c.page ? c.page.domain : c.item.domain;
  const title = c.page ? c.page.title : c.item.title;
  let placed = false;
  for (const cl of clusters) {
    if (cl.domain !== domain) continue;
    if (jaccard(c.tokens, cl.tokens) >= 0.12) {
      cl.items.push(c);
      for (const t of c.tokens) cl.tokens.add(t);
      cl.titles.push(title);
      placed = true;
      break;
    }
  }
  if (!placed) clusters.push({ domain, items: [c], tokens: new Set(c.tokens), titles: [title] });
}

const ready = clusters.filter((c) => c.items.length >= MIN);
const plan = ready.map((c) => {
  const pages = c.items.map((x) => x.page);
  const title = FROM_UNCOVERED ? '待定主题' : pickTitle(pages);
  const typeInfo = FROM_UNCOVERED ? { type: 'concept', share: 1, mixed: false } : inferType(pages);
  return {
    domain: c.domain,
    count: c.items.length,
    title,
    type: typeInfo.type,
    mixed: typeInfo.mixed,
    sources: c.items.flatMap((x) => (x.page ? x.page.sources : [x.item.id])).length,
    merge: pages.map((p) => p.name),
    sampleTitles: c.titles.slice(0, 4),
  };
});

console.log(JSON.stringify({
  corpus: cfg.name,
  mode: FROM_UNCOVERED ? 'from-uncovered' : 'from-pages',
  fragments: candidates.length,
  clustersTotal: clusters.length,
  clustersReady: ready.length,
  minSize: MIN,
  write: WRITE,
  plan,
}, null, 2));

if (!WRITE) {
  console.log('\n（dry-run：以上只是计划。确认无误后加 --write 执行）');
  process.exit(0);
}

// ---- 写入 ----
const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
const backupDir = path.join(DIR, 'review', '.compile-backup', stamp);
if (!opt['no-backup']) fs.mkdirSync(backupDir, { recursive: true });

const renameMap = new Map();   // 旧页名 → 新页名（用于重写双链）
let written = 0, merged = 0;
for (const c of ready) {
  const pages = c.items.map((x) => x.page);
  if (!pages.length) continue;
  const title = pickTitle(pages);
  const typeInfo = inferType(pages);
  // 文件名：去掉 Windows 非法字符
  const fname = `${title}`.replace(/[\\/:*?"<>|]/g, '-').slice(0, 80);
  // 重名检查要排除「本簇自己即将删掉的旧页」，否则会把主题页挤成 -2、-3
  const ownFiles = new Set(pages.map((p) => p.file));
  let finalName = fname;
  let outFile = path.join(DIR, 'wiki', c.domain, `${finalName}.md`);
  let dup = 2;
  while (fs.existsSync(outFile) && !ownFiles.has(outFile)) {
    finalName = `${fname}-${dup++}`;
    outFile = path.join(DIR, 'wiki', c.domain, `${finalName}.md`);
  }
  if (finalName !== fname) console.error(`  重名自动加后缀：${fname} → ${finalName}`);

  for (const p of pages) {
    if (!opt['no-backup']) {
      const dst = path.join(backupDir, p.rel.replace(/\//g, path.sep));
      fs.mkdirSync(path.dirname(dst), { recursive: true });
      fs.copyFileSync(p.file, dst);
    }
    renameMap.set(p.name, finalName);
  }
  writeText(outFile, buildThemePage(pages, title, typeInfo));
  // 注意：新页文件名可能与本簇某个旧页同名，这时它已经被新内容覆盖，不能再删
  for (const p of pages) if (path.resolve(p.file) !== path.resolve(outFile)) fs.unlinkSync(p.file);
  written++; merged += pages.length;
}

// 重写双链：旧页名 → 新页名
let relinked = 0;
if (renameMap.size) {
  // 双链重写要覆盖 wiki + maps + entities（导航页也会引用被合并的页）
  const linkTargets = [
    ...walk(path.join(DIR, 'wiki')),
    ...walk(path.join(DIR, 'maps')),
    ...walk(path.join(DIR, 'entities')),
  ];
  for (const f of linkTargets) {
    let t = fs.readFileSync(f, 'utf8');
    const before = t;
    for (const [oldName, newName] of renameMap) {
      t = t.split(`[[${oldName}]]`).join(`[[${newName}]]`);
      t = t.split(`[[${oldName}|`).join(`[[${newName}|`);
    }
    if (t !== before) { fs.writeFileSync(f, t, 'utf8'); relinked++; }
  }
}

console.log(`\n写入主题页 ${written} 个，合并掉碎片页 ${merged} 个，重写双链 ${relinked} 个文件`);
if (!opt['no-backup']) console.log(`被合并页面已备份到：${path.relative(DIR, backupDir)}`);
// 落盘重命名映射：评测集的 expect 指向旧页名，换了名必须映射，否则指标会假跌
if (renameMap.size) {
  writeText(path.join(DIR, 'review', '.compile-rename.json'),
    JSON.stringify({ generatedAt: new Date().toISOString(), map: Object.fromEntries(renameMap) }, null, 2) + '\n');
  console.log(`重命名映射：review/.compile-rename.json（${renameMap.size} 条）`);
}
console.log(`下一步：node jwiki.mjs verify "${DIR}"`);

