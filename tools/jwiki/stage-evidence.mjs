// 证据暂存页：把"目标页已满、无法并入"的素材落到 <父页>·待整合素材（type: record, status: draft）。
// 作用：页面只承载论述，未被整合的证据单独成页，容量与素材量解耦。
// 用法: node stage-evidence.mjs <corpus> [--min 1] [--dry-run] [--limit 200]
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CTL = path.join(HERE, 'jwiki.mjs');
const [, , dir, ...rest] = process.argv;
if (!dir) { console.error('用法: node stage-evidence.mjs <corpus> [--min 1] [--dry-run]'); process.exit(2); }
const opt = {};
for (let i = 0; i < rest.length; i++) if (rest[i].startsWith('--')) opt[rest[i].slice(2)] = rest[i + 1] && !rest[i + 1].startsWith('--') ? rest[++i] : true;
const DRY = Boolean(opt['dry-run']);
const LIMIT = Number(opt.limit || 300);

function walk(d, out = []) {
  if (!fs.existsSync(d)) return out;
  for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    const p = path.join(d, e.name);
    if (e.isDirectory()) walk(p, out); else if (e.name.endsWith('.md')) out.push(p);
  }
  return out;
}
const run = (args) => execFileSync(process.execPath, [CTL, ...args], { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });

const queuePath = path.join(dir, 'review', 'queue.json');
if (!fs.existsSync(queuePath)) { console.error('没有队列：先跑 jwiki.mjs plan --write-queue'); process.exit(2); }
const queue = JSON.parse(fs.readFileSync(queuePath, 'utf8'));

const byTarget = new Map();
for (const it of queue.items || []) {
  if (it.status !== 'pending') continue;
  if (it.action !== 'auto-merge') continue;
  if (!it.target) continue;
  if (!byTarget.has(it.target)) byTarget.set(it.target, []);
  byTarget.get(it.target).push(it);
}

const pageDir = new Map();   // 页名 → 目录
for (const f of walk(path.join(dir, 'wiki'))) pageDir.set(path.basename(f, '.md'), path.dirname(f));
const pageLines = (name) => {
  const f = walk(path.join(dir, 'wiki')).find((p) => path.basename(p, '.md') === name);
  return f ? fs.readFileSync(f, 'utf8').split('\n').length : null;
};

const plan = [];
for (const [target, items] of byTarget) {
  const lines = pageLines(target);
  const staged = /·待整合素材$/.test(target) ? target : `${target}·待整合素材`;
  if (lines !== null && lines < 240) continue;           // 主页面还有空间：交给 apply-queue
  if (pageDir.has(staged)) {                            // 暂存页已存在：直接往里放
    plan.push({ target, stage: staged, items: items.slice(0, LIMIT), mode: 'append', lines });
  } else {
    plan.push({ target, stage: staged, items: items.slice(0, LIMIT), mode: 'create', lines });
  }
}

if (!plan.length) { console.log(JSON.stringify({ 说明: '没有被行数上限挡住的素材', 分组: byTarget.size }, null, 2)); process.exit(0); }

if (DRY) {
  console.log(JSON.stringify({
    将创建或追加的暂存页: plan.map((p) => ({ 主页面: p.target, 主页面行数: p.lines, 暂存页: p.stage, 动作: p.mode, 条数: p.items.length })),
    提示: '（dry-run，未执行）',
  }, null, 2));
  process.exit(0);
}

const done = [];
for (const p of plan) {
  const d = pageDir.get(p.target) || path.join(dir, 'wiki');
  const file = path.join(d, `${p.stage}.md`);
  if (p.mode === 'create') {
    const fm = [
      '---',
      `title: ${p.stage}`,
      'type: record',
      'status: draft',
      'topics: []',
      'keywords: []',
      `aliases: []`,
      'sources: []',
      `parent: ${p.target}`,
      `updated: ${new Date().toISOString().slice(0, 10)}`,
      '---',
    ].join('\n');
    const header = `${fm}\n\n# ${p.stage}\n\n> 这是 [[${p.target}]] 的**证据暂存页**：主页面已达行数上限，未整合的素材先落在这里，避免被丢弃。\n> 整理方式：把下面「证据补充」里的条目改写进主页面正文（挂到对应句子），然后从本页删除并同步 \`sources\`。\n\n## 待整合清单\n\n`;
    fs.writeFileSync(file, header, 'utf8');
  }
  for (const it of p.items) {
    try {
      run(['apply', dir, it.id, '--to', p.stage]);
      it.status = 'merged';
      it.mergedAt = new Date().toISOString();
      it.stagedIn = p.stage;
    } catch (e) {
      it.blockedBy = 'stage-failed';
    }
  }
  done.push({ 主页面: p.target, 暂存页: p.stage, 已移入: p.items.filter((x) => x.status === 'merged').length });
}

queue.updatedAt = new Date().toISOString();
fs.writeFileSync(queuePath, JSON.stringify(queue, null, 2) + '\n', 'utf8');
fs.appendFileSync(path.join(dir, 'log.md'), `\n## ${new Date().toISOString().slice(0, 10)} · 证据暂存\n\n` +
  done.map((x) => `- ${x.主页面} → ${x.暂存页}（${x.已移入} 条）`).join('\n') + '\n', 'utf8');
console.log(JSON.stringify({ 暂存页: done, 提示: '下一步：node jwiki.mjs verify <库>' }, null, 2));
