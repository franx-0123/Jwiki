// 暂存页整合（全量/并发）：证据 → 结论 → 双校验（逐字 + 一致性）→ 写入父页。
// 用法:
//   node integrate-staging.mjs <corpus> <父页名> [--take 6] [--write]
//   node integrate-staging.mjs <corpus> --all [--jobs 4] [--take 6] [--write] [--no-entail]
import fs from 'node:fs';
import path from 'node:path';

const [, , dir, ...rest] = process.argv;
if (!dir) { console.error('用法见文件头'); process.exit(2); }
const opt = {};
const pos = [];
for (let i = 0; i < rest.length; i++) {
  if (rest[i].startsWith('--')) {
    const k = rest[i].slice(2);
    const v = rest[i + 1] && !rest[i + 1].startsWith('--') ? rest[++i] : true;
    opt[k] = v;
  } else pos.push(rest[i]);
}
const TAKE = Number(opt.take || 6);
const WRITE = Boolean(opt.write);
const JOBS = Math.max(1, Number(opt.jobs || 4));
const ENTAIL = opt['no-entail'] ? false : true;
const BASE = String(process.env.LLM_BASE_URL || '').replace(/\/+$/, '');
const KEY = process.env.LLM_API_KEY || '';
const MODEL = process.env.LLM_MODEL || '';
if (!BASE || !KEY || !MODEL) { console.error('需要 LLM_BASE_URL / LLM_API_KEY / LLM_MODEL'); process.exit(2); }

function walk(d, out = []) {
  if (!fs.existsSync(d)) return out;
  for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    const p = path.join(d, e.name);
    if (e.isDirectory()) walk(p, out); else if (e.name.endsWith('.md')) out.push(p);
  }
  return out;
}
const evRe = /^-\s+\*\*([A-Z]\d{3})\*\*｜.*｜「(.+)」\s*$/;
const norm = (s) => s.replace(/\s+/g, '').replace(/[「」""'']/g, '');
const FILE = walk(path.join(dir, 'wiki'));
const parse = (file) => {
  const t = fs.readFileSync(file, 'utf8');
  const fm = (t.match(/^---\n([\s\S]*?)\n---/) || [])[1] || '';
  return { fm, body: t.replace(/^---\n[\s\S]*?\n---\n?/, ''), file };
};
const get = (fm, k) => (fm.match(new RegExp(`^${k}:\\s*(.+)$`, 'm')) || [])[1] || '';
const rawCache = new Map();
const rawText = (id) => {
  if (rawCache.has(id)) return rawCache.get(id);
  const f = walk(path.join(dir, 'raw')).find((p) => path.basename(p).startsWith(id + ' '));
  const t = f ? fs.readFileSync(f, 'utf8').replace(/^---\n[\s\S]*?\n---\n?/, '') : '';
  rawCache.set(id, t);
  return t;
};

async function chat(messages, temperature = 0.2) {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), 90000);
  try {
    const resp = await fetch(`${BASE}/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${KEY}` },
      body: JSON.stringify({ model: MODEL, temperature, messages }),
      signal: ac.signal,
    });
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    const j = await resp.json();
    return j.choices?.[0]?.message?.content || '';
  } finally { clearTimeout(timer); }
}

// 一致性校验：逐条问"引文是否支持这个结论"
async function entail(claims) {
  if (!claims.length) return claims;
  const prompt = [
    '下面每组是"结论 + 引文"。请判断引文是否**直接支持**该结论（结论中的断言必须能在引文里找到依据，不能靠常识补充）。',
    '只输出每组的判定，一行一条，格式：编号 支持 / 编号 不支持',
    '',
    ...claims.map((c, i) => `${i + 1}. 结论：${c.claim}\n   引文：${c.quote}`),
  ].join('\n');
  let out = '';
  try { out = await chat([{ role: 'system', content: '你是严格的事实核查员，只做支持性判定。' }, { role: 'user', content: prompt }], 0); } catch { return claims; }
  const keep = new Set();
  for (const line of out.split('\n')) {
    const m = line.match(/^\s*(\d+)\s*[.、:]?\s*(支持|不支持)/);
    if (m && m[2] === '支持') keep.add(Number(m[1]));
  }
  if (!keep.size) return [];   // 全判不支持时宁可全丢
  return claims.filter((_, i) => keep.has(i + 1));
}

async function integrateOne(parentName) {
  const parentFile = FILE.find((f) => path.basename(f, '.md') === parentName);
  const stageFile = FILE.find((f) => path.basename(f, '.md') === `${parentName}·待整合素材`);
  if (!parentFile || !stageFile) return { 父页: parentName, 跳过: '缺父页或暂存页' };
  const parent = parse(parentFile);
  const stage = parse(stageFile);
  const evidence = stage.body.split('\n').map((l) => { const m = l.match(evRe); return m ? { id: m[1], quote: m[2], line: l } : null; }).filter(Boolean);
  if (!evidence.length) return { 父页: parentName, 跳过: '暂存页无证据' };
  const picked = evidence.slice(0, TAKE);

  const prompt = [
    `你在整理知识库页面「${get(parent.fm, 'title').replace(/^"|"$/g, '') || parentName}」。`,
    '把下面证据改写成 3–5 条结论：',
    '1. 每条一句话，陈述句，不用"可能/也许"；',
    '2. 每条后紧跟：（编号：「原文」），原文必须从下面逐字复制，不改字、不加省略号；',
    '3. 一条结论只引一段原文；',
    '4. 只保留与页面主题直接相关的证据，不相关的一条也不要写；',
    '5. 只输出结论行。',
    '',
    '证据：',
    ...picked.map((x) => `${x.id}：「${x.quote}」`),
  ].join('\n');

  let content = '';
  try {
    content = await chat([
      { role: 'system', content: '你是知识库整理助手，只做"把证据改写成结论"，严格遵守引文逐字规则。' },
      { role: 'user', content: prompt },
    ]);
  } catch (e) { return { 父页: parentName, 错误: String(e.message || e).slice(0, 60) }; }

  // 词面覆盖率：结论的二元组有多少出现在引文里。低于门限 → 不写正文，转待核清单。
  const COV_MIN = Number(opt['cov-min'] || 0.5);
  const coverage = (claim, quote) => {
    const c = norm(claim).replace(/[^\u4e00-\u9fa5A-Za-z0-9]/g, '');
    const q = norm(quote).replace(/[^\u4e00-\u9fa5A-Za-z0-9]/g, '');
    if (c.length < 5) return 1;
    let hit = 0;
    for (let i = 0; i < c.length - 1; i++) if (q.includes(c.slice(i, i + 2))) hit++;
    return hit / (c.length - 1);
  };

  const accepted = [], rejected = [], needsReview = [];
  for (const line of content.split('\n').map((s) => s.trim()).filter(Boolean)) {
    const m = line.match(/^(?:[-*]\s*)?(.+?)（([A-Z]\d{3})[：:]\s*「([^」]+)」）\s*$/);
    if (!m) { rejected.push('格式不符'); continue; }
    const [, claim, id, quote] = m;
    if (!norm(rawText(id)).includes(norm(quote))) { rejected.push(`${id} 引文非逐字`); continue; }
    const cov = coverage(claim, quote);
    if (cov < COV_MIN) { needsReview.push({ 父页: parentName, id, claim: claim.trim(), quote, 覆盖率: +cov.toFixed(2) }); continue; }
    accepted.push({ claim: claim.trim(), id, quote, cov: +cov.toFixed(2) });
  }
  if (WRITE && needsReview.length) {
    fs.appendFileSync(path.join(dir, 'review', '待核结论.jsonl'),
      needsReview.map((x) => JSON.stringify({ ...x, 原因: '结论词面覆盖率过低', 时间: new Date().toISOString() })).join('\n') + '\n', 'utf8');
  }

  // 一致性校验
  let supported = accepted;
  if (ENTAIL && accepted.length) {
    supported = await entail(accepted);
    if (supported.length < accepted.length) rejected.push(`一致性未通过 ${accepted.length - supported.length}`);
  }

  if (!WRITE || !supported.length) {
    return { 父页: parentName, 证据: evidence.length, 投喂: picked.length, 逐字通过: accepted.length, 一致性通过: supported.length, 丢弃: rejected.slice(0, 3) };
  }

  // 写入父页
  const section = '## 证据提炼（来自待整合素材）';
  const newLines = supported.map((x) => `- ${x.claim}（${x.id}：「${x.quote}」）`);
  let body = parent.body;
  if (body.includes(section)) {
    body = body.replace(section, `${section}\n\n${newLines.join('\n')}`);
  } else {
    body = `${body.replace(/\n+$/, '')}\n\n${section}\n\n${newLines.join('\n')}\n`;
  }
  const mergedIds = [...new Set([...(get(parent.fm, 'sources').match(/[A-Z]\d{3}/g) || []), ...supported.map((x) => x.id)])];
  const parentFm = parent.fm
    .replace(/^sources:.*$/m, `sources: [${mergedIds.map((x) => `"${x}"`).join(', ')}]`)
    .replace(/^updated:.*$/m, `updated: ${new Date().toISOString().slice(0, 10)}`);
  fs.writeFileSync(parentFile, `---\n${parentFm}\n---\n\n${body.replace(/\n+$/, '')}\n`, 'utf8');

  // 从暂存页删除已整合证据
  const used = new Set(supported.map((x) => `${x.id}|${norm(x.quote)}`));
  const keptLines = stage.body.split('\n').filter((l) => { const m = l.match(evRe); return !(m && used.has(`${m[1]}|${norm(m[2])}`)); });
  const remainIds = [...new Set((keptLines.join('\n').match(/[A-Z]\d{3}/g) || []))];
  const stageFm = stage.fm.replace(/^sources:.*$/m, `sources: [${remainIds.map((x) => `"${x}"`).join(', ')}]`);
  fs.writeFileSync(stageFile, `---\n${stageFm}\n---\n\n${keptLines.join('\n').replace(/\n+$/, '')}\n`, 'utf8');
  fs.appendFileSync(path.join(dir, 'log.md'), `\n## ${new Date().toISOString().slice(0, 10)} · 暂存整合\n\n- ${parentName} ← ${supported.length} 条（${supported.map((x) => x.id).join('、')}）\n`, 'utf8');

  return { 父页: parentName, 证据: evidence.length, 投喂: picked.length, 逐字通过: accepted.length, 一致性通过: supported.length, 已写入: supported.length, 丢弃: rejected.slice(0, 3) };
}

const targets = opt.all
  ? FILE.filter((f) => path.basename(f, '.md').endsWith('·待整合素材')).map((f) => path.basename(f, '.md').replace(/·待整合素材$/, ''))
  : [pos[0]].filter(Boolean);
if (!targets.length && !opt['main-page'] && !opt['all-main']) { console.error('没有目标页'); process.exit(2); }

const results = [];
const queue = [...targets];
async function worker() {
  for (;;) {
    const t = queue.shift();
    if (!t) return;
    try { results.push(await integrateOne(t)); } catch (e) { results.push({ 父页: t, 错误: String(e.message || e).slice(0, 60) }); }
    process.stderr.write(`\r进度 ${results.length}/${targets.length}`);
  }
}
if (queue.length) await Promise.all(Array.from({ length: Math.min(JOBS, queue.length) }, () => worker()));

const sum = (k) => results.reduce((s, r) => s + (r[k] || 0), 0);
console.log(JSON.stringify({
  模式: WRITE ? '写入' : 'dry-run',
  页数: results.length,
  投喂: sum('投喂'), 逐字通过: sum('逐字通过'), 一致性通过: sum('一致性通过'), 已写入: sum('已写入'),
  失败: results.filter((r) => r.错误 || r.跳过).length,
  明细: results.sort((a, b) => (b.已写入 || 0) - (a.已写入 || 0)),
}, null, 2));

// ── 主页面模式：把页面自己的「## 证据补充（逐字摘录）」整合成结论（--all-main / --main 页名）
async function integrateMain(pageName) {
  const file = FILE.find((f) => path.basename(f, '.md') === pageName);
  if (!file) return { 页: pageName, 跳过: '页面不存在' };
  const page = parse(file);
  const secStart = page.body.indexOf('## 证据补充');
  if (secStart < 0) return { 页: pageName, 跳过: '无证据补充小节' };
  const head = page.body.slice(0, secStart);
  const section = page.body.slice(secStart);
  const evLines = section.split('\n').filter((l) => evRe.test(l));
  if (!evLines.length) return { 页: pageName, 跳过: '证据补充里没有可解析行' };
  const evidence = evLines.map((l) => { const m = l.match(evRe); return { id: m[1], quote: m[2], line: l }; });
  const picked = evidence.slice(0, TAKE);

  const prompt = [
    `你在整理知识库页面「${get(page.fm, 'title').replace(/^"|"$/g, '') || pageName}」。`,
    '把下面证据改写成 3–5 条结论：每条一句话陈述句；每条后紧跟（编号：「原文」），原文必须逐字复制；一条结论只引一段；只保留与页面直接相关的；只输出结论行。',
    '',
    '证据：',
    ...picked.map((x) => `${x.id}：「${x.quote}」`),
  ].join('\n');
  let content = '';
  try {
    content = await chat([
      { role: 'system', content: '你是知识库整理助手，只做"把证据改写成结论"，严格遵守引文逐字规则。' },
      { role: 'user', content: prompt },
    ]);
  } catch (e) { return { 页: pageName, 错误: String(e.message || e).slice(0, 60) }; }

  const accepted = [];
  for (const line of content.split('\n').map((s) => s.trim()).filter(Boolean)) {
    const m = line.match(/^(?:[-*]\s*)?(.+?)（([A-Z]\d{3})[：:]\s*「([^」]+)」）\s*$/);
    if (!m) continue;
    const [, claim, id, quote] = m;
    if (!norm(rawText(id)).includes(norm(quote))) continue;
    accepted.push({ claim: claim.trim(), id, quote });
  }
  const supported = ENTAIL && accepted.length ? await entail(accepted) : accepted;
  if (!WRITE || !supported.length) return { 页: pageName, 证据: evidence.length, 投喂: picked.length, 逐字通过: accepted.length, 一致性通过: supported.length };

  const outLines = supported.map((x) => `- ${x.claim}（${x.id}：「${x.quote}」）`);
  let body = head;
  if (body.includes('## 证据提炼（来自待整合素材）')) {
    body = body.replace('## 证据提炼（来自待整合素材）', `## 证据提炼（来自待整合素材）\n\n${outLines.join('\n')}`);
  } else {
    body = `${body.replace(/\n+$/, '')}\n\n## 证据提炼（来自待整合素材）\n\n${outLines.join('\n')}\n`;
  }
  const used = new Set(supported.map((x) => `${x.id}|${norm(x.quote)}`));
  const remainSection = section.split('\n').filter((l) => { const m = l.match(evRe); return !(m && used.has(`${m[1]}|${norm(m[2])}`)); }).join('\n');
  const mergedIds = [...new Set([...(get(page.fm, 'sources').match(/[A-Z]\d{3}/g) || []), ...supported.map((x) => x.id)])];
  const fm = page.fm.replace(/^sources:.*$/m, `sources: [${mergedIds.map((x) => `"${x}"`).join(', ')}]`)
    .replace(/^updated:.*$/m, `updated: ${new Date().toISOString().slice(0, 10)}`);
  fs.writeFileSync(file, `---\n${fm}\n---\n\n${body.replace(/\n+$/, '')}\n\n${remainSection.replace(/\n+$/, '')}\n`, 'utf8');
  fs.appendFileSync(path.join(dir, 'log.md'), `\n## ${new Date().toISOString().slice(0, 10)} · 主页面整合\n\n- ${pageName} ← ${supported.length} 条\n`, 'utf8');
  return { 页: pageName, 证据: evidence.length, 投喂: picked.length, 逐字通过: accepted.length, 一致性通过: supported.length, 已写入: supported.length };
}

if (opt['main-page'] || opt['all-main']) {
  const mains = opt['all-main']
    ? FILE.filter((f) => !path.basename(f, '.md').endsWith('·待整合素材'))
        .filter((f) => fs.readFileSync(f, 'utf8').includes('## 证据补充'))
        .map((f) => path.basename(f, '.md'))
    : [String(opt['main-page'])];
  const q2 = [...mains]; const res2 = [];
  async function w2() {
    for (;;) {
      const t = q2.shift(); if (!t) return;
      try { res2.push(await integrateMain(t)); } catch (e) { res2.push({ 页: t, 错误: String(e.message || e).slice(0, 60) }); }
      process.stderr.write(`\r主页面进度 ${res2.length}/${mains.length}`);
    }
  }
  await Promise.all(Array.from({ length: Math.min(JOBS, q2.length) }, () => w2()));
  const s2 = (k) => res2.reduce((s, r) => s + (r[k] || 0), 0);
  console.log(JSON.stringify({
    模式: WRITE ? '写入（主页面）' : 'dry-run（主页面）',
    页数: res2.length, 投喂: s2('投喂'), 逐字通过: s2('逐字通过'), 一致性通过: s2('一致性通过'), 已写入: s2('已写入'),
    明细: res2.sort((a, b) => (b.已写入 || 0) - (a.已写入 || 0)),
  }, null, 2));
  process.exit(0);
}
