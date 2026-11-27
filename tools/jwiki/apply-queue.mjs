// 按审核队列批量执行 auto-merge（带行数预算，避免页面超过 300 行）
// 用法: node apply-queue.mjs <corpusDir> [--limit 20] [--dry-run] [--max-lines 270] [--only id1,id2]
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';

const run = promisify(execFile);
const HERE = path.dirname(fileURLToPath(import.meta.url));
const CTL = path.join(HERE, 'jwiki.mjs');

const [, , dir, ...rest] = process.argv;
if (!dir) { console.error('用法: node apply-queue.mjs <corpusDir> [--limit 20] [--dry-run] [--max-lines 270] [--only ids]'); process.exit(2); }
const opt = {};
for (let i = 0; i < rest.length; i++) if (rest[i].startsWith('--')) opt[rest[i].slice(2)] = rest[i + 1] && !rest[i + 1].startsWith('--') ? rest[++i] : true;
const LIMIT = Number(opt.limit || 20);
const MAX_LINES = Number(opt['max-lines'] || 270);
const DRY = Boolean(opt['dry-run']);
const ONLY = opt.only ? String(opt.only).split(',').map((s) => s.trim()) : null;

const queuePath = path.join(dir, 'review', 'queue.json');
if (!fs.existsSync(queuePath)) { console.error('没有 review/queue.json，先跑 plan --write-queue'); process.exit(2); }
const queue = JSON.parse(fs.readFileSync(queuePath, 'utf8'));

const candidates = (queue.items || []).filter((i) => i.action === 'auto-merge' && i.status === 'pending' && i.target)
  .filter((i) => !ONLY || ONLY.includes(i.id));

function pageLines(pageName) {
  const base = path.join(dir, 'wiki');
  const stack = [base];
  while (stack.length) {
    const cur = stack.pop();
    if (!fs.existsSync(cur)) continue;
    for (const e of fs.readdirSync(cur, { withFileTypes: true })) {
      const p = path.join(cur, e.name);
      if (e.isDirectory()) { stack.push(p); continue; }
      if (e.name === `${pageName}.md`) return { file: p, lines: fs.readFileSync(p, 'utf8').split('\n').length };
    }
  }
  return null;
}

const plan = [];
const skipped = { noPage: [], overBudget: [], conflict: [] };
for (const c of candidates) {
  if (plan.length >= LIMIT) break;
  const pg = pageLines(c.target);
  if (!pg) { skipped.noPage.push(`${c.id}→${c.target}`); continue; }
  if (pg.lines > MAX_LINES) { skipped.overBudget.push(`${c.id}→${c.target}(${pg.lines}行)`); continue; }
  plan.push({ ...c, pageLines: pg.lines });
}

for (const p of plan) console.log(`  ${p.id}  M=${p.match.score}  Δ=${p.delta.score}  → ${p.target}（当前 ${p.pageLines} 行）`);
console.log(`\n将并入 ${plan.length} 条；跳过：目标页超预算 ${skipped.overBudget.length}、找不到页 ${skipped.noPage.length}`);
if (DRY) process.exit(0);

let ok = 0; const failed = []; let overBudget = 0;
const appliedIds = new Set();      // 只有真正并入成功的才标记 merged
const blockedIds = new Set();      // 被行数预算挡下的：保持 pending，下次还能再来
for (const p of plan) {
  // 每条并入前重新检查页面行数（同一页可能连续接收多条）
  const pg = pageLines(p.target);
  if (!pg) { failed.push(`${p.id}: 目标页消失 ${p.target}`); continue; }
  if (pg.lines > MAX_LINES) { overBudget++; blockedIds.add(p.id); continue; }
  try {
    const { stdout } = await run(process.execPath, [CTL, 'apply', dir, p.id, '--to', p.target], { maxBuffer: 8 * 1024 * 1024 });
    if (/已并入/.test(stdout)) { ok++; appliedIds.add(p.id); } else failed.push(`${p.id}: ${stdout.trim()}`);
  } catch (e) {
    const msg = (e.stdout || '') + (e.stderr || '');
    if (/损坏|privacy|找不到页面/.test(msg)) failed.push(`${p.id}: ${msg.trim().split('\n')[0]}`);
    else failed.push(`${p.id}: ${String(e.message || e).slice(0, 120)}`);
  }
}
console.log(`\n已并入 ${ok} 条${overBudget ? `，因页面达行数上限跳过 ${overBudget} 条（保持 pending，等页面拆分/压缩后再来）` : ''}${failed.length ? `，失败 ${failed.length} 条：` : ''}`);
for (const f of failed) console.log(`  ${f}`);

// 更新队列状态：只把真正并入的标 merged；被预算挡下的打上标记但仍保留 pending
if (ok > 0 || blockedIds.size > 0) {
  for (const it of queue.items || []) {
    if (appliedIds.has(it.id) && it.status === 'pending') {
      it.status = 'merged'; it.mergedAt = new Date().toISOString();
    } else if (blockedIds.has(it.id) && it.status === 'pending') {
      it.blockedBy = 'line-budget';
      it.blockedAt = new Date().toISOString();
    }
  }
  queue.updatedAt = new Date().toISOString();
  fs.writeFileSync(queuePath, JSON.stringify(queue, null, 2) + '\n', 'utf8');
  console.log(`队列已更新：${ok} 条标记为 merged`);
}
console.log(`\n下一步：node jwiki.mjs verify "${dir}"`);
