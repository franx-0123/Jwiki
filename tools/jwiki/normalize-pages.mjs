#!/usr/bin/env node
/**
 * normalize-pages.mjs —— 页名规范化 + aliases 重生成（两段式，默认 dry-run）
 *
 * 为什么需要
 *   1:1 碎片库里大量页名直接取自文件名：`170725_关于社区自动激活接口故障...`、
 *   `1.对接需求文档`、`【gundam】游戏数据中心立项报告`。这些页名会让检索按标题匹配时
 *   误命中，也让双链难写。规范化后，**原名必须写进 aliases**，否则按原文档名就搜不到了。
 *
 * 两段式
 *   第一段（默认）：只看不写，输出建议清单 —— 现页名 / 建议页名 / 依据规则 /
 *                    需补 aliases / 冲突 / 影响页数 / 示例
 *   第二段（--write）：确认后才执行 —— 自动备份、重命名、同步 aliases、重写双链
 *
 * 用法
 *   node normalize-pages.mjs <库>                    # 输出建议清单（不写库）
 *   node normalize-pages.mjs <库> --json            # 同上，JSON
 *   node normalize-pages.mjs <库> --write           # 执行（需先确认清单）
 *   node normalize-pages.mjs <库> --write --no-backup
 *
 * 规则（按顺序应用，命中即停）
 *   R1 去日期/编号前缀      170725_xxx        → xxx
 *   R2 去序号前缀           1.对接需求文档    → 对接需求文档
 *   R3 去项目代号括号       【gundam】xxx     → xxx
 *   R4 去"副本/模板"括号    xxx（副本）      → xxx
 *   R5 超长（>30 字）截断   保留第一个分隔符前的主题词
 */
import fs from 'node:fs';
import path from 'node:path';

const [, , dirArg, ...rest] = process.argv;
if (!dirArg) {
  console.error(`用法: node normalize-pages.mjs <库> [--json] [--write] [--no-backup]

默认只输出建议清单（不改库）。确认后加 --write 执行。`);
  process.exit(2);
}
const opt = {};
for (let i = 0; i < rest.length; i++) if (rest[i].startsWith('--')) opt[rest[i].slice(2)] = rest[i + 1] && !rest[i + 1].startsWith('--') ? rest[++i] : true;
const DIR = path.resolve(dirArg);
const WRITE = Boolean(opt.write);
const MAXLEN = Number(opt['max-len'] || 30);

if (!fs.existsSync(path.join(DIR, 'corpus.json'))) { console.error(`错误：不是知识库：${DIR}`); process.exit(2); }
const readJSON = (p, fb) => (fs.existsSync(p) ? JSON.parse(fs.readFileSync(p, 'utf8')) : fb);
const cfg = readJSON(path.join(DIR, 'corpus.json'), {});

function walk(d, out = []) {
  if (!fs.existsSync(d)) return out;
  for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    const p = path.join(d, e.name);
    if (e.isDirectory()) walk(p, out); else if (e.name.endsWith('.md')) out.push(p);
  }
  return out;
}

// ---- 页名规范化规则 ----
const RULES = [
  {
    id: 'R1', name: '去日期/编号前缀',
    re: /^(\d{6,8}|\d{4}[-_.]\d{2}[-_.]\d{2})[_\-.\s]+/,
    apply: (s) => s.replace(/^(\d{6,8}|\d{4}[-_.]\d{2}[-_.]\d{2})[_\-.\s]+/, ''),
  },
  {
    id: 'R2', name: '去序号前缀',
    re: /^\d{1,3}[.\-、_]\s*/,
    apply: (s) => s.replace(/^\d{1,3}[.\-、_]\s*/, ''),
  },
  {
    id: 'R3', name: '去项目代号括号',
    re: /^【[^】]{1,20}】\s*/,
    apply: (s) => s.replace(/^【[^】]{1,20}】\s*/, ''),
  },
  {
    id: 'R4', name: '去副本/模板后缀',
    re: /[（(]\s*(副本|模板)\s*[)）]$/,
    apply: (s) => s.replace(/[（(]\s*(副本|模板)\s*[)）]$/, ''),
  },
  {
    // 只去"尾部噪声"，绝不砍内容：砍内容会造成同主题页撞名（实测 4 条故障报告会撞成同名）
    id: 'R5', name: '去尾部日期/版本/扩展名',
    re: null,
    apply: (s) => {
      let x = s;
      x = x.replace(/\.(drawio|md|文档|docx?)$/i, '');              // 扩展名
      x = x.replace(/[\s_\-—–]+\d{4}[-_.]\d{1,2}[-_.]\d{1,2}$/, '');  // 尾部 2023-11-23
      x = x.replace(/[-_—–]\d{4}[-_.]\d{1,2}$/, '');                 // 尾部 2023-11
      x = x.replace(/[-_—–]\d{6,8}$/, '');                           // 尾部 20231123
      x = x.replace(/[-_—–\s]+$/, '');                               // 残留分隔符
      return x.trim();
    },
  },
];

function normalize(name) {
  let cur = name;
  const hits = [];
  for (const r of RULES) {
    if (r.id === 'R5') {
      const n = r.apply(cur);
      if (n && n !== cur) { hits.push(r); cur = n; }
      continue;
    }
    if (r.re.test(cur)) { const n = r.apply(cur); if (n && n !== cur) { hits.push(r); cur = n; } }
  }
  return { name: cur.trim(), rules: hits.map((r) => r.id), ruleNames: hits.map((r) => r.name) };
}

// ---- 别名清洗 ----
const JUNK = new Set(['<>', '说明', '意义', '分析', '概述', '一、', '二、', '三、', '四、', '五、', '六、', '七、', '八、', '九、', '十、', '的', '之', '等', '类']);
function cleanAliases(list) {
  const kept = [], dropped = [];
  for (const a of list) {
    const s = String(a).trim().replace(/^"|"$/g, '');
    if (!s) continue;
    if (JUNK.has(s) || s.length < 2 || /^\d+$/.test(s) || /^[.\-_—、]+$/.test(s)) { dropped.push(s); continue; }
    kept.push(s);
  }
  return { kept: [...new Set(kept)], dropped };
}

// ---- 读全部页面 ----
const pages = walk(path.join(DIR, 'wiki')).map((f) => {
  const t = fs.readFileSync(f, 'utf8');
  const fm = (t.match(/^---\n([\s\S]*?)\n---/) || [])[1] || '';
  const get = (k) => (fm.match(new RegExp(`^${k}:\\s*(.+)$`, 'm')) || [])[1] || '';
  const parseList = (k) => get(k).replace(/^\[|\]$/g, '').split(',').map((s) => s.trim().replace(/^"|"$/g, '')).filter(Boolean);
  return {
    file: f, rel: path.relative(DIR, f).split(path.sep).join('/'),
    name: path.basename(f, '.md'), domain: path.basename(path.dirname(f)),
    aliases: parseList('aliases'), text: t,
  };
});

const existing = new Set(pages.map((p) => p.name));
const proposals = [];
const conflicts = [];
let needChange = 0;

for (const p of pages) {
  const n = normalize(p.name);
  const willChange = n.name !== p.name;
  const needAlias = willChange && !p.aliases.includes(p.name);
  if (willChange || needAlias) needChange++;
  const target = willChange ? n.name : p.name;
  const clash = willChange && existing.has(target) && target !== p.name;
  if (clash) conflicts.push({ from: p.name, to: target, domain: p.domain });
  const aliasAdd = needAlias ? [p.name] : [];
  if (willChange || aliasAdd.length) {
    proposals.push({
      domain: p.domain,
      rel: p.rel,
      from: p.name,
      to: target,
      rules: n.ruleNames.length ? n.rules.join('+') + ' ' + n.ruleNames.join('、') : '仅补 aliases（页名不变）',
      needAliases: aliasAdd,
      clash,
      len: { from: p.name.length, to: target.length },
    });
  }
}

// 建议之间互相撞名 → 全部标冲突（否则重命名会互相覆盖）
const targetCount = new Map();
for (const p of proposals) targetCount.set(p.to, (targetCount.get(p.to) || 0) + 1);
for (const p of proposals) {
  if (targetCount.get(p.to) > 1) { p.clash = true; p.clashReason = `与另外 ${targetCount.get(p.to) - 1} 页撞名`; }
}
const clashList = proposals.filter((p) => p.clash);

// 别名清洗统计（全库）
let aliasTotal = 0, aliasDropped = 0;
const droppedSamples = [];
for (const p of pages) {
  aliasTotal += p.aliases.length;
  const c = cleanAliases(p.aliases);
  aliasDropped += c.dropped.length;
  for (const d of c.dropped) if (droppedSamples.length < 10) droppedSamples.push({ page: p.name, alias: d });
}

const report = {
  corpus: cfg.name,
  mode: WRITE ? 'write' : 'dry-run',
  pages: pages.length,
  willRename: proposals.filter((x) => x.from !== x.to).length,
  willAddAliasOnly: proposals.filter((x) => x.from === x.to).length,
  totalAffected: proposals.length,
  conflicts: clashList.length,
  conflictDetail: clashList.slice(0, 20).map((p) => ({ domain: p.domain, from: p.from, to: p.to, reason: p.clashReason || '目标已存在' })),
  aliasStats: { total: aliasTotal, junk: aliasDropped, junkRate: aliasTotal ? `${((aliasDropped / aliasTotal) * 100).toFixed(1)}%` : '-', samples: droppedSamples },
  ruleHits: {},
  samples: proposals.slice(0, 25),
  all: proposals,
};
for (const p of proposals) for (const m of String(p.rules).matchAll(/R\d/g)) report.ruleHits[m[0]] = (report.ruleHits[m[0]] || 0) + 1;

if (!WRITE) {
  if (opt.json) {
    console.log(JSON.stringify({ ...report, all: opt.full ? report.all : undefined }, null, 2));
  } else {
    console.log(`知识库：${report.corpus}　页面 ${report.pages} 个`);
    console.log(`需要处理：${report.totalAffected} 页（重命名 ${report.willRename} / 仅补别名 ${report.willAddAliasOnly}）`);
    console.log(`命名冲突：${report.conflicts} 个`);
    console.log(`别名质量：共 ${report.aliasStats.total} 条，垃圾 ${report.aliasStats.junk} 条（${report.aliasStats.junkRate}）`);
    console.log(`规则命中：${Object.entries(report.ruleHits).map(([k, v]) => `${k}=${v}`).join('  ')}`);
    console.log('\n前 25 条建议：');
    for (const s of report.samples) {
      const c = s.clash ? ' ⚠冲突' : '';
      console.log(`  [${s.domain}] ${s.from}`);
      console.log(`      → ${s.to}${c}   (${s.rules})`);
      if (s.needAliases.length) console.log(`      + aliases: ${s.needAliases.join(', ')}`);
    }
    if (report.conflicts) {
      console.log('\n冲突明细（前 20）：');
      for (const c of report.conflictDetail) console.log(`  ${c.domain}/${c.from} → 目标已存在：${c.to}`);
    }
    console.log('\n（dry-run：未改动任何文件。确认后加 --write 执行）');
  }
  process.exit(0);
}

// ---- 写入 ----
const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
const backupDir = path.join(DIR, 'review', '.normalize-backup', stamp);
const renameMap = new Map();

for (const s of proposals) {
  if (s.clash) { console.error(`  跳过（冲突）：${s.domain}/${s.from}`); continue; }
  const src = path.join(DIR, 'wiki', s.domain, `${s.from}.md`);
  if (!fs.existsSync(src)) continue;
  let text = fs.readFileSync(src, 'utf8');

  // 同步 aliases：原名必须保留
  if (s.needAliases.length) {
    const fmMatch = text.match(/^---\n([\s\S]*?)\n---/);
    if (fmMatch) {
      let fm = fmMatch[1];
      const cur = (fm.match(/^aliases:\s*(.+)$/m) || [])[1] || '';
      const list = cur.replace(/^\[|\]$/g, '').split(',').map((x) => x.trim().replace(/^"|"$/g, '')).filter(Boolean);
      const merged = [...new Set([...list, ...s.needAliases])];
      const line = `aliases: [${merged.map((a) => `"${a}"`).join(', ')}]`;
      fm = /^aliases:\s*.+$/m.test(fm) ? fm.replace(/^aliases:\s*.+$/m, line) : `${fm}\n${line}`;
      text = text.replace(/^---\n[\s\S]*?\n---/, `---\n${fm}\n---`);
    }
  }

  // 标题也跟着规范化（title 与页名不一致时以页名为准）
  if (s.from !== s.to) {
    text = text.replace(/^title:\s*("?).*?\1$/m, `title: "${s.to}"`);
  }

  if (!opt['no-backup']) {
    const dst = path.join(backupDir, s.rel.replace(/\//g, path.sep));
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.copyFileSync(src, dst);
  }
  const dstFile = path.join(DIR, 'wiki', s.domain, `${s.to}.md`);
  fs.writeFileSync(dstFile, text, 'utf8');
  if (dstFile !== src) fs.unlinkSync(src);
  if (s.from !== s.to) renameMap.set(s.from, s.to);
}

// 重写双链 + 同步"合并来源"引用
let relinked = 0;
if (renameMap.size) {
  const targets = [...walk(path.join(DIR, 'wiki')), ...walk(path.join(DIR, 'maps')), ...walk(path.join(DIR, 'entities'))];
  for (const f of targets) {
    let t = fs.readFileSync(f, 'utf8');
    const before = t;
    for (const [o, n] of renameMap) {
      t = t.split(`[[${o}]]`).join(`[[${n}]]`).split(`[[${o}|`).join(`[[${n}|`);
    }
    if (t !== before) { fs.writeFileSync(f, t, 'utf8'); relinked++; }
  }
}

fs.mkdirSync(path.join(DIR, 'review'), { recursive: true });
fs.writeFileSync(path.join(DIR, 'review', '.normalize-rename.json'),
  JSON.stringify({ generatedAt: new Date().toISOString(), map: Object.fromEntries(renameMap) }, null, 2) + '\n', 'utf8');

console.log(`\n已重命名 ${renameMap.size} 个页面，补 aliases ${proposals.filter((s) => s.needAliases.length).length} 页，重写双链 ${relinked} 个文件`);
if (!opt['no-backup']) console.log(`备份：${path.relative(DIR, backupDir)}`);
console.log(`映射：review/.normalize-rename.json`);
console.log(`下一步：node jwiki.mjs verify "${DIR}"`);



