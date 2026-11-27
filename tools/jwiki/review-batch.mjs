// 按簇落位：把 pending 的 review 素材按"目标页"成组处理，落到该页的暂存页（type: record, draft）。
// 目的：把"一条条审核"变成"一簇一个动作"，素材不再悬空；主页面不被撑爆。
// 用法: node review-batch.mjs <corpus> [--dry-run] [--accept] [--min 3] [--limit 500]
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CTL = path.join(HERE, 'jwiki.mjs');
const [, , dir, ...rest] = process.argv;
if (!dir) { console.error('用法: node review-batch.mjs <corpus> [--dry-run] [--accept] [--min 3]'); process.exit(2); }
const opt = {};
for (let i = 0; i < rest.length; i++) if (rest[i].startsWith('--')) opt[rest[i].slice(2)] = rest[i + 1] && !rest[i + 1].startsWith('--') ? rest[++i] : true;

const DRY = Boolean(opt['dry-run']) || !opt.accept;
const MIN = Number(opt.min || 3);
const LIMIT = Number(opt.limit || 500);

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
const queue = JSON.parse(fs.readFileSync(queuePath, 'utf8'));
const pending = (queue.items || []).filter((it) => it.status === 'pending');

// 分组：优先用 match.page，其次用 target 字段，最后归到"未定向"
const groups = new Map();
for (const it of pending) {
  const key = it.target || it.match?.page || '(未定向)';
  if (!groups.has(key)) groups.set(key, []);
  groups.get(key).push(it);
}

const rows = [...groups.entries()]
  .map(([page, items]) => ({
    目标页: page,
    条数: items.length,
    平均M: +(items.reduce((s, x) => s + (x.match?.score || 0), 0) / items.length).toFixed(3),
    平均Δ: +(items.reduce((s, x) => s + (x.delta?.score || 0), 0) / items.length).toFixed(3),
    建议: items.length >= MIN ? '落暂存页' : '先留队（样本太小）',
    样例: items.slice(0, 3).map((x) => x.id),
  }))
  .sort((a, b) => b.条数 - a.条数);

if (DRY) {
  console.log(JSON.stringify({
    待审总数: pending.length, 分组数: groups.size,
    分组: rows,
    提示: '（dry-run）加 --accept 才会执行"落暂存页"',
  }, null, 2));
  process.exit(0);
}

const done = [];
for (const [page, items] of groups) {
  if (items.length < MIN) continue;
  if (page === '(未定向)') continue;      // 没有目标的不能乱放
  const target = page;
  const stage = /·待整合素材$/.test(target) ? target : `${target}·待整合素材`;
  const files = walk(path.join(dir, 'wiki'));
  const targetFile = files.find((f) => path.basename(f, '.md') === target);
  if (!targetFile) continue;
  const stageFile = path.join(path.dirname(targetFile), `${stage}.md`);
  if (!fs.existsSync(stageFile)) {
    const fm = ['---', `title: ${stage}`, 'type: record', 'status: draft', 'topics: []', 'keywords: []',
      'aliases: []', 'sources: []', `parent: ${target}`, `updated: ${new Date().toISOString().slice(0, 10)}`, '---'].join('\n');
    fs.writeFileSync(stageFile, `${fm}\n\n# ${stage}\n\n> 这是 [[${target}]] 的**证据暂存页**：待整合素材先落这里，不丢、也不撑爆主页面。\n> 整理方式：把下面条目改写进主页面正文并挂到对应句子，再从这里删除、同步 \`sources\`。\n\n## 待整合清单\n\n`, 'utf8');
  }
  let ok = 0;
  for (const it of items.slice(0, LIMIT)) {
    try {
      run(['apply', dir, it.id, '--to', stage]);
      it.status = 'staged'; it.stagedAt = new Date().toISOString(); it.stagedIn = stage;
      ok++;
    } catch { it.blockedBy = 'stage-failed'; }
  }
  done.push({ 目标页: target, 暂存页: stage, 落位条数: ok });
}

queue.updatedAt = new Date().toISOString();
fs.writeFileSync(queuePath, JSON.stringify(queue, null, 2) + '\n', 'utf8');
fs.appendFileSync(path.join(dir, 'log.md'), `\n## ${new Date().toISOString().slice(0, 10)} · 按簇落位\n\n` +
  done.map((x) => `- ${x.目标页} → ${x.暂存页}（${x.落位条数} 条）`).join('\n') + '\n', 'utf8');
console.log(JSON.stringify({ 已落位: done, 剩余待审: (queue.items || []).filter((i) => i.status === 'pending').length }, null, 2));
