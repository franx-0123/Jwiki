// 一致性检验：同一批问题跑多次，看结果稳不稳。
// 用法: node consistency.mjs <运行1.jsonl> <运行2.jsonl> [运行3.jsonl ...]
// 比较三项：sufficient 是否一致、引用 id 集合是否一致、答案文本是否完全一致。
import fs from 'node:fs';

const argv = process.argv.slice(2);
const opt = {};
const files = [];
for (let i = 0; i < argv.length; i++) {
  if (argv[i] === '--out') { opt.out = argv[++i]; continue; }
  if (argv[i].startsWith('--')) { opt[argv[i].slice(2)] = true; continue; }
  files.push(argv[i]);
}
if (files.length < 2) { console.error('至少给两份运行结果'); process.exit(2); }

const runs = files.map((f) => {
  const rows = fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  return new Map(rows.map((r) => [r.q, r]));
});
const qs = [...runs[0].keys()].filter((q) => runs.every((m) => m.has(q)));

let sameSuff = 0, sameIds = 0, sameText = 0, sameCount = 0;
const diffs = [];
for (const q of qs) {
  const list = runs.map((m) => m.get(q));
  sameCount++;
  const suff = new Set(list.map((r) => r.sufficient));
  const ids = new Set(list.map((r) => (r.refs || []).map((x) => x.id).sort().join('|')));
  const texts = new Set(list.map((r) => (r.answer || '').replace(/\s+/g, '')));
  if (suff.size === 1) sameSuff++;
  if (ids.size === 1) sameIds++;
  if (texts.size === 1) sameText++;
  else if (diffs.length < 10) {
    diffs.push({
      q,
      引用差异: [...ids].map((x) => x || '（无）'),
      答案长度: list.map((r) => (r.answer || '').length),
    });
  }
}
const pct = (a, b) => ((b ? (a / b) * 100 : 100).toFixed(1) + '%');
const report = {
  运行次数: runs.length,
  可比样本: sameCount,
  判定一致率: pct(sameSuff, sameCount),
  引用集合一致率: pct(sameIds, sameCount),
  答案完全一致率: pct(sameText, sameCount),
  差异样例: diffs,
};
console.log(JSON.stringify(report, null, 2));
if (opt.out) { fs.writeFileSync(opt.out, JSON.stringify(report, null, 2) + '\n', 'utf8'); console.log('已写入 ' + opt.out); }
