// 把旧式五段证据块迁移成紧凑列表格式（一条素材一行）
// 用法: node migrate-evidence.mjs <corpusDir> [--dry-run]
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';

const run = promisify(execFile);
const HERE = path.dirname(fileURLToPath(import.meta.url));
const CTL = path.join(HERE, 'jwiki.mjs');
const [, , dir, ...rest] = process.argv;
if (!dir) { console.error('用法: node migrate-evidence.mjs <corpusDir> [--dry-run]'); process.exit(2); }
const DRY = rest.includes('--dry-run');

function walk(d, out = []) {
  if (!fs.existsSync(d)) return out;
  for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    const p = path.join(d, e.name);
    if (e.isDirectory()) walk(p, out); else if (e.name.endsWith('.md')) out.push(p);
  }
  return out;
}

const pages = walk(path.join(dir, 'wiki'));
let total = 0; const failed = [];
for (const f of pages) {
  const text = fs.readFileSync(f, 'utf8');
  const ids = [...text.matchAll(/^### 证据补充 · ([A-Z]\d{3})$/gm)].map((m) => m[1]);
  if (!ids.length) continue;
  const pageName = path.basename(f, '.md');
  console.log(`${pageName}: ${ids.length} 条待迁移`);
  total += ids.length;
  if (DRY) continue;
  for (const id of ids) {
    try {
      await run(process.execPath, [CTL, 'apply', dir, id, '--to', pageName], { maxBuffer: 8 * 1024 * 1024 });
    } catch (e) {
      failed.push(`${id}→${pageName}: ${String((e.stdout || '') + (e.stderr || '')).trim().split('\n')[0]}`);
    }
  }
}
console.log(`\n共 ${total} 条${DRY ? '（dry-run）' : '已迁移'}${failed.length ? `；失败 ${failed.length}` : ''}`);
for (const x of failed) console.log('  ' + x);
