// 一键自检：校验 → 检索回归 → 回答协议，输出 PASS/FAIL。
// 用法: node selftest.mjs <corpus> [--quick] [--cases review/检索评测集.json] [--llm]
//   --quick 只跑前 25 条；--llm 用环境变量里的模型跑 10 条真答案（否则用抽取式基线）
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const run = (script, args) => execFileSync(process.execPath, [path.join(HERE, script), ...args], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });

const [, , dir, ...rest] = process.argv;
if (!dir) { console.error('用法: node selftest.mjs <corpus> [--quick] [--cases f.json] [--llm]'); process.exit(2); }
const opt = {};
for (let i = 0; i < rest.length; i++) if (rest[i].startsWith('--')) opt[rest[i].slice(2)] = rest[i + 1] && !rest[i + 1].startsWith('--') ? rest[++i] : true;

const casesFile = opt.cases || 'review/检索评测集.json';
const LIMIT = opt.quick ? 25 : 0;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'jwiki-selftest-'));
let casesPath = path.join(dir, casesFile);

// --quick：截取前 N 条，避免全量耗时
if (LIMIT) {
  const suite = JSON.parse(fs.readFileSync(casesPath, 'utf8'));
  const cut = { ...suite, cases: (suite.cases || []).slice(0, LIMIT) };
  casesPath = path.join(tmp, 'quick.json');
  fs.writeFileSync(casesPath, JSON.stringify(cut), 'utf8');
}

const result = { 语料: path.basename(dir), 步骤: {} };
const fails = [];

// ① 校验
try {
  const v = JSON.parse(run('jwiki.mjs', ['verify', dir]));
  result.步骤.校验 = { errors: v.errors?.length || 0, warnings: v.warnings?.length || 0, raw: v.raw, pages: v.pages };
  if ((v.errors?.length || 0) > 0) fails.push('校验有 error');
} catch (e) {
  result.步骤.校验 = { error: String(e.message || e).split('\n')[0] };
  fails.push('校验执行失败');
}

// ② 检索回归
try {
  const out = path.join(tmp, 'eval.json');
  run('eval-retrieval.mjs', [dir, '--cases', casesPath, '--k', '10', '--jobs', '8', '--out', out]);
  const r = JSON.parse(fs.readFileSync(out, 'utf8')).report;
  result.步骤.检索 = {
    样本: r.样本.合计, R1: r.总体['Recall@1'], R5: r.总体['Recall@5'],
    误拒: r.拒答.误拒率, 负样本拒答: r.分层?.negative?.拒答率,
    多跳: r.分层?.['multi-hop']?.['全中率@10'] || null,
    耗时秒: r.性能.耗时秒,
  };
  if (parseFloat(r.总体['Recall@1']) < 80) fails.push('Recall@1 低于 80%');
  if (parseFloat(r.拒答.误拒率) > 8) fails.push('误拒率高于 8%');
} catch (e) {
  result.步骤.检索 = { error: String(e.message || e).split('\n')[0] };
  fails.push('检索评测执行失败');
}

// ③ 回答协议
try {
  const answers = path.join(tmp, 'answers.jsonl');
  const useLlm = opt.llm && process.env.LLM_BASE_URL && process.env.LLM_API_KEY && process.env.LLM_MODEL;
  if (useLlm) {
    run('gen-answers.mjs', [dir, '--cases', casesPath, '--limit', '10', '--jobs', '4', '--out', answers]);
  } else {
    run('answer-eval.mjs', [dir, '--generate', casesPath, '--limit', '15', '--out', answers]);
  }
  const chk = JSON.parse(run('answer-eval.mjs', [dir, '--check', answers]));
  result.步骤.回答协议 = { 模式: useLlm ? 'model' : 'extractive', ...chk };
  if (parseFloat(chk['引用逐字率']) < 99) fails.push('引用逐字率低于 99%');
  if (parseFloat(chk['应答有引用率']) < 90) fails.push('应答有引用率低于 90%');
} catch (e) {
  result.步骤.回答协议 = { error: String(e.message || e).split('\n')[0] };
  fails.push('回答协议执行失败');
}

result.通过 = fails.length === 0;
result.失败项 = fails;
console.log(JSON.stringify(result, null, 2));
fs.rmSync(tmp, { recursive: true, force: true });
process.exit(result.通过 ? 0 : 1);
