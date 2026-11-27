// 检索评测：分层样本（主题词型 / 表述差异型 / 对抗型 / 无关型），并行执行，输出可对比的报告。
// 用法: node eval-retrieval.mjs <corpus> [--cases a.json,b.json] [--auto] [--k 10] [--jobs 8] [--out 报告.json] [--now 2026-11-27]
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CTL = path.join(HERE, 'jwiki.mjs');

const [, , dir, ...rest] = process.argv;
if (!dir) { console.error('用法: node eval-retrieval.mjs <corpus> [--cases a.json,b.json] [--auto] [--k 10] [--jobs 8] [--out x.json]'); process.exit(2); }
const opt = {};
for (let i = 0; i < rest.length; i++) if (rest[i].startsWith('--')) opt[rest[i].slice(2)] = rest[i + 1] && !rest[i + 1].startsWith('--') ? rest[++i] : true;
const K = Number(opt.k || 10);
const JOBS = Math.max(1, Number(opt.jobs || 8));

function walk(d, out = []) {
  if (!fs.existsSync(d)) return out;
  for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    const p = path.join(d, e.name);
    if (e.isDirectory()) walk(p, out); else if (e.name.endsWith('.md')) out.push(p);
  }
  return out;
}

// ── 语料快照：评测结果必须绑定库的状态，否则"库变了"与"算法变了"分不清
function snapshot() {
  const man = path.join(dir, 'manifest.json');
  const h = crypto.createHash('sha256');
  if (fs.existsSync(man)) h.update(fs.readFileSync(man));
  const pages = walk(path.join(dir, 'wiki')).map((f) => path.relative(dir, f)).sort();
  h.update(pages.join('\n'));
  const sizes = pages.reduce((s, p) => s + fs.statSync(path.join(dir, p)).size, 0);
  return { sha256: h.digest('hex').slice(0, 16), pages: pages.length, pagesBytes: sizes };
}

// ── 样本装载（可多份）
const caseFiles = String(opt.cases || path.join(dir, 'review', '检索评测集.json')).split(',').map((s) => s.trim()).filter(Boolean);
let cases = [];
for (const cf of caseFiles) {
  const p = path.isAbsolute(cf) ? cf : path.join(dir, cf);
  if (!fs.existsSync(p)) { console.error('评测集不存在: ' + p); process.exit(2); }
  const j = JSON.parse(fs.readFileSync(p, 'utf8'));
  cases = cases.concat((j.cases || []).map((c) => ({ ...c, suite: j.name || path.basename(p, '.json') })));
}
if (opt.auto) {
  for (const f of walk(path.join(dir, 'wiki'))) {
    const name = path.basename(f, '.md');
    if (name.endsWith('待整合素材')) continue;   // 证据暂存页不参与检索，不生成用例
    const raw = fs.readFileSync(f, 'utf8');
    // 子页（有 parent）的标题是拆分产物，不作为自动用例
    if (/^parent:\s*\S/m.test(raw)) continue;
    const fm = (raw.match(/^---\n([\s\S]*?)\n---/) || [])[1] || '';
    const title = ((fm.match(/^title:\s*(.+)$/m) || [])[1] || '').replace(/^"|"$/g, '');
    const kws = ((fm.match(/^keywords:\s*(.+)$/m) || [])[1] || '').replace(/^\[|\]$/g, '').split(',').map((s) => s.trim()).filter(Boolean);
    if (title) cases.push({ q: title, expect: name, kind: 'title', suite: 'auto' });
    if (kws.length >= 2) cases.push({ q: kws.slice(0, 3).join(' '), expect: name, kind: 'keywords', suite: 'auto' });
  }
}
if (!cases.length) { console.error('没有评测样本'); process.exit(2); }

// ── 并行执行
const runOne = (c) => new Promise((resolve) => {
  const args = [CTL, 'query', dir, c.q, '--k', String(K)];
  if (opt.now) args.push('--now', opt.now);
  execFile(process.execPath, args, { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 }, (err, stdout) => {
    if (err) return resolve({ ...c, error: String(err.message || err) });
    try {
      const r = JSON.parse(stdout);
      const list = r.pages ? [...(r.pages || []), ...(r.evidence || [])] : (r.hits || []);
        // 父页聚合：子页命中时，把父页记在子页那个名次上（拆页后子页会抢第一，但用户期望的是主题父页）
        const ids = list.map((h) => h.id);
        const rankOf = (want) => {
          for (let k = 0; k < list.length; k++) {
            const h = list[k];
            if (h.id === want || (h.parent && h.parent === want)) return k + 1;
          }
          return null;
        };
        for (const h of list) {
          if (h.id) ids.push(h.id);
          if (h.parent && !ids.includes(h.parent)) ids.push(h.parent);
        }
      // 多跳样本：expects 为数组，rank 取"最差的那一页"（≤K 即两页都进 Top-K）
      const expects = Array.isArray(c.expects) ? c.expects : null;
      const ranks = expects ? expects.map((e) => rankOf(e)) : null;
      const rank = expects
        ? (ranks.every((x) => x !== null) ? Math.max(...ranks) : null)
        : (c.expect ? rankOf(c.expect) : null);
      resolve({
        ...c,
        rank,
        ranks,
        top1: ids[0] || null,
        topScore: r.topScore ?? 0,
        sufficient: typeof r.sufficient === 'boolean' ? r.sufficient : null,
        coverage: r.maxCoverage ?? null,
        maxHk: r.maxHk ?? null,
        maxStrongHk: r.maxStrongHk ?? null,
      });
    } catch (e) { resolve({ ...c, error: 'parse: ' + e.message }); }
  });
});

async function pool(items, n, fn) {
  const out = new Array(items.length);
  let i = 0;
  const workers = Array.from({ length: Math.min(n, items.length) }, async () => {
    for (;;) { const k = i++; if (k >= items.length) return; out[k] = await fn(items[k], k); }
  });
  await Promise.all(workers);
  return out;
}

const t0 = Date.now();
const rows = await pool(cases, JOBS, runOne);
const secs = ((Date.now() - t0) / 1000).toFixed(1);

// ── 指标
const pct = (x) => (x * 100).toFixed(1) + '%';
const pos = rows.filter((r) => r.expect || (Array.isArray(r.expects) && r.expects.length));
const neg = rows.filter((r) => r.kind === 'negative' || r.kind === 'adversarial-negative');
const metrics = (list) => {
  const n = Math.max(1, list.length);
  return {
    样本: list.length,
    'Recall@1': pct(list.filter((r) => r.rank === 1).length / n),
    'Recall@5': pct(list.filter((r) => r.rank && r.rank <= 5).length / n),
    [`Recall@${K}`]: pct(list.filter((r) => r.rank && r.rank <= K).length / n),
    MRR: +(list.reduce((s, r) => s + (r.rank ? 1 / r.rank : 0), 0) / n).toFixed(3),
  };
};
const kinds = [...new Set(rows.map((r) => r.kind))];
const splits = [...new Set(rows.map((r) => r.suite))];

// 分域（按期望页所在目录推断）
const pageDomain = new Map();
for (const f of walk(path.join(dir, 'wiki'))) pageDomain.set(path.basename(f, '.md'), path.basename(path.dirname(f)));
const domains = [...new Set(pos.map((r) => pageDomain.get(r.expect)).filter(Boolean))];
const bucketByDomain = Object.fromEntries(domains.map((d) => [d, metrics(pos.filter((r) => pageDomain.get(r.expect) === d))]));

// bootstrap 置信区间：样本少时，均值差可能是噪声
function ci95(list, fn, B = 1000) {
  if (!list.length) return null;
  const vals = [];
  for (let b = 0; b < B; b++) {
    const s = [];
    for (let i = 0; i < list.length; i++) s.push(list[(Math.random() * list.length) | 0]);
    vals.push(fn(s));
  }
  vals.sort((a, b) => a - b);
  return [+(vals[Math.floor(B * 0.025)] * 100).toFixed(1), +(vals[Math.floor(B * 0.975)] * 100).toFixed(1)];
}
const singlePos = pos.filter((r) => !Array.isArray(r.expects));
const report = {
  语料: path.basename(dir),
  快照: snapshot(),
  评测集: caseFiles,
  样本: { 合计: rows.length, 正样本: pos.length, 负样本: neg.length, 套件: splits },
  分层: Object.fromEntries(kinds.map((k) => {
    const set = rows.filter((r) => r.kind === k);
    // 负样本类：报拒答率
    if (set.every((r) => !r.expect && !(Array.isArray(r.expects) && r.expects.length))) {
      return [k, { 样本: set.length, 拒答率: pct(set.filter((r) => r.sufficient === false).length / Math.max(1, set.length)) }];
    }
    // 多跳类：报"两页都进 Top-K"的比例与平均最差名次
    if (set.every((r) => Array.isArray(r.expects) && r.expects.length)) {
      return [k, {
        样本: set.length,
        [`全中率@${K}`]: pct(set.filter((r) => r.rank && r.rank <= K).length / Math.max(1, set.length)),
        平均最差名次: +(set.reduce((s, r) => s + (r.rank || 99), 0) / Math.max(1, set.length)).toFixed(2),
      }];
    }
      return [k, metrics(set.filter((r) => r.expect))];
  })),
  分域: bucketByDomain,
  // 总体只统计单页期望的样本；多跳单独在分层里报（它的 rank 是"最差名次"，混进来会压低 R@1）
  总体: metrics(pos.filter((r) => !Array.isArray(r.expects))),
  拒答: {
    负样本: neg.length,
    已拒答: neg.filter((r) => r.sufficient === false).length,
    误拒: pos.filter((r) => r.sufficient === false).length,
    误拒率: pct(pos.filter((r) => r.sufficient === false).length / Math.max(1, pos.length)),
  },
  置信区间95: {
    "Recall@1": ci95(singlePos, (s) => s.filter((r) => r.rank === 1).length / Math.max(1, s.length)),
    "Recall@5": ci95(singlePos, (s) => s.filter((r) => r.rank && r.rank <= 5).length / Math.max(1, s.length)),
  },
  性能: { 并行度: JOBS, 耗时秒: +secs, 均摊毫秒: +((secs * 1000) / rows.length).toFixed(0) },
  未命中: pos.filter((r) => !r.rank).slice(0, 20).map((r) => ({ q: r.q, kind: r.kind, expect: r.expect, top1: r.top1 })),
  报错: rows.filter((r) => r.error).length,
};

console.log(JSON.stringify(report, null, 2));
if (opt.out) {
  const p = path.isAbsolute(opt.out) ? opt.out : path.join(dir, opt.out);
  fs.writeFileSync(p, JSON.stringify({ generatedAt: new Date().toISOString(), report, rows }, null, 2) + '\n', 'utf8');
  console.log(`\n明细已写入 ${p}`);
}
