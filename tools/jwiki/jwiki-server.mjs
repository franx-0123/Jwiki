#!/usr/bin/env node
/**
 * Jwiki HTTP 服务 —— 把 jwiki CLI 包成 HTTP，供贾维斯等平台调用（零依赖，Node ≥ 18）
 *
 *   node jwiki-server.mjs <corpusDir> [--port 7788] [--token 口令]
 *
 *   POST /add       {title, text, source?, tags?}                 → {id, deduped}
 *   POST /query     {q, k?, include_private?, raw_only?}          → {hits:[…]}
 *   POST /classify  {id, page?}                                   → 置信度与去向
 *   POST /plan      {write_queue?, limit?}                        → 批量去向 + 审核队列
 *   POST /apply     {id, page}                                    → 机械并入页面
 *   POST /review    {action:"approve"|"reject", id, page?, reason?}
 *   POST /verify    {}                                            → {pass, errors[], warnings[]}
 *   GET  /status                                                  → 规模与覆盖
 *   GET  /nebula                                                  → 星云检索可视化 HTML（?name= 标题）
 *
 * 多用户并发：所有写操作在 CLI 内走文件锁，服务本身无状态。
 */
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';

const run = promisify(execFile);
const HERE = path.dirname(fileURLToPath(import.meta.url));
const CTL = path.join(HERE, 'jwiki.mjs');

const argv = process.argv.slice(2);
const corpus = argv[0];
if (!corpus) { console.error('用法：node jwiki-server.mjs <corpusDir> [--port 7788] [--token xxx]'); process.exit(2); }
const opt = {};
for (let i = 1; i < argv.length; i++) if (argv[i].startsWith('--')) opt[argv[i].slice(2)] = argv[++i];
const PORT = Number(opt.port || 7788);
const TOKEN = opt.token || '';
let nebulaCache = { key: '', at: 0, html: '' };   // /nebula 生成较慢，缓存 60 秒

function ctl(args) {
  return run(process.execPath, [CTL, ...args], { maxBuffer: 64 * 1024 * 1024 })
    .then(({ stdout }) => ({ ok: true, out: stdout }))
    .catch((e) => ({ ok: false, out: (e.stdout || '') + (e.stderr || ''), code: e.code }));
}
const json = (res, code, obj) => {
  res.writeHead(code, { 'content-type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(obj, null, 2));
};
const readBody = (req) => new Promise((resolve, reject) => {
  let buf = '';
  req.on('data', (c) => { buf += c; if (buf.length > 8e6) reject(new Error('body too large')); });
  req.on('end', () => { try { resolve(buf ? JSON.parse(buf) : {}); } catch { reject(new Error('invalid JSON')); } });
  req.on('error', reject);
});

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://127.0.0.1:${PORT}`);
  if (TOKEN && req.headers['x-kb-token'] !== TOKEN) return json(res, 401, { error: 'invalid token' });
  try {
    if (req.method === 'POST' && url.pathname === '/add') {
      const b = await readBody(req);
      if (!b.text || !String(b.text).trim()) return json(res, 400, { error: 'text required' });
      const tmp = path.join(os.tmpdir(), `jwiki-add-${Date.now()}-${Math.random().toString(36).slice(2)}.txt`);
      fs.writeFileSync(tmp, String(b.text), 'utf8');
      const a = ['add', corpus, tmp, '--title', String(b.title || '').slice(0, 80)];
      if (b.source) a.push('--url', String(b.source));
      if (Array.isArray(b.tags) && b.tags.length) a.push('--tag', b.tags.join(','));
      const r = await ctl(a);
      fs.unlinkSync(tmp);
      if (!r.ok) return json(res, 422, { error: 'add failed', detail: r.out.trim() });
      const id = (r.out.match(/([A-Z]\d{3})/) || [])[1] || null;
      return json(res, 200, { id, deduped: /跳过（重复素材）/.test(r.out), detail: r.out.trim() });
    }
    if (req.method === 'POST' && url.pathname === '/query') {
      const b = await readBody(req);
      if (!b.q) return json(res, 400, { error: 'q required' });
      const a = ['query', corpus, String(b.q), '--k', String(Number(b.k || 8))];
      if (b.include_private) a.push('--include-private');
      if (b.raw_only) a.push('--raw-only');
      const r = await ctl(a);
      if (!r.ok) return json(res, 500, { error: 'query failed', detail: r.out.trim() });
      try { return json(res, 200, JSON.parse(r.out)); } catch { return json(res, 500, { error: 'parse failed' }); }
    }
    if (req.method === 'POST' && url.pathname === '/classify') {
      const b = await readBody(req);
      if (!b.id) return json(res, 400, { error: 'id required' });
      const a = ['classify', corpus, String(b.id)];
      if (b.page) a.push('--page', String(b.page));
      if (b.trust !== undefined) a.push('--trust', String(b.trust));
      const r = await ctl(a);
      if (!r.ok) return json(res, 422, { error: 'classify failed', detail: r.out.trim() });
      try { return json(res, 200, JSON.parse(r.out)); } catch { return json(res, 500, { error: 'parse failed' }); }
    }
    if (req.method === 'POST' && url.pathname === '/plan') {
      const b = await readBody(req);
      const a = ['plan', corpus];
      if (b.write_queue) a.push('--write-queue');
      if (b.limit) a.push('--limit', String(Number(b.limit)));
      const r = await ctl(a);
      if (!r.ok) return json(res, 500, { error: 'plan failed', detail: r.out.trim() });
      try { return json(res, 200, JSON.parse(r.out)); } catch { return json(res, 500, { error: 'parse failed' }); }
    }
    if (req.method === 'POST' && url.pathname === '/apply') {
      const b = await readBody(req);
      if (!b.id || !b.page) return json(res, 400, { error: 'id and page required' });
      const r = await ctl(['apply', corpus, String(b.id), '--to', String(b.page)]);
      return r.ok ? json(res, 200, { ok: true, detail: r.out.trim() }) : json(res, 422, { ok: false, detail: r.out.trim() });
    }
    if (req.method === 'POST' && url.pathname === '/review') {
      const b = await readBody(req);
      if (!b.action || !b.id) return json(res, 400, { error: 'action and id required' });
      const a = ['review', corpus, String(b.action), String(b.id)];
      if (b.page) a.push('--page', String(b.page));
      if (b.reason) a.push('--reason', String(b.reason));
      const r = await ctl(a);
      return r.ok ? json(res, 200, { ok: true, detail: r.out.trim() }) : json(res, 422, { ok: false, detail: r.out.trim() });
    }
    if (req.method === 'POST' && url.pathname === '/verify') {
      const r = await ctl(['verify', corpus]);
      let parsed; try { parsed = JSON.parse(r.out); } catch { parsed = { raw: r.out }; }
      return json(res, r.ok ? 200 : 422, { pass: r.ok, ...parsed });
    }
    if (req.method === 'GET' && url.pathname === '/status') {
      const r = await ctl(['status', corpus]);
      try { return json(res, 200, JSON.parse(r.out)); } catch { return json(res, 500, { error: 'parse failed' }); }
    }
    // 星云检索可视化：浏览器直接打开 /nebula 就能看；?name= 可指定标题
    if (req.method === 'GET' && url.pathname === '/nebula') {
      const name = url.searchParams.get('name') || '';
      const key = `${corpus}|${name}`;
      if (nebulaCache.key === key && Date.now() - nebulaCache.at < 60_000) {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-cache' });
        return res.end(nebulaCache.html);
      }
      const out = path.join(os.tmpdir(), `jwiki-nebula-${process.pid}.html`);
      const a = [path.join(HERE, 'export-nebula.mjs'), corpus, '--out', out];
      if (name) a.push('--name', name);
      await run(process.execPath, a, { maxBuffer: 64 * 1024 * 1024 });
      const html = fs.readFileSync(out, 'utf8');
      try { fs.unlinkSync(out); } catch {}
      nebulaCache = { key, at: Date.now(), html };
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-cache' });
      return res.end(html);
    }
    return json(res, 404, { error: 'not found', routes: ['POST /add', '/query', '/classify', '/plan', '/apply', '/review', '/verify', 'GET /status', 'GET /nebula'] });
  } catch (e) {
    return json(res, 500, { error: String(e.message || e) });
  }
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`Jwiki 服务已启动：http://127.0.0.1:${PORT}  corpus=${corpus}${TOKEN ? '（需要 X-KB-Token）' : ''}`);
});
