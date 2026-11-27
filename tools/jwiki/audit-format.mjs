// 格式审计：检查页面骨架是否被执行、证据是否被整合、有无结构问题。
// 用法: node audit-format.mjs <corpusDir> [--md 输出.md]
import fs from 'node:fs';
import path from 'node:path';

const [, , dir, ...rest] = process.argv;
if (!dir) { console.error('用法: node audit-format.mjs <corpusDir> [--md out.md]'); process.exit(2); }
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

// 每类页面的期望骨架（含同义词，容忍写法差异）
const SKELETON = {
  mechanism: [['性质声明', '免责', '声明'], ['一句话结论', '结论'], ['机制', '原理', '作用机制', '各证候', '为什么', '一张表', '说明'], ['可操作', '怎么做', '操作', '对应做法', '用法', '处理', '生活方式', '怎么判断', '怎么用'], ['争议与未证实', '争议', '未证实', '存疑'], ['交叉链接', '链接', '相关'], ['来源', '出处', '参考']],
  intervention: [['性质声明', '免责', '声明'], ['一句话结论', '结论'], ['机制', '原理'], ['怎么做', '操作', '参数', '穴位', '灸量', '时机'], ['争议与未证实', '争议', '未证实'], ['交叉链接', '链接'], ['来源', '出处']],
  symptom: [['性质声明', '免责', '声明'], ['一句话结论', '结论'], ['机制', '原理'], ['可逆性', '分级', '可逆'], ['处理', '怎么办', '干预'], ['争议与未证实', '争议'], ['交叉链接', '链接'], ['来源', '出处']],
  source: [['性质声明', '免责', '声明'], ['怎么用', '这页怎么用', '说明'], ['原文', '分卷', '条目'], ['对照', '现代视角'], ['疑点', '争议'], ['来源', '出处']],
  entity: [['说明', '怎么用'], ['表格', '项', '索引']],
  index: [['说明', '怎么用'], ['表格', '项', '索引']],
  map: [['怎么用', '说明'], ['图', '骨架'], ['链接', '分层']],
  DEFAULT: [['一句话结论', '结论'], ['来源', '出处']],
};

// corpus.json 可以覆盖骨架（模板换版本时只改配置，不改代码）
try {
  const cfg = JSON.parse(fs.readFileSync(path.join(dir, 'corpus.json'), 'utf8'));
  if (cfg.pageSkeletons && typeof cfg.pageSkeletons === 'object') {
    for (const [k, v] of Object.entries(cfg.pageSkeletons)) {
      if (Array.isArray(v) && v.length) SKELETON[k] = v.map((alts) => (Array.isArray(alts) ? alts : [alts]));
    }
  }
} catch { /* 没有配置就用内置 */ }

const docsAll = walk(path.join(dir, 'wiki')).map((f) => {
  const raw = fs.readFileSync(f, 'utf8');
  const m = raw.match(/^---\n([\s\S]*?)\n---\n?/);
  const fm = m ? m[1] : '';
  const body = m ? raw.slice(m[0].length) : raw;
  const get = (k) => (fm.match(new RegExp(`^${k}:\\s*(.+)$`, 'm')) || [])[1] || '';
  const title = get('title').replace(/^"|"$/g, '') || path.basename(f, '.md');
  const heads = [...body.matchAll(/^(#{2,4})\s+(.+)$/gm)].map((x) => ({ level: x[1].length, text: x[2].trim() }));
  const evidenceIds = (get('sources').match(/[A-Z]\d{3}/g) || []);   // 证据 = 该页声明的来源
  // 按小节切分：来源 / 未采用的素材 / 证据补充 这三节不算"正文引用"
  const dropSections = (text, names) => {
    const out = []; let skip = false;
    for (const line of text.split('\n')) {
      const h = line.match(/^##\s+(.+?)\s*$/);
      if (h) skip = names.some((n) => h[1].startsWith(n));
      if (!skip) out.push(line);
    }
    return out.join('\n');
  };
  const bodyCore = dropSections(body, ['来源', '未采用的素材', '证据补充']);
  const citedIds = new Set((bodyCore.match(/[A-Z]\d{3}/g) || []));
  const unusedBlock = (body.match(/^##\s+未采用的素材[\s\S]*?(?=^## |$(?![\s\S]))/m) || [''])[0];
  const unusedIds = [...unusedBlock.matchAll(/\*\*([A-Z]\d{3})\*\*/g)].map((x) => x[1]);
  const quotes = (body.match(/「[^」]+」/g) || []).length;
  const head = body.slice(0, 900);
  const hasDisclaimer = /性质声明|不构成|不是诊疗|不是医学建议|不是处方|科普|未经核实|个人经验|个人研究|不作为.{0,6}依据/.test(head);
  return {
    file: f, rel: path.relative(dir, f).split(path.sep).join('/'), name: path.basename(f, '.md'),
    title, type: get('type') || 'DEFAULT', status: get('status'), parent: get('parent'),
    lines: raw.split('\n').length, body, heads,
    sources: (get('sources').match(/[A-Z]\d{3}/g) || []),
    sources: (get('sources').match(/[A-Z]\d{3}/g) || []), evidenceIds, citedIds, unusedIds, quotes, hasDisclaimer,
    unmergedEvidence: evidenceIds.filter((id) => !citedIds.has(id)),
    tables: (body.match(/^\|/gm) || []).length > 0,
    lists: (body.match(/^[-*]\s+/gm) || []).length,
    conflict: (body.match(/`?conflict`?/g) || []).length,
    unverified: (body.match(/`?unverified`?/g) || []).length,
    pending: (body.match(/待建[:：]/g) || []).length,
    brokenLinks: [...body.matchAll(/\[\[([^\]|#]+)/g)].map((x) => x[1].trim()),
  };
});

// 暂存页与私有页不是内容页：不参与骨架/结论审计
  const contentDocs = docsAll.filter((d) => !/待整合素材$/.test(d.title) && d.status !== 'private');

// 断链集合
const linkTargets = new Set(contentDocs.map((d) => d.name));
for (const f of walk(path.join(dir, 'maps')).concat(walk(path.join(dir, 'entities')))) linkTargets.add(path.basename(f, '.md'));
for (const f of walk(path.join(dir, 'raw'))) {
  const b = path.basename(f, '.md');
  linkTargets.add(b);
  const m = b.match(/^[A-Z]\d{3}/); if (m) linkTargets.add(m[0]);
}

const TYPE_ALIAS = { mechanism: 'concept', intervention: 'procedure', symptom: 'metric', entity: 'index', map: 'index', source: 'record' };

const rows = contentDocs.map((d) => { d.isSubpage = Boolean(d.parent);
  d.typeKey = TYPE_ALIAS[d.type] || d.type;
  const sk = SKELETON[d.typeKey] || SKELETON.DEFAULT;
  const headTexts = d.heads.map((h) => h.text);
  const missing = (d.isSubpage || /##\s*子页导航/.test(d.body)) ? [] : sk.filter((alts) => {
    if (alts[0] === '性质声明' && d.hasDisclaimer) return false;
    return !alts.some((a) => headTexts.some((t) => t.includes(a)));
  }).map((alts) => alts[0]);
  const broken = d.brokenLinks.filter((t) => !linkTargets.has(t));
  // 找出该页最像哪类骨架，用来发现 type 标错
  const scores = Object.entries(SKELETON).filter(([k]) => k !== 'DEFAULT').map(([k, s]) => {
    const hit = s.filter((alts) => (alts[0] === '性质声明' && d.hasDisclaimer) || alts.some((a) => headTexts.some((x) => x.includes(a)))).length;
    return { type: k, hit, ratio: hit / s.length };
  }).sort((a, b) => b.ratio - a.ratio);
  const bestFit = scores[0];
  const typeMismatch = bestFit.type !== d.type && bestFit.ratio >= 0.75 && scores.find((s) => s.type === d.type)?.ratio < bestFit.ratio - 0.2;

  return {
    ...d,
    expected: sk.length,
    bestFit: bestFit.type,
    bestFitRatio: +bestFit.ratio.toFixed(2),
    typeMismatch,
    missing,
    broken,
    integrated: d.evidenceIds.length - d.unmergedEvidence.length,
    integrationRate: d.evidenceIds.length ? (d.evidenceIds.length - d.unmergedEvidence.length) / d.evidenceIds.length : 1,
  };
});

const totalMissing = rows.reduce((s, r) => s + r.missing.length, 0);
const pagesWithMissing = rows.filter((r) => r.missing.length).length;
const totalEvidence = rows.reduce((s, r) => s + r.evidenceIds.length, 0);
const totalUnmerged = rows.reduce((s, r) => s + r.unmergedEvidence.length, 0);
const totalBroken = rows.reduce((s, r) => s + r.broken.length, 0);
const over300 = rows.filter((r) => r.lines > 300).length;
const noConclusion = rows.filter((r) => !r.heads.some((h) => /一句话结论|结论/.test(h.text)) && !/^>\s*一句话[:：]/m.test(r.body)).length;

// 生成报告
const md = [];
md.push('# Jwiki 格式审计报告', '');
md.push(`生成时间：${new Date().toLocaleString('zh-CN')}`);
md.push(`页面：${rows.length}　证据行：${totalEvidence}　未整合证据：${totalUnmerged}（${((totalUnmerged / Math.max(1, totalEvidence)) * 100).toFixed(0)}%）`);
md.push('');
md.push('## 总览');
md.push('');
md.push('| 指标 | 数值 | 判断 |');
md.push('| --- | --- | --- |');
md.push(`| 骨架缺节页面 | ${pagesWithMissing} / ${rows.length} | ${pagesWithMissing === 0 ? '✅ 全部符合' : '需检查'} |`);
md.push(`| 缺失小节总数 | ${totalMissing} | — |`);
md.push(`| 有「一句话结论」的页面 | ${rows.length - noConclusion} / ${rows.length} | ${noConclusion === 0 ? '✅' : '⚠'} |`);
md.push(`| 证据整合率 | ${(((totalEvidence - totalUnmerged) / Math.max(1, totalEvidence)) * 100).toFixed(0)}% | 未整合 = 只在页尾清单出现、正文没引用 |`);
md.push(`| 断链 | ${totalBroken} | ${totalBroken === 0 ? '✅' : '⚠'} |`);
md.push(`| 超 300 行页面 | ${over300} | ${over300 === 0 ? '✅' : '⚠'} |`);
md.push(`| 冲突标注（conflict） | ${rows.reduce((s, r) => s + r.conflict, 0)} | 并列记录，属于预期 |`);
md.push('');
md.push('## 逐页明细');
md.push('');
md.push('| 页面 | 类型 | 行数 | 来源 | 证据 | 未整合 | 缺节 | 表 | 问题 |');
md.push('| --- | --- | --- | --- | --- | --- | --- | --- | --- |');
for (const r of rows.sort((a, b) => (b.missing.length - a.missing.length) || (b.unmergedEvidence.length - a.unmergedEvidence.length) || (b.lines - a.lines))) {
  const probs = [];
  if (r.missing.length) probs.push(`缺 ${r.missing.join('/')}`);
  if (r.unmergedEvidence.length > 10) probs.push(`未整合 ${r.unmergedEvidence.length}`);
  if (r.broken.length) probs.push(`断链 ${r.broken.length}`);
  if (r.lines > 300) probs.push('超长');
  if (!r.heads.some((h) => /一句话结论|结论/.test(h.text))) probs.push('无结论句');
  md.push(`| ${r.name} | ${r.type} | ${r.lines} | ${r.sources.length} | ${r.evidenceIds.length} | ${r.unmergedEvidence.length} | ${r.missing.length} | ${r.tables ? '✓' : '—'} | ${probs.join('；') || '—'} |`);
}
md.push('');
md.push('## type 与实际骨架不一致的页面');
md.push('');
const mism = rows.filter((r) => r.typeMismatch);
if (!mism.length) md.push('（无）');
for (const r of mism) md.push(`- **${r.name}**：标 \`${r.type}\`，实际更像 \`${r.bestFit}\`（骨架命中 ${(r.bestFitRatio * 100).toFixed(0)}%）`);
md.push('');
md.push('## 未整合证据最多的页面（正文没有引用它们）');
md.push('');
for (const r of rows.filter((x) => x.unmergedEvidence.length).sort((a, b) => b.unmergedEvidence.length - a.unmergedEvidence.length).slice(0, 8)) {
  md.push(`- **${r.name}**：${r.unmergedEvidence.length} 条（${r.unmergedEvidence.slice(0, 6).join('、')}${r.unmergedEvidence.length > 6 ? '…' : ''}）`);
}

const mdPath = opt.md || path.join(dir, 'review', '格式审计.md');
fs.mkdirSync(path.dirname(mdPath), { recursive: true });
fs.writeFileSync(mdPath, md.join('\n') + '\n', 'utf8');

console.log(JSON.stringify({
  页面数: rows.length,
  骨架缺节页面: pagesWithMissing,
  缺节总数: totalMissing,
  无一句话结论页: noConclusion,
  证据行: totalEvidence,
  未整合证据: totalUnmerged,
  整合率: +(((totalEvidence - totalUnmerged) / Math.max(1, totalEvidence)) * 100).toFixed(1),
  断链: totalBroken,
  type不一致: rows.filter((r) => r.typeMismatch).length,
  超长页: over300,
  报告: mdPath,
}, null, 2));

console.log('\n=== 缺节最多的页面 ===');
for (const r of rows.filter((x) => x.missing.length).slice(0, 6)) console.log(`  ${r.name}（${r.type}）：缺 ${r.missing.join('、')}`);
console.log('\n=== 未整合证据最多的页面 ===');
for (const r of rows.sort((a, b) => b.unmergedEvidence.length - a.unmergedEvidence.length).slice(0, 6)) console.log(`  ${r.name}：证据 ${r.evidenceIds.length} 条，未整合 ${r.unmergedEvidence.length} 条`);
