// 评测报告对比：两份 eval-retrieval 输出 → 逐条翻转、分层差值、McNemar 显著性。
// 用法: node eval-diff.mjs <基线.json> <新版.json> [--k 1] [--out 对比.json]
import fs from 'node:fs';

const [, , aPath, bPath, ...rest] = process.argv;
if (!aPath || !bPath) { console.error('用法: node eval-diff.mjs <基线.json> <新版.json> [--k 1] [--out x.json]'); process.exit(2); }
const opt = {};
for (let i = 0; i < rest.length; i++) if (rest[i].startsWith('--')) opt[rest[i].slice(2)] = rest[i + 1] && !rest[i + 1].startsWith('--') ? rest[++i] : true;
const K = Number(opt.k || 1);

const A = JSON.parse(fs.readFileSync(aPath, 'utf8'));
const B = JSON.parse(fs.readFileSync(bPath, 'utf8'));
const byQ = (r) => new Map(r.rows.map((x) => [x.q, x]));

const ra = byQ(A), rb = byQ(B);
const common = [...ra.keys()].filter((q) => rb.has(q));
const onlyA = [...ra.keys()].filter((q) => !rb.has(q));
const onlyB = [...rb.keys()].filter((q) => !ra.has(q));

const hit = (row) => Boolean(row.expect) && row.rank && row.rank <= K;
const refused = (row) => row.sufficient === false;

// 2×2 表（只统计有 expect 的正样本）
let both = 0, win = 0, lose = 0, neither = 0;
const flips = [];
for (const q of common) {
  const x = ra.get(q), y = rb.get(q);
  if (!x.expect) continue;
  const hx = hit(x), hy = hit(y);
  if (hx && hy) both++;
  else if (!hx && hy) { win++; flips.push({ q, kind: x.kind, expect: x.expect, before: x.rank, after: y.rank, dir: '↑' }); }
  else if (hx && !hy) { lose++; flips.push({ q, kind: x.kind, expect: x.expect, before: x.rank, after: y.rank, dir: '↓' }); }
  else neither++;
}

// McNemar 精确检验（双侧二项）
function mcnemar(b, c) {
  const n = b + c;
  if (!n) return { p: 1, note: '无翻转' };
  const k = Math.min(b, c);
  let tail = 0;
  for (let i = 0; i <= k; i++) tail += comb(n, i);
  const p = Math.min(1, 2 * (tail / Math.pow(2, n)));
  return { n, p: +p.toFixed(4) };
}
function comb(n, k) { let r = 1; for (let i = 1; i <= k; i++) r = (r * (n - k + i)) / i; return r; }

const posA = A.rows.filter((r) => r.expect).length;
const posB = B.rows.filter((r) => r.expect).length;
const rate = (rows) => (rows.filter((r) => r.expect && r.rank && r.rank <= K).length / Math.max(1, rows.filter((r) => r.expect).length));

const m = mcnemar(win, lose);
const verdict = m.n === 0 ? '样本无可比变化'
  : m.p < 0.05 ? (win > lose ? '显著提升' : '显著退化')
  : '变化不显著（样本不足或波动在噪声内）';

const report = {
  基线: aPath, 新版: bPath, K,
  样本: { 基线: posA, 新版: posB, 共同: common.length, 仅基线: onlyA.length, 仅新版: onlyB.length },
  [`Recall@${K}`]: { 基线: +(rate(A.rows) * 100).toFixed(1), 新版: +(rate(B.rows) * 100).toFixed(1) },
  McNemar: { 提升: win, 退化: lose, 都命中: both, 都未命中: neither, ...m, 结论: verdict },
  翻转明细: flips.sort((x, y) => (x.dir === y.dir ? 0 : x.dir === '↓' ? -1 : 1)).slice(0, 40),
  新增样本未跑: onlyB.length,
};

console.log(JSON.stringify(report, null, 2));

if (opt.out) { fs.writeFileSync(opt.out, JSON.stringify(report, null, 2) + '\n', 'utf8'); console.log(`\n已写入 ${opt.out}`); }
