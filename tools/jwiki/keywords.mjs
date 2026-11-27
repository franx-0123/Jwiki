// 从页面结构中抽取 keywords 并回填 frontmatter（v3：放弃自由切词，改用高精度来源）
// 来源（按优先级）：
//   1. 标题按「与/和/、/·/-」切出的语义段（权威）
//   2. 小节小标题（## / ###）里的主题词
//   3. 加粗 **词**（作者已强调）
//   4. 技术词（拉丁/希腊串：HPA、IL-6、NF-κB、LPL、NMN…）
//   5. corpus.json 里的领域种子词（若出现在本页）
// 用法: node keywords.mjs <corpusDir> [--dry-run] [--top 8] [--verbose]
import fs from 'node:fs';
import path from 'node:path';

const [, , dir, ...rest] = process.argv;
if (!dir) { console.error('用法: node keywords.mjs <corpusDir> [--dry-run] [--top 8]'); process.exit(2); }
const opt = {};
for (let i = 0; i < rest.length; i++) if (rest[i].startsWith('--')) opt[rest[i].slice(2)] = rest[i + 1] && !rest[i + 1].startsWith('--') ? rest[++i] : true;
const DRY = Boolean(opt['dry-run']);
const TOP = Number(opt.top || 8);

function walk(d, out = []) {
  if (!fs.existsSync(d)) return out;
  for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    const p = path.join(d, e.name);
    if (e.isDirectory()) walk(p, out); else if (e.name.endsWith('.md')) out.push(p);
  }
  return out;
}

// 小节骨架名不是关键词
const SECTION_NAMES = new Set(['性质声明','一句话结论','机制','可操作','争议与未证实','交叉链接','来源','待核实','未证实','怎么做','反应判读','可逆性','分级','处理','备注','说明','为什么','小结','证据补充','原文','摘要','表格','结论','背景','要点','拆解','对照']);
const NOISE = new Set(['未经文献核实','不构成诊疗建议','生理机制科普','生理学机制科普','机制科普','个人经验整理','个人研究笔记','以临床医生为准','一律以生殖科医生为准','原文未给','原文未覆盖','不是医学建议','以皮肤科医生面诊','实际使用以产品说明书','public','raw','md','vs','这是节选','不是完整教材','标签','已建页','以临床医生','现行指南为准','不可用于比价','原书','摘自对话','整句照录','未给','标注约定','新增速率','可选','抓不到全貌','先分清定义','病理生理层面','一律以医生','决定粗细','存亡','全身供应','性质完全不同','链条上','对话里','对应','新增','同时','形态','关系','没有','解释','表述','读法','变量','出处','生成','排泄','检查','建档','降调','时机','常识','结构','成分','输入','原料','分钟','量级','优先级','注意','读法']);
const BAD_HEADING = /为什么|怎么|是否|什么|啥|谁|多久|多少|吗|？|\?|不是|而非|如何|哪|几|这|那|它|该|要|会|能|把|被|是|在|的|、|。|，/;
const GENERIC = new Set(['身体','人体','内容','问题','方法','情况','影响','作用','过程','方面','部分','时候','时间','水平','状态','效果','结果','因素','原因','方式','机制','关键','核心','基础','研究','数据','建议','注意','通常','一般','可能']);

const corpus = JSON.parse(fs.readFileSync(path.join(dir, 'corpus.json'), 'utf8'));
const domainSeeds = new Set();
for (const d of corpus.domains || []) for (const k of d.keywords || []) if (k.length >= 2) domainSeeds.add(k);
const seedsCount = domainSeeds.size;

const pages = walk(path.join(dir, 'wiki')).map((f) => {
  const raw = fs.readFileSync(f, 'utf8');
  const fmMatch = raw.match(/^---\n([\s\S]*?)\n---\n?/);
  const fm = fmMatch ? fmMatch[1] : '';
  const body = fmMatch ? raw.slice(fmMatch[0].length) : raw;
  const title = ((fm.match(/^title:\s*(.+)$/m) || [])[1] || path.basename(f, '.md')).trim();
  return { file: f, name: path.basename(f, '.md'), title, fm, body, raw };
});

function splitSegments(text) {
  return text
    .replace(/[（(].*?[)）]/g, '')
    .split(/[\s，,、;；:：·・\-—()（）\[\]【】\/]+|与|和|及|跟|的|：/)
    .map((s) => s.trim().replace(/^\d+[.、]\s*/, ''))
    .filter((s) => s.length >= 2 && s.length <= 12 && !SECTION_NAMES.has(s) && !GENERIC.has(s));
}

function collect(p) {
  const out = []; // {term, source, score}
  const seen = new Set();
  const push = (term, source, score) => {
    const t = term.trim();
    if (!t || t.length < 2 || t.length > 24) return;
    if (SECTION_NAMES.has(t) || GENERIC.has(t) || NOISE.has(t)) return;
    if (/[0-9%％]/.test(t)) return;                                    // 数字、百分比不作关键词
    if (t.length >= 6 && /[不没非给上里]/.test(t)) return;              // 长短语里带虚词/否定 → 多是句子
    if ((source === 'heading' || source === 'bold') && (t.length > 9 || BAD_HEADING.test(t))) return;
    if (/^[A-Z]\d{3}$/.test(t)) return;
    if (/^(extracted|inferred|unverified|conflict|mixed|draft|reviewed)$/i.test(t)) return;
    if (seen.has(t)) return;
    seen.add(t);
    out.push({ term: t, source, score });
  };

  // 1) 标题段
  for (const s of splitSegments(p.title)) push(s, 'title', 100);

  // 2) 小节小标题（只取 3 级以内、长度合适的）
  const heads = [...p.body.matchAll(/^#{2,4}\s+(.+)$/gm)].map((m) => m[1].trim());
  for (const h of heads) for (const s of splitSegments(h)) push(s, 'heading', 80);

  // 3) 加粗词
  for (const m of p.body.matchAll(/\*\*([^*]{2,16})\*\*/g)) for (const s of splitSegments(m[1])) push(s, 'bold', 70);

  // 4) 技术词（拉丁/希腊）
  const techCount = new Map();
  for (const m of p.body.matchAll(/[A-Za-z][A-Za-z0-9]{1,}(?:[-‐][A-Za-z0-9]+)*/g)) {
    const t = m[0];
    if (t.length < 2 || t.length > 20) continue;
    if (/^(extracted|inferred|unverified|conflict|mixed|draft|reviewed|md)$/i.test(t)) continue;
    techCount.set(t, (techCount.get(t) || 0) + 1);
  }
  for (const m of p.body.matchAll(/NF[- ]?κ\s?B|TNF[- ]?α|IL[- ]?\d+|GLUT4|IRS-1|HMG-CoA|sIgA|Th17|Treg|SCN|HPA|ACTH|TSH|rT3|NMN|SIRT1|NAD\+?|LPL|CD36|FFA|AGE|IDC|EPA|DHA|ALA/g)) {
    techCount.set(m[0].replace(/\s/g, ''), (techCount.get(m[0]) || 0) + 2);
  }
  for (const [t, c] of [...techCount].sort((a, b) => b[1] - a[1])) {
    if (c < 2) continue;
    const isAcronym = /^[A-Z][A-Z0-9+\\-]{1,}$/.test(t);
    if (!isAcronym && t.length < 4) continue;
    push(t, 'tech', 60);
  }

  // 5) 领域种子词（出现在本页正文里）
  for (const s of domainSeeds) if (p.body.includes(s)) push(s, 'seed', 40);

  // NF 与 κB 被拆开时合并
  const hasNF = out.some((x) => x.term === 'NF');
  const hasKB = out.some((x) => x.term === 'κB' || x.term === 'KB');
  if (hasNF && hasKB) {
    for (let i = out.length - 1; i >= 0; i--) if (out[i].term === 'NF' || out[i].term === 'κB' || out[i].term === 'KB') out.splice(i, 1);
    out.unshift({ term: 'NF-κB', source: 'tech', score: 65 });
  }

  return out;
}

const results = pages.map((p) => {
  const cands = collect(p);
  // 每个来源留出配额：标题 ≤3、小标题 ≤3、加粗 ≤2、技术词 ≤3、种子 ≤2
  const quota = { title: 3, heading: 3, bold: 2, tech: 3, seed: 2 };
  const picked = [];
  for (const c of cands) {
    if (picked.length >= TOP) break;
    if ((quota[c.source] || 0) <= 0) continue;
    // 已被已选词包含（或包含已选词）则跳过，避免冗余
    if (picked.some((x) => x.includes(c.term) || c.term.includes(x))) continue;
    quota[c.source]--;
    picked.push(c.term);
  }
  return { page: p, keywords: picked, detail: cands };
});

if (DRY) {
  for (const r of results) {
    const flag = r.keywords.length < 3 ? '  ⚠ 偏少' : '';
    console.log(`  ${r.page.name.padEnd(22)} ${r.keywords.join('、') || '（无）'}${flag}`);
  }
  const avg = results.reduce((s, r) => s + r.keywords.length, 0) / results.length;
  console.log(`\n共 ${results.length} 页；平均 ${avg.toFixed(1)} 个/页；种子词 ${seedsCount} 个`);
  if (opt.verbose) {
    for (const r of results.slice(0, 4)) {
      console.log(`\n${r.page.name}`);
      for (const d of r.detail) console.log(`   ${d.term}  [${d.source}]`);
    }
  }
  process.exit(0);
}

let changed = 0;
for (const r of results) {
  const { page } = r;
  const lines = page.fm.split('\n');
  const kwLine = `keywords: [${r.keywords.join(', ')}]`;
  const idx = lines.findIndex((l) => /^keywords:/.test(l));
  if (idx >= 0) lines[idx] = kwLine;
  else {
    const tIdx = lines.findIndex((l) => /^topics:/.test(l));
    if (tIdx >= 0) lines.splice(tIdx + 1, 0, kwLine); else lines.push(kwLine);
  }
  const body = page.raw.slice(page.raw.match(/^---\n([\s\S]*?)\n---\n?/)[0].length);
  fs.writeFileSync(page.file, `---\n${lines.join('\n')}\n---\n\n${body}`, 'utf8');
  changed++;
}
const avg = results.reduce((s, r) => s + r.keywords.length, 0) / results.length;
console.log(`已回填 ${changed} 页，平均 ${avg.toFixed(1)} 个/页`);
