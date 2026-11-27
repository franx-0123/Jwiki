// 受限素材索引：把 privacy ≠ public 的素材列成一张"可见但不进答"的索引页。
// 只列 id / 标题 / 域 / 隐私等级，不含原文——原文仍在 raw/ 里。
// 用法: node privacy-index.mjs <corpus> [--write]
import fs from 'node:fs';
import path from 'node:path';

const [, , dir, ...rest] = process.argv;
if (!dir) { console.error('用法: node privacy-index.mjs <corpus> [--write]'); process.exit(2); }
const WRITE = rest.includes('--write');

const manifestPath = path.join(dir, 'manifest.json');
const items = JSON.parse(fs.readFileSync(manifestPath, 'utf8')).items || [];
const restricted = items.filter((i) => i.privacy && i.privacy !== 'public');

const byPrivacy = restricted.reduce((m, i) => ((m[i.privacy] = (m[i.privacy] || 0) + 1), m), {});
const rows = restricted.map((i) => ({
  id: i.q, title: (i.title || '').replace(/\|/g, '｜'), domain: (i.topics || []).join('/'), privacy: i.privacy,
}));

const body = [
  '# 受限素材索引',
  '',
  '> 本页只列**索引**，不含原文。这些素材因隐私分级（`personal` / `third-party`）**不进入任何页面正文、不参与检索、不出现在对外回答中**。',
  '> 需要查看原文时，直接打开 `raw/` 下对应 id 的文件；需要引用时，必须先取得权利人同意并调整 `privacy` 分级。',
  '',
  `共 ${restricted.length} 条：` + Object.entries(byPrivacy).map(([k, v]) => `${k} ${v}`).join('、'),
  '',
  '| id | 标题 | 域 | 隐私 |',
  '| --- | --- | --- | --- |',
  ...rows.map((r) => `| ${r.id} | ${r.title} | ${r.domain || '—'} | ${r.privacy} |`),
  '',
].join('\n');

const outPath = path.join(dir, 'wiki', '_受限素材索引.md');
const fm = ['---', 'title: 受限素材索引', 'type: index', 'status: private', 'topics: []', 'keywords: []',
  'aliases: []', 'sources: []', 'restricted: true', `updated: ${new Date().toISOString().slice(0, 10)}`, '---'].join('\n');

if (!WRITE) {
  console.log(JSON.stringify({ 受限素材: restricted.length, 分布: byPrivacy, 预览: rows.slice(0, 5), 路径: outPath, 提示: '（dry-run）加 --write 写入' }, null, 2));
  process.exit(0);
}
fs.writeFileSync(outPath, `${fm}\n\n${body}`, 'utf8');
console.log(JSON.stringify({ 已写入: outPath, 条数: restricted.length, 分布: byPrivacy }, null, 2));
