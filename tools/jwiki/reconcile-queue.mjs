// 队列对账：把"标了 merged/staged 但实际没进任何页面"的素材打回 pending。
// 用法: node reconcile-queue.mjs <corpus> [--fix]
import fs from 'node:fs';
import path from 'node:path';

const [, , dir, ...rest] = process.argv;
if (!dir) { console.error('用法: node reconcile-queue.mjs <corpus> [--fix]'); process.exit(2); }
const FIX = rest.includes('--fix');

function walk(d, out = []) {
  if (!fs.existsSync(d)) return out;
  for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    const p = path.join(d, e.name);
    if (e.isDirectory()) walk(p, out); else if (e.name.endsWith('.md')) out.push(p);
  }
  return out;
}

const cited = new Set();
for (const f of walk(path.join(dir, 'wiki'))) {
  const t = fs.readFileSync(f, 'utf8');
  for (const m of t.match(/[A-Z]\d{3}/g) || []) cited.add(m);
}

const queuePath = path.join(dir, 'review', 'queue.json');
const queue = JSON.parse(fs.readFileSync(queuePath, 'utf8'));
const lost = [];
const badTarget = [];
for (const it of queue.items || []) {
  if (!['merged', 'staged'].includes(it.status)) continue;
  if (cited.has(it.id)) continue;
  lost.push(it.id);
  if (it.target && /待整合素材·待整合素材/.test(it.target)) badTarget.push(it.id);
  it.status = 'pending';
  delete it.mergedAt; delete it.stagedAt; delete it.stagedIn;
  it.reconciledAt = new Date().toISOString();
  it.reconcileWhy = '标记已处理但页面中不存在该 id';
}

// 顺带修掉"双重暂存后缀"的目标名
let fixedTarget = 0;
for (const it of queue.items || []) {
  if (it.target && /(·待整合素材)+$/.test(it.target) && (it.target.match(/·待整合素材/g) || []).length > 1) {
    it.target = it.target.replace(/(·待整合素材)+$/, '·待整合素材');
    fixedTarget++;
  }
}

if (FIX) {
  queue.updatedAt = new Date().toISOString();
  fs.writeFileSync(queuePath, JSON.stringify(queue, null, 2) + '\n', 'utf8');
}
console.log(JSON.stringify({
  已处理但页面缺失: lost.length,
  其中目标名重复后缀: badTarget.length,
  修正目标名: fixedTarget,
  是否写回: FIX,
  样例: lost.slice(0, 8),
}, null, 2));
