// 语料画像：量、复杂度、以及"这个体量下检测指标如何分布"。
// 用法: node profile.mjs <corpus> [--eval review/检索-终版.json] [--out 画像.json]
import fs from 'node:fs';
import path from 'node:path';

const [, , dir, ...rest] = process.argv;
if (!dir) { console.error('用法: node profile.mjs <corpus> [--eval 结果.json] [--out 画像.json]'); process.exit(2); }
const opt = {};
for (let i = 0; i < rest.length; i++) if (rest[i].startsWith('--')) opt[rest[i].slice(2)] = rest[i + 1] && !rest[i + 1].startsWith('--') ? rest[++i] : true;

function walk(d, out = []) {
  if (!fs.existsSync(d)) return out;
  for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    const p = path.join(d, e.name);
    if (e.isDirectory()) walk(p, out); else if (e.name.endsWith('.md')) out.push(p);
  }
  return out;
}
const stat = (arr) => {
  if (!arr.length) return null;
  const s = [...arr].sort((a, b) => a - b);
  const q = (p) => s[Math.min(s.length - 1, Math.floor(s.length * p))];
  return { 最小: s[0], p25: q(0.25), 中位: q(0.5), p75: q(0.75), 最大: s[s.length - 1], 均值: Math.round(s.reduce((a, b) => a + b, 0) / s.length) };
};

// ── 素材
const raws = walk(path.join(dir, 'raw')).map((f) => {
  const t = fs.readFileSync(f, 'utf8');
  const fm = (t.match(/^---\n([\s\S]*?)\n---/) || [])[1] || '';
  const get = (k) => (fm.match(new RegExp(`^${k}:\\s*(.+)$`, 'm')) || [])[1] || '';
  const body = t.replace(/^---\n[\s\S]*?\n---\n?/, '');
  const topics = (get('topics').replace(/^\[|\]$/g, '').split(',')[0] || '').trim();
  return { id: get('q') || path.basename(f).match(/^[A-Z]\d{3}/)?.[0] || '', chars: body.length, domain: topics, privacy: get('privacy'), added: get('date') };
});
const chars = raws.map((r) => r.chars);
const totalChars = chars.reduce((a, b) => a + b, 0);

// ── 页面
const pages = walk(path.join(dir, 'wiki')).map((f) => {
  const t = fs.readFileSync(f, 'utf8');
  const fm = (t.match(/^---\n([\s\S]*?)\n---/) || [])[1] || '';
  const get = (k) => (fm.match(new RegExp(`^${k}:\\s*(.+)$`, 'm')) || [])[1] || '';
  const body = t.replace(/^---\n[\s\S]*?\n---\n?/, '');
  const list = (k) => get(k).replace(/^\[|\]$/g, '').split(',').map((s) => s.trim()).filter(Boolean);
  return {
    name: path.basename(f, '.md'), type: get('type'), domain: path.basename(path.dirname(f)),
    lines: body.split('\n').length, chars: body.length,
    sources: (get('sources').match(/[A-Z]\d{3}/g) || []).length,
    keywords: list('keywords').length, aliases: list('aliases').length,
    quotes: (body.match(/「[^」]+」/g) || []).length,
    sections: (body.match(/^##\s+/gm) || []).length,
    links: (body.match(/\[\[[^\]]+\]\]/g) || []).length,
    tables: (body.match(/^\|/gm) || []).length,
  };
});

const contentPages = pages.filter((p) => !/待整合素材$/.test(p.name) && !/^_/.test(p.name));
const stagingPages = pages.filter((p) => /待整合素材$/.test(p.name));
const stagingChars = stagingPages.reduce((s, p) => s + p.chars, 0);

const byDomain = {};
for (const p of pages) { (byDomain[p.domain] ||= []).push(p); }
const domainRows = Object.entries(byDomain).map(([d, list]) => ({
  域: d, 页面数: list.length,
  平均行数: Math.round(list.reduce((s, p) => s + p.lines, 0) / list.length),
  平均来源: +(list.reduce((s, p) => s + p.sources, 0) / list.length).toFixed(1),
  平均引文: +(list.reduce((s, p) => s + p.quotes, 0) / list.length).toFixed(1),
}));

// ── 关键词/别名词表规模
const uniqTerms = new Set();
for (const p of pages) {
  const t = fs.readFileSync(walk(path.join(dir, 'wiki')).find((f) => path.basename(f, '.md') === p.name), 'utf8');
  const fm = (t.match(/^---\n([\s\S]*?)\n---/) || [])[1] || '';
  for (const k of ['keywords', 'aliases']) {
    const v = (fm.match(new RegExp(`^${k}:\\s*(.+)$`, 'm')) || [])[1] || '';
    for (const x of v.replace(/^\[|\]$/g, '').split(',').map((s) => s.trim()).filter(Boolean)) uniqTerms.add(x);
  }
}

// ── 检索侧：候选规模与耗时（按评测结果推算）
let evalReport = null;
if (opt.eval) {
  const p = path.isAbsolute(opt.eval) ? opt.eval : path.join(dir, opt.eval);
  if (fs.existsSync(p)) evalReport = JSON.parse(fs.readFileSync(p, 'utf8'));
}

const profile = {
  语料: path.basename(dir),
  素材: {
    条数: raws.length,
    总字数: totalChars,
    字数分布: stat(chars),
    日期跨度: raws.map((r) => r.added).filter(Boolean).sort().filter((v, i, a) => i === 0 || v !== a[i - 1])[0] + ' → ' + raws.map((r) => r.added).filter(Boolean).sort().slice(-1)[0],
    隐私分布: raws.reduce((m, r) => (m[r.privacy || '未标'] = (m[r.privacy || '未标'] || 0) + 1, m), {}),
    域分布: raws.reduce((m, r) => (m[r.domain || '未标'] = (m[r.domain || '未标'] || 0) + 1, m), {}),
  },
  页面: {
    篇数: contentPages.length,
    总字数: contentPages.reduce((s, p) => s + p.chars, 0),
    行数分布: stat(contentPages.map((p) => p.lines)),
    每页来源数: stat(contentPages.map((p) => p.sources)),
    每页引文数: stat(contentPages.map((p) => p.quotes)),
    每页小节数: stat(contentPages.map((p) => p.sections)),
    每页双链数: stat(contentPages.map((p) => p.links)),
    每千字引文密度: +((contentPages.reduce((s, p) => s + p.quotes, 0) / Math.max(1, contentPages.reduce((s, p) => s + p.chars, 0))) * 1000).toFixed(2),
    主题词表规模: uniqTerms.size,
    分域: domainRows,
      暂存页: { 篇数: stagingPages.length, 总字数: stagingChars },
      wiki合计字数: contentPages.reduce((s, p) => s + p.chars, 0) + stagingChars,
    },
    检测环境: evalReport ? {

    评测样本: evalReport.report.样本,
    快照: evalReport.report.快照,
    总耗时秒: evalReport.report.性能.耗时秒,
    每条均摊毫秒: evalReport.report.性能.均摊毫秒,
    总体: evalReport.report.总体,
    置信区间95: evalReport.report.置信区间95,
    分层: evalReport.report.分层,
    分域指标: evalReport.report.分域,
  } : '（未提供 --eval，跳过）',
};

const human = {
  素材条数: profile.素材.条数, 素材总字数: profile.素材.总字数,
  页面篇数: profile.页面.篇数, 页面总字数: profile.页面.总字数,
};
console.log(JSON.stringify({ 概览: human, 画像: profile }, null, 2));
if (opt.out) {
  const p = path.isAbsolute(opt.out) ? opt.out : path.join(dir, opt.out);
  fs.writeFileSync(p, JSON.stringify(profile, null, 2) + '\n', 'utf8');
  console.log('已写入 ' + p);
}
