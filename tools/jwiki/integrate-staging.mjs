// 暂存页整合：把 <页名>·待整合素材 里的证据，用模型改写成"结论 + 逐字引用"，写进父页正文。
// 安全底线：引文必须在素材原文里逐字存在，否则丢弃该条（不让模型自由发挥）。
// 用法: node integrate-staging.mjs <corpus> <父页名> [--take 6] [--dry-run] [--write]
import fs from 'node:fs';
import path from 'node:path';

const [, , dir, parentName, ...rest] = process.argv;
if (!dir || !parentName) { console.error('用法: node integrate-staging.mjs <corpus> <父页名> [--take 6] [--dry-run] [--write]'); process.exit(2); }
const opt = {};
for (let i = 0; i < rest.length; i++) if (rest[i].startsWith('--')) opt[rest[i].slice(2)] = rest[i + 1] && !rest[i + 1].startsWith('--') ? rest[++i] : true;
const TAKE = Number(opt.take || 6);
const WRITE = Boolean(opt.write);

const BASE = String(process.env.LLM_BASE_URL || '').replace(/\/+$/, '');
const KEY = process.env.LLM_API_KEY || '';
const MODEL = process.env.LLM_MODEL || '';

function walk(d, out = []) {
  if (!fs.existsSync(d)) return out;
  for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    const p = path.join(d, e.name);
    if (e.isDirectory()) walk(p, out); else if (e.name.endsWith('.md')) out.push(p);
  }
  return out;
}
const files = walk(path.join(dir, 'wiki'));
const parentFile = files.find((f) => path.basename(f, '.md') === parentName);
const stageFile = files.find((f) => path.basename(f, '.md') === `${parentName}·待整合素材`);
if (!parentFile) { console.error('找不到父页: ' + parentName); process.exit(2); }
if (!stageFile) { console.error('找不到暂存页: ' + parentName + '·待整合素材'); process.exit(2); }

const parsePage = (file) => {
  const t = fs.readFileSync(file, 'utf8');
  const fm = (t.match(/^---\n([\s\S]*?)\n---/) || [])[1] || '';
  const body = t.replace(/^---\n[\s\S]*?\n---\n?/, '');
  return { fm, body, file };
};
const get = (fm, k) => (fm.match(new RegExp(`^${k}:\\s*(.+)$`, 'm')) || [])[1] || '';
const parent = parsePage(parentFile);
const stage = parsePage(stageFile);

// 解析暂存页里的证据行
const evRe = /^-\s+\*\*([A-Z]\d{3})\*\*｜.*｜「(.+)」\s*$/;
const evidence = stage.body.split('\n').map((l) => { const m = l.match(evRe); return m ? { id: m[1], quote: m[2], line: l } : null; }).filter(Boolean);
if (!evidence.length) { console.error('暂存页里没有可解析的证据行'); process.exit(2); }

if (!BASE || !KEY || !MODEL) { console.error('需要 LLM_BASE_URL / LLM_API_KEY / LLM_MODEL'); process.exit(2); }

const picked = evidence.slice(0, TAKE);
const prompt = [
  `你在整理一个知识库页面「${get(parent.fm, 'title').replace(/^"|"$/g, '') || parentName}」。`,
  '下面是待整合的证据（编号 + 原文）。请把它们改写成 3–5 条结论，要求：',
  '1. 每条结论一句话，用陈述句，不要"可能""也许"这类含糊表述；',
  '2. 每条结论后面必须紧跟一条引用，格式固定为：（编号：「原文」），**原文必须从下面逐字复制**，不得改字、不得加省略号、不得拼接两段；',
  '3. 一条结论只引一段原文，不要堆砌；',
  '4. 只保留与页面主题**直接相关**的证据；不相关的一条也不要写（宁可少写）；',
  '5. 只输出结论行，不要解释、不要标题。',
  '',
  '证据：',
  ...picked.map((x) => `${x.id}：「${x.quote}」`),
].join('\n');

const ac = new AbortController();
const timer = setTimeout(() => ac.abort(), 90000);
let content = '';
try {
  const resp = await fetch(`${BASE}/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${KEY}` },
    body: JSON.stringify({ model: MODEL, temperature: 0.2, messages: [
      { role: 'system', content: '你是知识库整理助手，只做"把证据改写成结论"这一件事，严格遵守引文逐字规则。' },
      { role: 'user', content: prompt },
    ] }),
    signal: ac.signal,
  });
  if (!resp.ok) throw new Error(`HTTP ${resp.status}: ${(await resp.text()).slice(0, 200)}`);
  const j = await resp.json();
  content = j.choices?.[0]?.message?.content || '';
} finally { clearTimeout(timer); }

// 逐条校验：结论行 + 引文逐字
if (opt.debug) console.log('--- 模型原始输出 ---' + String.fromCharCode(10) + content);
const norm = (s) => s.replace(/\s+/g, '').replace(/[「」""'']/g, '');
const rawText = (id) => {
  const f = walk(path.join(dir, 'raw')).find((p) => path.basename(p).startsWith(id + ' '));
  return f ? fs.readFileSync(f, 'utf8').replace(/^---\n[\s\S]*?\n---\n?/, '') : '';
};
const accepted = [];
const rejected = [];
for (const line of content.split('\n').map((s) => s.trim()).filter(Boolean)) {
  const m = line.match(/^(?:[-*]\s*)?(.+?)（([A-Z]\d{3})[：:]\s*「([^」]+)」）\s*$/);
  if (!m) { rejected.push({ line: line.slice(0, 60), 原因: '格式不符' }); continue; }
  const [, claim, id, quote] = m;
  if (!norm(rawText(id)).includes(norm(quote))) { rejected.push({ id, 原因: '引文非逐字', quote: quote.slice(0, 40) }); continue; }
  accepted.push({ claim: claim.trim(), id, quote });
}

console.log(JSON.stringify({
  父页: parentName, 暂存证据: evidence.length, 投喂: picked.length,
  采纳: accepted.length, 丢弃: rejected.length,
  结论: accepted.map((x) => ({ 结论: x.claim, 引用: `${x.id}：${x.quote.slice(0, 30)}…` })),
  丢弃原因: rejected.slice(0, 5),
  提示: WRITE ? '' : '（dry-run，未写入；加 --write 执行）',
}, null, 2));

if (!WRITE || !accepted.length) process.exit(0);

// 写入父页：新增小节
const section = '## 证据提炼（来自待整合素材）';
const newLines = accepted.map((x) => `- ${x.claim}（${x.id}：「${x.quote}」）`);
let body = parent.body;
if (body.includes(section)) body = body.replace(section, `${section}\n\n${newLines.join('\n')}`);
else body = `${body.replace(/\n+$/, '')}\n\n${section}\n\n${newLines.join('\n')}\n`;
const mergedIds = [...new Set([...(get(parent.fm, 'sources').match(/[A-Z]\d{3}/g) || []), ...accepted.map((x) => x.id)])];
const parentFm = parent.fm.replace(/^sources:.*$/m, `sources: [${mergedIds.map((x) => `"${x}"`).join(', ')}]`)
  .replace(/^updated:.*$/m, `updated: ${new Date().toISOString().slice(0, 10)}`);
fs.writeFileSync(parentFile, `---\n${parentFm}\n---\n\n${body.replace(/\n+$/, '')}\n`, 'utf8');

// 从暂存页移除已整合的条目
const usedIds = new Set(accepted.map((x) => x.id));
const keptLines = stage.body.split('\n').filter((l) => {
  const m = l.match(evRe);
  return !(m && usedIds.has(m[1]) && accepted.some((a) => a.id === m[1] && norm(a.quote) === norm(m[2])));
});
const remainIds = [...new Set((keptLines.join('\n').match(/[A-Z]\d{3}/g) || []))];
const stageFm = stage.fm.replace(/^sources:.*$/m, `sources: [${remainIds.map((x) => `"${x}"`).join(', ')}]`);
fs.writeFileSync(stageFile, `---\n${stageFm}\n---\n\n${keptLines.join('\n').replace(/\n+$/, '')}\n`, 'utf8');

fs.appendFileSync(path.join(dir, 'log.md'), `\n## ${new Date().toISOString().slice(0, 10)} · 暂存整合\n\n- ${parentName} ← 从暂存页整合 ${accepted.length} 条（${accepted.map((x) => x.id).join('、')}）\n`, 'utf8');
console.log(JSON.stringify({ 已写入: { 父页: path.basename(parentFile), 新增结论: accepted.length, 暂存剩余: keptLines.filter((l) => evRe.test(l)).length } }, null, 2));
