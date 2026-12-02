// 星云可视化 · 实时模式：一个本地服务，既托管页面又代理检索。
// 用法: node nebula-live.mjs <corpus> [--port 7788] [--name 显示名]
// 打开 http://127.0.0.1:7788/ 后，任意问题都会走真实检索并点亮路径。
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CTL = path.join(HERE, 'jwiki.mjs');
const [, , dir, ...rest] = process.argv;
if (!dir) { console.error('用法: node nebula-live.mjs <corpus> [--port 7788] [--name 显示名]'); process.exit(2); }
const opt = {};
for (let i = 0; i < rest.length; i++) if (rest[i].startsWith('--')) opt[rest[i].slice(2)] = rest[i + 1] && !rest[i + 1].startsWith('--') ? rest[++i] : true;
const PORT = Number(opt.port || 7788);
const ROOT = path.resolve(dir);

// 1) 先生成一份静态数据（节点/边/示例查询），然后把 meta.live 打开
const tmpHtml = path.join(HERE, '_nebula-live.html');
execFileSync(process.execPath, [path.join(HERE, 'export-nebula.mjs'), ROOT,
  '--name', opt.name || path.basename(ROOT), '--out', tmpHtml], { stdio: 'inherit' });
let html = fs.readFileSync(tmpHtml, 'utf8');
html = html.replace('"edges":', '"live":true,"edges":');   // meta.live = true
fs.rmSync(tmpHtml, { force: true });

// 2) /query：跑真实检索 + 取答案，返回 pages/evidence/分数/答案文本
const GEN = path.join(HERE, 'gen-answers.mjs');
function runAnswer(q) {
  try {
    const out = execFileSync(process.execPath, [GEN, ROOT, '--ask', q],
      { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });
    const r = JSON.parse(out);
    return { text: r.答案 || '', can: Boolean(r.可回答), reason: r.原因 || '', cites: r.引用数 || 0 };
  } catch { return null; }
}
function runQuery(q) {
  const out = execFileSync(process.execPath, [CTL, 'query', ROOT, q, '--k', '6'],
    { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });
  const r = JSON.parse(out);
  return {
    q, sufficient: r.sufficient, sufficientWhy: r.sufficientWhy,
    totalHits: r.totalHits, maxHk: r.maxHk, maxStrongHk: r.maxStrongHk,
    pages: (r.pages || []).map((p) => ({ id: p.id, score: p.score, hk: p.hk, strongHk: p.strongHk })),
    evidence: (r.evidence || []).map((e) => ({ id: e.id, score: e.score })),
    answer: runAnswer(q),
  };
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, `http://127.0.0.1:${PORT}`);
  if (url.pathname === '/query' || url.pathname === '/query/') {
    const q = (url.searchParams.get('q') || '').trim();
    if (!q) { res.writeHead(400, { 'content-type': 'application/json' }); res.end(JSON.stringify({ error: 'empty q' })); return; }
    try {
      const r = runQuery(q);
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
      res.end(JSON.stringify(r));
    } catch (e) {
      res.writeHead(500, { 'content-type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: String(e.message || e).slice(0, 200) }));
    }
    return;
  }
  if (url.pathname === '/' || url.pathname === '/index.html') {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
    res.end(html);
    return;
  }
  res.writeHead(404); res.end('not found');
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`星云实时模式已启动：http://127.0.0.1:${PORT}/`);
  console.log(`库：${ROOT}`);
  console.log('任意问题都会走真实检索（GET /query?q=...），Ctrl+C 退出');
});
