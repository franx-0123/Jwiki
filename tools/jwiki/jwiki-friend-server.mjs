// 朋友版本地服务：一个网页搞定 查询 / 浏览 / 编辑 / 新增 / 导出回传。
// 用法: node jwiki-friend-server.mjs <库目录> [端口]
// 依赖: 同目录下的 jwiki.mjs（CLI），无需联网。
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CTL = path.join(HERE, 'jwiki.mjs');
const UI = path.join(HERE, 'jwiki-friend-ui.html');
const [, , dir, portArg] = process.argv;
if (!dir || !fs.existsSync(path.join(dir, 'corpus.json'))) {
  console.error('用法: node jwiki-friend-server.mjs <库目录> [端口]');
  process.exit(2);
}
const VAULT = path.resolve(dir);
const PORT = Number(portArg || 8787);

function walk(d, out = []) {
  if (!fs.existsSync(d)) return out;
  for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    const p = path.join(d, e.name);
    if (e.isDirectory()) walk(p, out); else if (e.name.endsWith('.md')) out.push(p);
  }
  return out;
}
const cli = (args) => {
  try { return execFileSync(process.execPath, [CTL, ...args], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }); }
  catch (e) { return JSON.stringify({ error: String(e.stdout || e.message).slice(0, 400) }); }
};
const json = (res, obj, code = 200) => {
  const body = typeof obj === 'string' ? obj : JSON.stringify(obj);
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Access-Control-Allow-Origin': '*' });
  res.end(body);
};
const readBody = (req) => new Promise((resolve) => {
  let b = '';
  req.on('data', (c) => (b += c));
  req.on('end', () => { try { resolve(JSON.parse(b || '{}')); } catch { resolve({}); } });
});
const record = (entry) => {
  const p = path.join(VAULT, 'review', '变更记录.jsonl');
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.appendFileSync(p, JSON.stringify({ ...entry, 时间: new Date().toISOString() }) + '\n', 'utf8');
};

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://127.0.0.1:${PORT}`);
  try {
    if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/index.html')) {
      const html = fs.readFileSync(UI, 'utf8');
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end(html);
    }
    if (req.method === 'GET' && url.pathname === '/api/status') return json(res, cli(['status', VAULT]));
    if (req.method === 'GET' && url.pathname === '/api/pages') {
      const pages = walk(path.join(VAULT, 'wiki'))
        .filter((f) => !/待整合素材$/.test(path.basename(f, '.md')) && !/^_/.test(path.basename(f)))
        .map((f) => ({ name: path.basename(f, '.md'), dir: path.relative(path.join(VAULT, 'wiki'), path.dirname(f)) }));
      return json(res, { pages });
    }
    if (req.method === 'GET' && url.pathname === '/api/page') {
      const name = url.searchParams.get('name') || '';
      const f = walk(path.join(VAULT, 'wiki')).find((x) => path.basename(x, '.md') === name);
      if (!f) return json(res, { error: '页面不存在' }, 404);
      return json(res, { name, content: fs.readFileSync(f, 'utf8'), file: path.relative(VAULT, f) });
    }
    if (req.method === 'POST' && url.pathname === '/api/query') {
      const { q = '', k = 8 } = await readBody(req);
      return json(res, cli(['query', VAULT, String(q), '--k', String(k)]));
    }
    if (req.method === 'POST' && url.pathname === '/api/save') {
      const { name = '', content = '' } = await readBody(req);
      const f = walk(path.join(VAULT, 'wiki')).find((x) => path.basename(x, '.md') === name);
      if (!f) return json(res, { error: '页面不存在' }, 404);
      const before = fs.readFileSync(f, 'utf8');
      fs.writeFileSync(f, String(content), 'utf8');
      record({ 动作: '编辑页面', 页面: name, 原长度: before.length, 新长度: String(content).length });
      const v = JSON.parse(cli(['verify', VAULT]) || '{}');
      return json(res, { ok: true, 校验: { errors: (v.errors || []).length, warnings: (v.warnings || []).length }, 提示: (v.errors || [])[0] || '' });
    }
    if (req.method === 'POST' && url.pathname === '/api/add') {
      const { title = '', text = '' } = await readBody(req);
      if (!String(text).trim()) return json(res, { error: '内容为空' }, 400);
      const tmp = path.join(VAULT, 'review', `.inbox-${Date.now()}.md`);
      fs.mkdirSync(path.dirname(tmp), { recursive: true });
      fs.writeFileSync(tmp, `# ${title || '新增素材'}\n\n${text}\n`, 'utf8');
      const out = cli(['add', VAULT, tmp]);
      fs.unlinkSync(tmp);
      record({ 动作: '新增素材', 标题: title });
      return json(res, out);
    }
    if (req.method === 'POST' && url.pathname === '/api/apply') {
      const { id = '', page = '' } = await readBody(req);
      const out = cli(['apply', VAULT, String(id), '--to', String(page)]);
      record({ 动作: '并入页面', 素材: id, 页面: page });
      return json(res, out);
    }
    if (req.method === 'GET' && url.pathname === '/api/export') {
      const stamp = new Date().toISOString().slice(0, 10).replace(/-/g, '');
      const outDir = path.join(VAULT, 'review');
      const zip = path.join(outDir, `回传-${stamp}.zip`);
      execFileSync('powershell', ['-NoProfile', '-Command',
        `Compress-Archive -Path '${path.join(VAULT, 'wiki')}','${path.join(VAULT, 'raw')}','${path.join(VAULT, 'review', '变更记录.jsonl')}' -DestinationPath '${zip}' -Force`]);
      record({ 动作: '导出回传包' });
      return json(res, { ok: true, 文件: zip, 说明: '把这个 zip 发给对方即可' });
    }
    return json(res, { error: 'not found' }, 404);
  } catch (e) {
    return json(res, { error: String(e.message || e).slice(0, 300) }, 500);
  }
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`朋友版 Wiki 已启动： http://127.0.0.1:${PORT}`);
  console.log(`库目录： ${VAULT}`);
  console.log('关闭窗口即停止服务。');
});
