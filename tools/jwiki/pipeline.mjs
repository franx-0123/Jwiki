// 一键入库：碎片目录 → 采集 → 定去向 → 自动并入 → 校验
// 用法: node pipeline.mjs <corpus> <folder> [--limit N] [--dry] [--no-apply]
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CTL = path.join(HERE, 'jwiki.mjs');

const [, , dir, folder, ...rest] = process.argv;
if (!dir || !folder) { console.error('用法: node pipeline.mjs <corpus> <folder> [--limit N] [--dry] [--no-apply]'); process.exit(2); }
const opt = {};
for (let i = 0; i < rest.length; i++) if (rest[i].startsWith('--')) opt[rest[i].slice(2)] = rest[i + 1] && !rest[i + 1].startsWith('--') ? rest[++i] : true;

const run = (args, json = false) => {
  const out = execFileSync(process.execPath, [CTL, ...args], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  return json ? JSON.parse(out) : out;
};

const files = fs.existsSync(folder)
  ? fs.readdirSync(folder).filter((f) => /\.(txt|md|markdown)$/i.test(f)).map((f) => path.join(folder, f))
  : [];
if (!files.length) { console.error('目录里没有 .txt/.md 文件：' + folder); process.exit(2); }
const picked = opt.limit ? files.slice(0, Number(opt.limit)) : files;

const stat = { 处理: 0, 新增: 0, 重复: 0, 已并入: 0, 待建页: 0, 待审: 0, 归档: 0, 失败: 0 };
const detail = [];

for (const f of picked) {
  stat.处理++;
  try {
    const addOut = run(['add', dir, f, '--title', path.basename(f).replace(/\.[^.]+$/, '')]);
    const isDup = /跳过（重复素材）/.test(addOut);
    const id = (addOut.match(/([A-Z]\d{3})/) || [])[1];
    if (!id) { stat.失败++; detail.push({ file: path.basename(f), 原因: '未解析到 id' }); continue; }
    if (isDup) { stat.重复++; detail.push({ file: path.basename(f), id, 去向: '重复跳过' }); continue; }
    stat.新增++;

    const c = run(['classify', dir, id, ...(opt.page ? ['--page', opt.page] : [])], true);
    const action = c.action;
    if (action === 'auto-merge' && !opt['no-apply'] && !opt.dry) {
      const page = c.match?.page;
      if (page) {
        run(['apply', dir, id, '--to', page]);
        stat.已并入++;
        detail.push({ file: path.basename(f), id, 去向: 'auto-merge', 页面: page, M: c.match?.score, Δ: c.delta?.score });
        continue;
      }
    }
    if (action === 'auto-merge') { stat.已并入++; detail.push({ file: path.basename(f), id, 去向: 'auto-merge（dry，未执行）', 页面: c.match?.page }); }
    else if (action === 'auto-new') { stat.待建页++; detail.push({ file: path.basename(f), id, 去向: 'auto-new' }); }
    else if (action === 'review') { stat.待审++; detail.push({ file: path.basename(f), id, 去向: 'review', 理由: c.why }); }
    else { stat.归档++; detail.push({ file: path.basename(f), id, 去向: action }); }
  } catch (e) {
    stat.失败++;
    detail.push({ file: path.basename(f), 原因: String(e.message || e).split('\n')[0] });
  }
}

let verify = null;
try { verify = run(['verify', dir], true); } catch (e) {
  verify = { errors: ['verify 执行失败：' + String(e.message || e).split('\n')[0]], warnings: [] };
}

console.log(JSON.stringify({ 目录: folder, 统计: stat, 校验: { errors: verify.errors?.length || 0, warnings: verify.warnings?.length || 0, 明细: verify.errors?.slice(0, 5) }, 明细: detail }, null, 2));
if (opt.out) fs.writeFileSync(path.resolve(opt.out), JSON.stringify({ 统计: stat, 校验: verify, 明细: detail }, null, 2) + '\n', 'utf8');
