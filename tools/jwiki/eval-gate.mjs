#!/usr/bin/env node
/**
 * eval-gate.mjs —— 召回门线 + 快照 lock
 *
 * 解决什么问题
 *   检索代码或评测集一改，指标可能悄悄退化，没人发现。这个脚本做三件事：
 *     1. 跑评测并按门线判定通过/不通过；
 *     2. 把「jwiki.mjs 的哈希 + 评测集哈希 + 当时的指标」冻结进 lock 文件；
 *     3. --check 校验 lock：检索代码或题集变了就要求重跑，防止无声退化。
 *
 * 用法
 *   node eval-gate.mjs <库> [--cases 路径] [--k 10] [--out 报告路径]
 *   node eval-gate.mjs <库> --write-lock        # 跑门线并冻结 lock（建立基线）
 *   node eval-gate.mjs <库> --check             # 只校验 lock 是否仍然有效
 *   node eval-gate.mjs <库> --gate "r1=60,r5=90,r10=95,neg=80,falseReject=6"
 *
 * 门线默认值（系统管理部库实测后的保守线；换库请用 --gate 调整）
 *   R@1 ≥ 60%   R@5 ≥ 90%   R@10 ≥ 95%   负样本拒答 ≥ 80%   正样本误拒 ≤ 6%
 *
 * 退出码
 *   0 = 通过    1 = 门线不通过    2 = 参数/环境错误    3 = lock 失效
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const EVAL = path.join(HERE, 'eval-retrieval.mjs');
const CTL = path.join(HERE, 'jwiki.mjs');

const [, , dirArg, ...rest] = process.argv;
const die = (m, code = 2) => { console.error(`错误：${m}`); process.exit(code); };
if (!dirArg || dirArg.startsWith('--')) {
  console.error(`用法:
  node eval-gate.mjs <库> [--cases 路径] [--k 10]
  node eval-gate.mjs <库> --write-lock
  node eval-gate.mjs <库> --check
  node eval-gate.mjs <库> --gate "r1=60,r5=90,r10=95,neg=80,falseReject=6"`);
  process.exit(2);
}

const opt = {};
for (let i = 0; i < rest.length; i++) {
  if (rest[i].startsWith('--')) opt[rest[i].slice(2)] = rest[i + 1] && !rest[i + 1].startsWith('--') ? rest[++i] : true;
}

const DIR = path.resolve(dirArg);
if (!fs.existsSync(path.join(DIR, 'corpus.json'))) die(`不是知识库：${DIR}`);

const CASES = opt.cases ? path.resolve(opt.cases) : path.join(DIR, 'review', '检索评测集.json');
if (!fs.existsSync(CASES)) die(`找不到评测集：${CASES}`);
const K = Number(opt.k || 10);
const LOCK = path.join(DIR, 'review', 'recall.lock.json');

// ---- 门线 ----
const DEFAULT_GATE = { r1: 60, r5: 90, r10: 95, neg: 80, falseReject: 6 };
let GATE = { ...DEFAULT_GATE };
if (opt.gate) {
  for (const kv of String(opt.gate).split(',')) {
    const [k, v] = kv.split('=').map((s) => s.trim());
    if (k in GATE) GATE[k] = Number(v);
    else console.error(`  忽略未知门线项：${k}`);
  }
}

const sha256 = (p) => crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
const readJSON = (p, fb) => (fs.existsSync(p) ? JSON.parse(fs.readFileSync(p, 'utf8')) : fb);
const pct = (s) => Number(String(s).replace('%', ''));

// ---- --check：只校验 lock ----
function checkLock() {
  const lock = readJSON(LOCK, null);
  if (!lock) {
    console.error(`没有 lock 文件：${path.relative(DIR, LOCK)}`);
    console.error(`先建立基线：node eval-gate.mjs "${DIR}" --write-lock`);
    process.exit(3);
  }
  const nowCtl = sha256(CTL);
  const nowCases = sha256(CASES);
  const problems = [];
  if (nowCtl !== lock.jwikiSha256) problems.push(`检索代码已变更（jwiki.mjs ${lock.jwikiSha256.slice(0, 12)} → ${nowCtl.slice(0, 12)}）`);
  if (nowCases !== lock.casesSha256) problems.push(`评测集已变更（${lock.casesSha256.slice(0, 12)} → ${nowCases.slice(0, 12)}）`);

  console.log(`lock：${path.relative(DIR, LOCK)}　建立于 ${lock.createdAt}`);
  console.log(`  基线指标：${Object.entries(lock.metrics).map(([k, v]) => `${k}=${v}`).join('  ')}`);
  if (!problems.length) {
    console.log('✅ lock 有效：检索代码与评测集均未变化');
    process.exit(0);
  }
  console.error('⚠️ lock 失效：');
  for (const p of problems) console.error(`  - ${p}`);
  console.error(`\n请重跑门线确认没有退化：node eval-gate.mjs "${DIR}"`);
  process.exit(3);
}

if (opt.check) checkLock();

// ---- 跑评测 ----
const tmpOut = path.join(DIR, 'review', `.gate-report-${Date.now()}.json`);
try {
  execFileSync(process.execPath, [EVAL, DIR, '--cases', CASES, '--k', String(K), '--out', tmpOut], {
    encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'],
  });
} catch (e) {
  die(`评测执行失败：${String(e.stderr || e.message).slice(0, 400)}`);
}

const report = readJSON(tmpOut, null);
try { fs.unlinkSync(tmpOut); } catch {}
if (!report || !report.report) die('评测没有产出报告');

const overall = report.report.总体 || {};
const rows = report.rows || [];
const cases = readJSON(CASES, { cases: [] }).cases || [];

// ---- 计算指标 ----
const metrics = {
  'R@1': pct(overall['Recall@1']),
  'R@5': pct(overall['Recall@5']),
  'R@10': pct(overall['Recall@10']),
  MRR: typeof overall.MRR === 'number' ? +overall.MRR.toFixed(3) : Number(overall.MRR),
};

// 负样本 / 误拒：按 kind 与 sufficient 逐条统计
const byQ = new Map(rows.map((r) => [r.q, r]));
let negTotal = 0, negRefused = 0, posTotal = 0, posRefused = 0;
for (const c of cases) {
  const r = byQ.get(c.q);
  if (!r) continue;
  const refused = r.sufficient === false;
  // 只按 kind 判定负样本：multi-hop 的 expect 可能为 null，用 expect==null 会把它误算进负样本
  if (c.kind === 'negative') { negTotal++; if (refused) negRefused++; }
  else { posTotal++; if (refused) posRefused++; }
}
if (opt.debug) console.error('[dbg]', JSON.stringify({ cases: cases.length, rows: rows.length, negTotal, negRefused, posTotal, posRefused, rowSample: rows[0] && rows[0].q, caseSample: cases[0] && cases[0].q }));
metrics['负样本拒答'] = negTotal ? +((negRefused / negTotal) * 100).toFixed(1) : null;
metrics['误拒'] = posTotal ? +((posRefused / posTotal) * 100).toFixed(1) : null;
metrics['样本'] = Object.keys(overall).length ? overall['样本'] : rows.length;

// ---- 判定 ----
const checks = [
  { name: 'R@1', value: metrics['R@1'], gate: GATE.r1, op: '>=' },
  { name: 'R@5', value: metrics['R@5'], gate: GATE.r5, op: '>=' },
  { name: 'R@10', value: metrics['R@10'], gate: GATE.r10, op: '>=' },
  { name: '负样本拒答', value: metrics['负样本拒答'], gate: GATE.neg, op: '>=' },
  { name: '误拒', value: metrics['误拒'], gate: GATE.falseReject, op: '<=' },
];

let pass = true;
console.log(`\n知识库：${readJSON(path.join(DIR, 'corpus.json'), {}).name}　样本 ${metrics['样本']}　Top-${K}`);
console.log('─'.repeat(64));
for (const c of checks) {
  if (c.value === null || Number.isNaN(c.value)) { console.log(`  ${c.name.padEnd(10)} —（无样本，跳过）`); continue; }
  const ok = c.op === '>=' ? c.value >= c.gate : c.value <= c.gate;
  if (!ok) pass = false;
  console.log(`  ${ok ? '✅' : '❌'} ${c.name.padEnd(10)} ${String(c.value).padStart(6)}%　门线 ${c.op} ${c.gate}%`);
}
console.log('─'.repeat(64));
console.log(`MRR：${metrics.MRR}`);
console.log(pass ? '门线通过 ✅' : '门线不通过 ❌');

// ---- 写 lock ----
if (opt['write-lock']) {
  const lock = {
    version: 1,
    createdAt: new Date().toISOString(),
    corpus: readJSON(path.join(DIR, 'corpus.json'), {}).name,
    casesFile: path.relative(DIR, CASES).split(path.sep).join('/'),
    jwikiSha256: sha256(CTL),
    casesSha256: sha256(CASES),
    topK: K,
    gate: GATE,
    metrics,
    passed: pass,
  };
  fs.mkdirSync(path.dirname(LOCK), { recursive: true });
  fs.writeFileSync(LOCK, JSON.stringify(lock, null, 2) + '\n', 'utf8');
  console.log(`\n已写入 lock：${path.relative(DIR, LOCK)}`);
  console.log(`提示：之后改检索代码或评测集，跑 --check 会提示需要重跑门线`);
}

process.exit(pass ? 0 : 1);

