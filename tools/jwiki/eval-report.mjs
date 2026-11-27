// 评测报告：把 eval-retrieval 的 JSON 变成可看的 HTML（分桶、拒答、未命中、可选对比）。
// 用法: node eval-report.mjs <运行.json> [对比.json] [--out 报告.html]
import fs from 'node:fs';
import path from 'node:path';

const [, , runPath, maybeDiff, ...rest] = process.argv;
if (!runPath) { console.error('用法: node eval-report.mjs <运行.json> [对比.json] [--out x.html]'); process.exit(2); }
const opt = {};
const argv = [maybeDiff, ...rest].filter(Boolean);
for (let i = 0; i < argv.length; i++) if (argv[i].startsWith('--')) opt[argv[i].slice(2)] = argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[++i] : true;
const diffPath = argv.find((x) => !x.startsWith('--') && x.endsWith('.json'));

// 可选：--corpus <库> 时自动生成本次评测的体量画像（素材字数/页面复杂度/密度）
let profile = null;
if (opt.corpus) {
  try {
    const { execFileSync } = await import('node:child_process');
    const out = execFileSync(process.execPath, [path.join(path.dirname(new URL(import.meta.url).pathname.slice(1)), 'profile.mjs'), opt.corpus, '--eval', runPath], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
    profile = JSON.parse(out).画像;
  } catch (e) { console.error('体量画像生成失败：' + String(e.message || e).slice(0, 80)); }
}
const run = JSON.parse(fs.readFileSync(runPath, 'utf8'));
const rep = run.report;
const diff = diffPath && fs.existsSync(diffPath) ? JSON.parse(fs.readFileSync(diffPath, 'utf8')) : null;

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;');
const card = (label, value, hint = '') => `<div class="card"><div class="k">${esc(label)}</div><div class="v">${esc(value)}</div>${hint ? `<div class="h">${esc(hint)}</div>` : ''}</div>`;
const table = (head, rows) => `<table><thead><tr>${head.map((h) => `<th>${esc(h)}</th>`).join('')}</tr></thead><tbody>${rows.map((r) => `<tr>${r.map((c) => `<td>${esc(c)}</td>`).join('')}</tr>`).join('')}</tbody></table>`;

const kinds = Object.entries(rep.分层);
const kindRows = kinds.map(([k, v]) => v['拒答率']
  ? [k, v.样本, '—', '—', '—', `拒答率 ${v['拒答率']}`]
  : [k, v.样本, v['Recall@1'], v['Recall@5'], String(v.MRR), '—']);
const domainRows = Object.entries(rep.分域).map(([d, v]) => [d, v.样本, v['Recall@1'], v['Recall@5'], String(v.MRR)]);
const missRows = (rep.未命中 || []).map((m) => [m.kind, m.q, m.expect, m.top1 || '（空）']);

const diffHtml = diff ? `
<h2>与基线对比${diff.K ? `（Recall@${diff.K}）` : ''}</h2>
${table(['项', '值'], [
  ['基线', diff.基线],
  ['新版', diff.新版],
  [`Recall@${diff.K}`, `${diff[`Recall@${diff.K}`].基线}% → ${diff[`Recall@${diff.K}`].新版}%`],
  ['提升 / 退化', `${diff.McNemar.提升} / ${diff.McNemar.退化}`],
  ['McNemar p 值', String(diff.McNemar.p)],
  ['结论', diff.McNemar.结论],
])}
${diff.翻转明细?.length ? `<h3>翻转明细（前 20）</h3>${table(['方向', '类型', '问题', '期望', '改前名次', '改后名次'], diff.翻转明细.slice(0, 20).map((f) => [f.dir, f.kind, f.q, f.expect, f.before ?? '未命中', f.after ?? '未命中']))}` : ''}
` : '';

const html = `<!doctype html><meta charset="utf-8"><title>检索评测报告</title>
<style>
:root{--fg:#1d2129;--muted:#86909c;--line:#e5e6eb;--bg:#f7f8fa}
*{box-sizing:border-box}
body{margin:0;padding:28px;background:var(--bg);color:var(--fg);font:14px/1.7 -apple-system,"Microsoft YaHei",sans-serif}
h1{font-size:22px;margin:0 0 4px}h2{font-size:16px;margin:28px 0 10px}h3{font-size:14px;margin:18px 0 8px;color:var(--muted)}
.meta{color:var(--muted);font-size:13px;margin-bottom:20px}
.cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:12px;margin-bottom:8px}
.card{background:#fff;border:1px solid var(--line);border-radius:10px;padding:12px 14px}
.card .k{color:var(--muted);font-size:12px}.card .v{font-size:22px;font-weight:600}.card .h{color:var(--muted);font-size:12px}
table{width:100%;border-collapse:collapse;background:#fff;border:1px solid var(--line);border-radius:10px;overflow:hidden}
th,td{padding:8px 10px;border-bottom:1px solid var(--line);text-align:left;font-size:13px}
th{background:#fafbfc;color:#4e5969;font-weight:600}
tr:last-child td{border-bottom:none}
</style>
<h1>检索评测报告</h1>
<div class="meta">语料：${esc(rep.语料)}　快照：${esc(rep.快照.sha256)}（${rep.快照.pages} 页）　样本：${rep.样本.合计}（正 ${rep.样本.正样本} / 负 ${rep.样本.负样本}）　并行 ${rep.性能.并行度} 路 / ${rep.性能.耗时秒}s ／ ${rep.性能.均摊毫秒}ms 每条</div>
<div class="cards">
${card('总体 Recall@1', rep.总体['Recall@1'], rep.置信区间95 ? `95% CI ${rep.置信区间95['Recall@1'][0]}–${rep.置信区间95['Recall@1'][1]}%` : '')}
${card('总体 Recall@5', rep.总体['Recall@5'], rep.置信区间95 ? `95% CI ${rep.置信区间95['Recall@5'][0]}–${rep.置信区间95['Recall@5'][1]}%` : '')}
${card('总体 MRR', String(rep.总体.MRR))}
${card('负样本拒答', `${rep.拒答.已拒答}/${rep.拒答.负样本}`)}
${card('正样本误拒', rep.拒答.误拒率)}
</div>
${profile ? `<h2>测试环境（体量与复杂度）</h2>
${table(['维度', '数值'], [
  ['素材', `${profile.素材.条数} 条 / ${profile.素材.总字数.toLocaleString()} 字`],
  ['素材字数分布', `中位 ${profile.素材.字数分布.中位} 字（p25 ${profile.素材.字数分布.p25} / p75 ${profile.素材.字数分布.p75}）`],
  ['页面（内容页）', `${profile.页面.篇数} 篇 / ${profile.页面.总字数.toLocaleString()} 字`],
  ['页面（暂存页）', `${profile.页面.暂存页?.篇数 ?? 0} 篇 / ${(profile.页面.暂存页?.总字数 ?? 0).toLocaleString()} 字（不参与检索）`],
  ['wiki 合计', `${(profile.页面.wiki合计字数 ?? profile.页面.总字数).toLocaleString()} 字`],
  ['页面行数', `中位 ${profile.页面.行数分布.中位} 行（最长 ${profile.页面.行数分布.最大}）`],
  ['每页来源', `中位 ${profile.页面.每页来源数.中位} / 最多 ${profile.页面.每页来源数.最大}`],
  ['每页引文', `中位 ${profile.页面.每页引文数.中位}`],
  ['引文密度', `${profile.页面.每千字引文密度} 处/千字`],
  ['主题词表', `${profile.页面.主题词表规模} 个`],
  ['检索耗时', `${profile.检测环境.每条均摊毫秒} ms/条（并行摊薄）`],
  ['语料快照', profile.检测环境.快照.sha256],
])}
<p style="color:#86909c;font-size:12px">说明：指标必须与体量一起读——同一套参数在 800 条素材与 8000 条素材上的表现不可直接比较。</p>
` : ''}
<h2>分层结果</h2>
${table(['类型', '样本', 'Recall@1', 'Recall@5', 'MRR', '说明'], kindRows)}
<h2>分域结果</h2>
${table(['域', '样本', 'Recall@1', 'Recall@5', 'MRR'], domainRows)}
${diffHtml}
<h2>未命中清单</h2>
${missRows.length ? table(['类型', '问题', '期望页', '实际首位'], missRows) : '<p>无</p>'}
`;

const out = path.resolve(opt.out || '检索评测报告.html');
fs.writeFileSync(out, html, 'utf8');
console.log('已生成：' + out);
