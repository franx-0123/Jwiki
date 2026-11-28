// 执行灰区判定：读 灰区判定表.csv 的「判定」列，批量删除/迁移/保留。
// 用法: node apply-grayzone.mjs <corpus> [--dry-run]
// 判定取值：删 | 迁:目标页名 | 留 | 重试（留/重试不改动，只统计）
import fs from 'node:fs';
import path from 'node:path';

const [, , dir, ...rest] = process.argv;
if (!dir) { console.error('用法: node apply-grayzone.mjs <corpus> [--dry-run]'); process.exit(2); }
const DRY = rest.includes('--dry-run');
// 归一化：目标页名若是暂存页，剥回主页面，避免拼出套娃暂存页
const MAIN = (n) => String(n || '').replace(/(·待整合素材)+$/, '');

function walk(d, out = []) {
  if (!fs.existsSync(d)) return out;
  for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    const p = path.join(d, e.name);
    if (e.isDirectory()) walk(p, out); else if (e.name.endsWith('.md')) out.push(p);
  }
  return out;
}
// 简易 CSV 解析（支持引号包裹与转义）
function parseCsv(text) {
  const rows = []; let row = []; let cur = ''; let q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"' && text[i + 1] === '"') { cur += '"'; i++; }
      else if (c === '"') q = false;
      else cur += c;
    } else if (c === '"') q = true;
    else if (c === ',') { row.push(cur); cur = ''; }
    else if (c === '\n') { row.push(cur); rows.push(row); row = []; cur = ''; }
    else if (c !== '\r') cur += c;
  }
  if (cur || row.length) { row.push(cur); rows.push(row); }
  return rows;
}

const csvPath = path.join(dir, 'review', '灰区判定表.csv');
if (!fs.existsSync(csvPath)) { console.error('找不到 review/灰区判定表.csv'); process.exit(2); }
const rows = parseCsv(fs.readFileSync(csvPath, 'utf8'));
const head = rows[0];
const iParent = head.indexOf('父页');
const iItem = head.indexOf('素材');
const iDecide = head.findIndex((h) => h.includes('判定'));
if (iParent < 0 || iItem < 0 || iDecide < 0) { console.error('CSV 表头缺列：需要 父页/素材/判定'); process.exit(2); }

const FILE = walk(path.join(dir, 'wiki'));
const decisions = rows.slice(1).map((r) => ({
  父页: (r[iParent] || '').trim(),
  素材: (r[iItem] || '').trim(),
  判定: (r[iDecide] || '').trim(),
})).filter((d) => d.父页 && d.素材);

const stat = { 删: 0, 迁: 0, 留: 0, 重试: 0, 未填: 0, 失败: [] };

for (const d of decisions) {
  const stageFile = FILE.find((f) => path.basename(f, '.md') === `${d.父页}·待整合素材`);
  if (!d.判定) { stat.未填++; continue; }
  if (d.判定 === '留') { stat.留++; continue; }
  if (d.判定 === '重试') { stat.重试++; continue; }
  if (!stageFile) { stat.失败.push(`${d.素材}: 找不到 ${d.父页} 的暂存页`); continue; }

  if (d.判定 === '删') {
    if (!DRY) {
      const t = fs.readFileSync(stageFile, 'utf8');
      const kept = t.split('\n').filter((l) => !(new RegExp(`^-\\s+\\*\\*${d.素材}\\*\\*`).test(l)));
      const ids = [...new Set((kept.join('\n').match(/[A-Z]\d{3}/g) || []))];
      const fm = (kept.join('\n').match(/^---\n([\s\S]*?)\n---/) || [])[1] || '';
      const newFm = fm.replace(/^sources:.*$/m, `sources: [${ids.map((x) => `"${x}"`).join(', ')}]`);
      fs.writeFileSync(stageFile, kept.join('\n').replace(/^---\n[\s\S]*?\n---/, `---\n${newFm}\n---`) .replace(/\n+$/, '') + '\n', 'utf8');
    }
    stat.删++;
  } else if (d.判定.startsWith('迁')) {
    const target = d.判定.split(/[:：]/)[1]?.trim();
    if (!target) { stat.失败.push(`${d.素材}: 迁移目标为空`); continue; }
    if (!DRY) {
      const { execFileSync } = await import('node:child_process');
      try {
        execFileSync(process.execPath, [path.join(path.dirname(new URL(import.meta.url).pathname.slice(1)), 'jwiki.mjs'), 'apply', dir, d.素材, '--to', `${MAIN(target)}·待整合素材`], { encoding: 'utf8' });
        const t = fs.readFileSync(stageFile, 'utf8');
        const kept = t.split('\n').filter((l) => !(new RegExp(`^-\\s+\\*\\*${d.素材}\\*\\*`).test(l)));
        fs.writeFileSync(stageFile, kept.join('\n').replace(/\n+$/, '') + '\n', 'utf8');
      } catch (e) { stat.失败.push(`${d.素材}: 迁移失败 ${String(e.message || e).slice(0, 40)}`); continue; }
    }
    stat.迁++;
  }
}

console.log(JSON.stringify({ 模式: DRY ? 'dry-run' : '执行', 总行: decisions.length, ...stat, 失败样例: stat.失败.slice(0, 5) }, null, 2));
