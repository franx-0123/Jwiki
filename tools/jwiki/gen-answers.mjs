// 真实模型答题（L5）：调用 OpenAI 兼容的 /chat/completions，产出与抽取式基线同格式的 JSONL。
// 产出后用 answer-eval.mjs --check 校验（引用合法性、逐字率、拒答一致性）。
//
// 用法:
//   node gen-answers.mjs <corpus> --cases review/检索评测集.json --limit 10 --out review/答案-模型.jsonl
//   node gen-answers.mjs <corpus> --cases ... --dry-run        # 只打印第一条的提示词，不调用
//
// 环境变量（或用同名参数覆盖）：
//   LLM_BASE_URL  https://api.deepseek.com/v1        （OpenAI 兼容即可）
//   LLM_API_KEY   sk-...
//   LLM_MODEL     deepseek-chat
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CTL = path.join(HERE, 'jwiki.mjs');

const [, , dir, ...rest] = process.argv;
if (!dir) { console.error('用法见文件头'); process.exit(2); }
const opt = {};
for (let i = 0; i < rest.length; i++) if (rest[i].startsWith('--')) opt[rest[i].slice(2)] = rest[i + 1] && !rest[i + 1].startsWith('--') ? rest[++i] : true;

const BASE = String(opt['base-url'] || process.env.LLM_BASE_URL || '').replace(/\/+$/, '');
const KEY = opt['api-key'] || process.env.LLM_API_KEY || '';
const MODEL = opt.model || process.env.LLM_MODEL || '';
const JOBS = Math.max(1, Number(opt.jobs || 4));
const LIMIT = Number(opt.limit || 0);
const TEMP = Number(opt.temperature ?? 0);
const TIMEOUT = Number(opt.timeout || 60000);
const DRY = Boolean(opt['dry-run']);

function walk(d, out = []) {
  if (!fs.existsSync(d)) return out;
  for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    const p = path.join(d, e.name);
    if (e.isDirectory()) walk(p, out); else out.push(p);
  }
  return out;
}

// 从页面正文抽"带 id 的逐字引用"，作为可引用的证据
function extractRefs(body) {
  const out = [];
  const reA = /（([A-Z]\d{3})[：:]\s*「([^」]+)」）/g;
  const reB = /「([^」]+)」（([A-Z]\d{3})）/g;
  let m;
  while ((m = reA.exec(body))) out.push({ id: m[1], quote: m[2] });
  while ((m = reB.exec(body))) out.push({ id: m[2], quote: m[1] });
  return out;
}

const q = (c) => new Promise((res, rej) => {
  execFile(process.execPath, [CTL, 'query', dir, c.q, '--k', String(opt.k || 3)], { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 }, (e, out) => e ? rej(e) : res(JSON.parse(out)));
});

function buildContext(r, query = '') {
  // 按与查询的词面重合度挑引用：只取"页面开头 3 条"会让相关页也答不上来
  const qTerms = new Set();
  const qn = String(query).replace(/[^\p{Script=Han}A-Za-z0-9]/gu, '');
  for (let i = 0; i + 2 <= qn.length; i++) qTerms.add(qn.slice(i, i + 2));
  const score = (s) => { let n = 0; for (const t of qTerms) if (s.includes(t)) n++; return n; };
  const pages = (r.pages || []).slice(0, 3).map((p, i) => {
    const fp = path.join(dir, p.file);
    // 混合打分：句子本身的词面覆盖（权重 2）+ 所在行的覆盖（权重 1）
    const body = fs.existsSync(fp) ? fs.readFileSync(fp, 'utf8').replace(/^---\n[\s\S]*?\n---\n?/, '') : '';
    const cand = [];
    for (const line of body.split('\n')) {
      if (!line.includes('「') || !/[A-Z]\d{3}/.test(line)) continue;
      const ls = score(line);
      for (const x of extractRefs(line)) cand.push({ ...x, line, s: 2 * score(x.quote) + ls });
    }
    cand.sort((a, b) => b.s - a.s);
    // 每页取 4 条、且来自至少 2 个不同行：只取一行会在长页面里"挑偏"
    const refs = [];
    const seenLine = new Set();
    for (const x of cand) {
      if (refs.length >= 4) break;
      if (refs.length >= 2 && seenLine.size < 2 && seenLine.has(x.line)) continue;
      if (refs.some((r) => r.id === x.id && r.quote === x.quote)) continue;
      refs.push({ id: x.id, quote: x.quote });
      seenLine.add(x.line);
    }
    const gist = (body.match(/##\s*概述\s*\n([\s\S]{0,600})/) || [])[1] ? (body.match(/##\s*概述\s*\n([\s\S]{0,600})/) || [])[1].split(`\n`).filter((l) => l.trim() && !l.startsWith(">")).slice(0, 2).join(" ").slice(0, 260) : "";
    return { n: i + 1, title: p.title, id: p.id, gist, refs };
  });
  const text = pages.map((p) => {
    const quotable = p.refs.length
      ? p.refs.map((x) => `（${x.id}：「${x.quote}」）`).join(' ')
      : '（本页暂无可引用原文）';
    return `[${p.n}] ${p.title}\n【要点·仅供参考，不可直接引用】${p.gist || '（无）'}\n【可引用原文·只能从这里逐字复制】${quotable}`;
  }).join('\n\n');
  const srcs = new Set();
  for (const p of (r.pages || []).slice(0, 3)) {
    const fp = path.join(dir, p.file);
    if (!fs.existsSync(fp)) continue;
    const fm = (fs.readFileSync(fp, 'utf8').match(/^---\n([\s\S]*?)\n---/) || [])[1] || '';
    for (const id of (fm.match(/[A-Z]\d{3}/g) || [])) srcs.add(id);
  }
  return { text, retrieved: (r.pages || []).map((p) => p.id), retrievedSources: [...srcs] };
}

const SYSTEM = [
  '你是知识库问答助手，必须严格遵守：',
  '1. 只能依据【参考资料】作答，不得使用任何外部知识。',
  '2. 括号里的引文只能逐字复制【可引用原文】中的一段，原样复制，不得改字、不得改写、不得加省略号；【要点】只用于理解，不可加引号引用。',
  '3. 每条结论后必须标注来源，格式为：（Q编号：「逐字引文」）。',
  '4. 只要【可引用原文】与问题相关，就必须给出答案并至少标注一条引用，不得直接拒答。',
  '5. 仅当所有【可引用原文】都与问题无关时，才回一句「知识库中没有找到可靠依据」。',
  '6. 答案不超过 200 字，用简洁书面语。',
].join('\n');

async function callModel(prompt) {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), TIMEOUT);
  try {
    const resp = await fetch(`${BASE}/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${KEY}` },
      body: JSON.stringify({ model: MODEL, temperature: TEMP, messages: [
        { role: 'system', content: SYSTEM },
        { role: 'user', content: prompt },
      ] }),
      signal: ac.signal,
    });
    if (!resp.ok) throw new Error(`HTTP ${resp.status}: ${(await resp.text()).slice(0, 200)}`);
    const j = await resp.json();
    // 记录 token 用量，便于成本核算
    return { content: j.choices?.[0]?.message?.content || '', usage: j.usage || null };
  } finally { clearTimeout(timer); }
}

const suitePath = path.isAbsolute(opt.cases || "review/检索评测集.json") ? opt.cases : path.join(dir, opt.cases || "review/检索评测集.json");
// merge 模式下 --cases 指的是"任务包"，不解析成套件
// 评测集是可选输入：--ask 单问、或库还没建评测集时，不该因此中断
const cases = opt.merge ? [] : (fs.existsSync(suitePath) ? (JSON.parse(fs.readFileSync(suitePath, "utf8")).cases || []) : []);
const picked = LIMIT ? cases.slice(0, LIMIT) : cases;

// ── 交接模式：导出给外部系统作答（不调用模型）
if (opt.export) {
  const bundlePath = path.isAbsolute(opt.export) ? opt.export : path.join(dir, opt.export);
  const lines = [];
  for (const c of picked) {
    const r = await q(c);
    const ctx = buildContext(r, c.q);
    lines.push(JSON.stringify({
      q: c.q, kind: c.kind, sufficient: r.sufficient,
      prompt: `【问题】${c.q}\n\n【参考资料】\n${ctx.text}`,
      retrieved: ctx.retrieved, retrievedSources: ctx.retrievedSources,
    }));
  }
  fs.writeFileSync(bundlePath, lines.join('\n') + '\n', 'utf8');
  console.log(`已导出 ${lines.length} 条待答任务：${bundlePath}`);
  console.log('外部系统按 { "q": ..., "answer": ... } 每行一条回填，再用 --merge 合并');
  process.exit(0);
}

// ── 交接模式：把外部系统给出的答案合并成可校验的 JSONL
if (opt.merge) {
  const bundle = new Map();
  const bp = path.join(dir, opt.bundle || 'review/答案-任务包.jsonl');
  for (const line of fs.readFileSync(path.isAbsolute(bp) ? bp : bp, 'utf8').split('\n').filter(Boolean)) {
    const x = JSON.parse(line); bundle.set(x.q, x);
  }
  const ap = path.isAbsolute(opt.merge) ? opt.merge : path.join(dir, opt.merge);
  const outRows = [];
  for (const line of fs.readFileSync(ap, 'utf8').split('\n').filter(Boolean)) {
    const a = JSON.parse(line);
    const b = bundle.get(a.q);
    if (!b) continue;
    const refs = extractRefs(a.answer || '');
    outRows.push({
      q: a.q, kind: b.kind, sufficient: b.sufficient,
      retrieved: b.retrieved, retrievedSources: b.retrievedSources,
      answer: a.answer || '', refs, model: a.model || 'external',
    });
  }
  const op = path.isAbsolute(opt.out) ? opt.out : path.join(dir, opt.out || 'review/答案-外部.jsonl');
  fs.writeFileSync(op, outRows.map((x) => JSON.stringify(x)).join('\n') + '\n', 'utf8');
  console.log(`已合并 ${outRows.length} 条 → ${op}`);
  process.exit(0);
}

// ── 单问模式：一条问题走完 检索 → 组上下文 → 生成 → 校验（不配置模型时退化为抽取式）
if (opt.ask) {
  const question = String(opt.ask);
  const r = await q({ q: question });
  const ctx = buildContext(r, question);
  let answer, refs = [], mode = 'extractive', usage = null;
  if (r.sufficient === false) {
    answer = '知识库中没有找到可靠依据。';
  } else if (BASE && KEY && MODEL) {
    const res = await callModel(`【问题】${question}\n\n【参考资料】\n${ctx.text}`);
    answer = res.content; usage = res.usage; mode = 'model';
    refs = extractRefs(answer);
  } else {
    // 无模型：只拼可引用原文，保证每条都能追回
    const lines = (r.pages || []).slice(0, 2).map((p) => {
      const fp = path.join(dir, p.file);
      const rs = fs.existsSync(fp) ? extractRefs(fs.readFileSync(fp, 'utf8')).slice(0, 2) : [];
      return `- ${p.title}：` + (rs.map((x) => `「${x.quote}」（${x.id}）`).join('；') || '（无可引用原文）');
    });
    answer = lines.join('\n');
    refs = extractRefs(answer);
  }
  // 校验引用：合法（来自命中页及其 sources）+ 逐字（能在素材原文里找到）
  const norm2 = (s) => s.replace(/\s+/g, '').replace(/[「」""'']/g, '');
  const rawTextOf = (id) => {
    const f = walk(path.join(dir, 'raw')).find((p) => path.basename(p).startsWith(id + ' '));
    return f ? fs.readFileSync(f, 'utf8').replace(/^---\n[\s\S]*?\n---\n?/, '') : '';
  };
  const checked = refs.map((x) => ({
    id: x.id,
    quote: x.quote.slice(0, 40),
    合法: ctx.retrieved.includes(x.id) || ctx.retrievedSources.includes(x.id),
    逐字: norm2(rawTextOf(x.id)).includes(norm2(x.quote)),
  }));
  console.log(JSON.stringify({
    问题: question,
    可回答: r.sufficient,
    原因: r.sufficientWhy,
    模式: mode,
    答案: answer,
    引用数: refs.length,
    引用校验: checked,
    全部通过: checked.every((c) => c.合法 && c.逐字),
    用量: usage,
  }, null, 2));
  process.exit(0);
}

if (DRY) {
  const r = await q(picked[0]);
  const ctx = buildContext(r, picked[0].q);
  console.log('=== system ===\n' + SYSTEM);
  console.log('\n=== user ===\n【问题】' + picked[0].q + '\n\n【参考资料】\n' + ctx.text);
  console.log('\n（dry-run：未调用模型）');
  process.exit(0);
}
if (!BASE || !KEY || !MODEL) {
  console.error('缺少配置：需要 LLM_BASE_URL / LLM_API_KEY / LLM_MODEL（或用 --base-url --api-key --model）');
  process.exit(2);
}

const out = [];
let done = 0, failed = 0;
async function worker(queue) {
  for (;;) {
    const c = queue.shift();
    if (!c) return;
    try {
      const r = await q(c);
      const ctx = buildContext(r, c.q);
      let answer, refs = [], usage = null;
      if (r.sufficient === false) {
        answer = '知识库中没有找到可靠依据。';
      } else {
        const res = await callModel(`【问题】${c.q}\n\n【参考资料】\n${ctx.text}`);
        answer = res.content;
        usage = res.usage;
        refs = extractRefs(answer);
      }
      out.push({ q: c.q, kind: c.kind, sufficient: r.sufficient, retrieved: ctx.retrieved, retrievedSources: ctx.retrievedSources, answer, refs, model: MODEL, usage });
      done++;
      process.stderr.write(`\r进度 ${done}/${picked.length}`);
    } catch (e) {
      failed++;
      out.push({ q: c.q, kind: c.kind, error: String(e.message || e) });
    }
  }
}
const queue = [...picked];
await Promise.all(Array.from({ length: Math.min(JOBS, queue.length) }, () => worker(queue)));

const outPath = path.isAbsolute(opt.out || 'review/答案-模型.jsonl') ? opt.out : path.join(dir, opt.out || 'review/答案-模型.jsonl');
fs.writeFileSync(outPath, out.map((x) => JSON.stringify(x)).join('\n') + '\n', 'utf8');
console.error(`\n完成：${done} 条，失败 ${failed} 条 → ${outPath}`);

// token 用量汇总（只有真正调用过模型才有）
const used = out.filter((x) => x.usage);
if (used.length) {
  const pin = used.reduce((s, x) => s + (x.usage.prompt_tokens || 0), 0);
  const pout = used.reduce((s, x) => s + (x.usage.completion_tokens || 0), 0);
  console.error(`token：输入 ${pin}（均 ${Math.round(pin / used.length)}/条）、输出 ${pout}（均 ${Math.round(pout / used.length)}/条），共调用 ${used.length} 次`);
}
console.error('下一步：node answer-eval.mjs <corpus> --check ' + path.relative(dir, outPath));
