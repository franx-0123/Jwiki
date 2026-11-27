// 检索诊断：把一次查询的处理漏斗打印成人能读的形式。
// 用法: node diag.mjs <corpusDir> "查询内容" [--k 5]
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CTL = path.join(HERE, 'jwiki.mjs');
const [, , dir, ...rest] = process.argv;
if (!dir || !rest.length) { console.error('用法: node diag.mjs <corpusDir> "查询内容"'); process.exit(2); }
const q = rest.filter((x) => !x.startsWith('--')).join(' ');

const out = execFileSync(process.execPath, [CTL, 'query', dir, q, '--k', '5', '--debug'], { encoding: 'utf8' });
const r = JSON.parse(out);
const d = r.debug;

const line = (s = '') => console.log(s);
line('查询：' + r.query);
if (r.normalized !== r.query) line('归一：' + r.normalized + '    （疑问词/代词已剥离）');
line('分词：' + r.queryTokens.join(' / '));
line('');
line('① 候选池');
line(`   文档 ${d.语料文档数} 条（隐私过滤掉 ${r.filteredByPrivacy} 条），平均长度 ${d.平均文档长度} 字`);
line(`   命中任一词的候选 ${d.候选数} 条，重排窗口 Top-${d.候选召回TopN}`);
line('');
line('② 词频与 IDF');
for (const [tk, v] of Object.entries(d.词频表)) {
  line(`   ${tk.padEnd(8)} df=${String(v.df).padStart(4)}  idf=${v.idf}`);
}
if (Object.values(d.词频表).every((v) => v.df === 0)) line('   ⚠ 所有查询词在库中都不存在 → 必然拒答');
line('');
line('③ 重排后候选（前 10）');
line('   id'.padEnd(22) + 'kind'.padEnd(7) + 'raw'.padStart(7) + 'score'.padStart(8) + 'hk'.padStart(4) + 'strong'.padStart(7) + 'cov'.padStart(6) + '  命中主题词');
for (const c of d.候选前10) {
  line(
    '   ' + String(c.id).slice(0, 20).padEnd(20) +
    String(c.kind).padEnd(7) +
    String(c.rawScore).padStart(7) +
    String(c.score).padStart(8) +
    String(c.hk).padStart(4) +
    String(c.strongHk).padStart(7) +
    String(c.coverage).padStart(6) +
    '  ' + (c.matchedKeywords || []).join('/')
  );
}
line('');
line('④ 拒答判定');
line(`   sufficient = ${r.sufficient}   （${r.sufficientWhy}）`);
line(`   maxHk=${r.maxHk}  maxStrongHk=${r.maxStrongHk}  maxCoverage=${r.maxCoverage}`);
line('');
line('⑤ 输出');
line(`   页面通道 ${r.pages.length} 条：${r.pages.map((p) => p.id).join(', ') || '（空）'}`);
line(`   证据通道 ${r.evidence.length} 条：${r.evidence.map((p) => p.id).join(', ') || '（空）'}`);
if (!r.sufficient) line('   → 上层应回答"知识库没有可靠依据"，不得编造');
