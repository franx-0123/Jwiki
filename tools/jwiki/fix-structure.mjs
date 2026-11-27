// 补齐健康类页面缺失的「性质声明」，并修正明显标错的 type。
// 用法: node fix-structure.mjs <corpusDir> [--dry-run]
import fs from 'node:fs';
import path from 'node:path';

const [, , dir, ...rest] = process.argv;
if (!dir) { console.error('用法: node fix-structure.mjs <corpusDir> [--dry-run]'); process.exit(2); }
const DRY = rest.includes('--dry-run');

const cfg = JSON.parse(fs.readFileSync(path.join(dir, 'corpus.json'), 'utf8'));
const HEALTH_DOMAINS = new Set(['生理机制', '营养饮食', '中医干预', '皮肤头发', '备孕生殖', '运动减脂', '症状指标']);

// 已知标错的 type：页名 → 正确 type
const TYPE_FIX = {
  '尿酸与痛风': 'mechanism',        // 实际是机制骨架，不是症状页
  '中医基础理论原文': 'index',       // 实际是概念索引表，不是原文页
};

function walk(d, out = []) {
  if (!fs.existsSync(d)) return out;
  for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    const p = path.join(d, e.name);
    if (e.isDirectory()) walk(p, out); else if (e.name.endsWith('.md')) out.push(p);
  }
  return out;
}

const DISCLAIMER = [
  '> [!warning] 性质声明',
  '> 本页整理自对话与笔记，属科普整理，**不是诊疗建议**，原文未经第三方文献核实。涉及药物、剂量、化验目标值的表述一律按 `unverified` 处理，**以医生与现行指南为准**。',
];

let fixed = 0; const report = [];
for (const f of walk(path.join(dir, 'wiki'))) {
  const name = path.basename(f, '.md');
  const domain = path.basename(path.dirname(f));
  let raw = fs.readFileSync(f, 'utf8');
  const m = raw.match(/^---\n([\s\S]*?)\n---\n?/);
  if (!m) continue;
  let fm = m[1];
  let body = raw.slice(m[0].length);
  const changes = [];

  // 1) type 修正
  const wantType = TYPE_FIX[name];
  if (wantType) {
    const cur = (fm.match(/^type:\s*(.+)$/m) || [])[1];
    if (cur && cur.trim() !== wantType) {
      fm = fm.replace(/^type:\s*.+$/m, `type: ${wantType}`);
      changes.push(`type ${cur.trim()} → ${wantType}`);
    }
  }

  // 2) 健康类页面补性质声明（放在第一个 H1 之后）
  if (HEALTH_DOMAINS.has(domain)) {
    const head = body.slice(0, 900);
    const has = /性质声明|不构成|不是诊疗|科普整理|未经核实|不是医学建议/.test(head);
    if (!has) {
      const h1 = body.match(/^#\s+.+$/m);
      if (h1) {
        const idx = h1.index + h1[0].length;
        body = `${body.slice(0, idx)}\n\n${DISCLAIMER.join('\n')}\n${body.slice(idx)}`;
        changes.push('补性质声明');
      }
    }
  }

  if (changes.length) {
    report.push(`${name}: ${changes.join('；')}`);
    fixed++;
    if (!DRY) fs.writeFileSync(f, `---\n${fm}\n---\n${body}`, 'utf8');
  }
}
for (const r of report) console.log('  ' + r);
console.log(`\n${DRY ? '（dry-run）' : ''}已修改 ${fixed} 页`);
