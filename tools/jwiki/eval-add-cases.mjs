// 追加评测样本到评测集（幂等：按 q 去重）
import fs from 'node:fs';

const p = process.argv[2];
const add = JSON.parse(process.argv[3]);
const j = JSON.parse(fs.readFileSync(p, 'utf8'));
const seen = new Set(j.cases.map((c) => c.q));
let n = 0;
for (const c of add) {
  if (seen.has(c.q)) continue;
  j.cases.push(c); seen.add(c.q); n++;
}
j.version = (j.version || 1) + 1;
fs.writeFileSync(p, JSON.stringify(j, null, 2) + '\n', 'utf8');
console.log(`新增 ${n} 条，当前共 ${j.cases.length} 条`);
