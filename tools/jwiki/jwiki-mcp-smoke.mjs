// Jwiki MCP 冒烟测试：完整握手 + 全部工具调用
// 用法: node jwiki-mcp-smoke.mjs <corpusDir>
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const corpus = process.argv[2];
if (!corpus) { console.error('需要 corpusDir'); process.exit(2); }

const child = spawn(process.execPath, [path.join(HERE, 'jwiki-mcp.mjs'), corpus], { stdio: ['pipe', 'pipe', 'pipe'] });
const responses = new Map();
let nextId = 1; let stderr = '';
child.stderr.on('data', (d) => { stderr += d.toString(); });
let buf = '';
child.stdout.on('data', (d) => {
  buf += d.toString();
  let nl;
  while ((nl = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, nl).trim(); buf = buf.slice(nl + 1);
    if (!line) continue;
    try { const m = JSON.parse(line); if (m.id !== undefined) responses.set(m.id, m); } catch { /* ignore */ }
  }
});
const send = (method, params) => { const id = nextId++; child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n'); return id; };
const notify = (method, params) => child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method, params }) + '\n');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function await_(id, ms = 8000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) { if (responses.has(id)) return responses.get(id); await wait(50); }
  return null;
}
const textOf = (resp) => resp?.result?.content?.[0]?.text;

const out = {};
const initId = send('initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'smoke', version: '1' } });
out.handshake = (await await_(initId))?.result?.serverInfo || null;
notify('notifications/initialized', {});

out.tools = ((await await_(send('tools/list', {})))?.result?.tools || []).map((t) => t.name);

out.status = JSON.parse(textOf(await await_(send('tools/call', { name: 'kb_status', arguments: {} }))) || 'null');

const qResp = await await_(send('tools/call', { name: 'kb_query', arguments: { query: '皮质醇 光照', k: 3 } }));
const qJson = JSON.parse(textOf(qResp) || '{}');
out.query = { privacyFilter: qJson.privacyFilter, hits: (qJson.hits || []).map((h) => `${h.kind}:${h.id}`) };

const cResp = await await_(send('tools/call', { name: 'kb_classify', arguments: { id: 'S004' } }));
out.classify = cResp?.result?.isError ? { error: textOf(cResp) } : ({ score: JSON.parse(textOf(cResp) || '{}').score, action: JSON.parse(textOf(cResp) || '{}').action });

const vResp = await await_(send('tools/call', { name: 'kb_verify', arguments: {} }));
const vJson = JSON.parse(textOf(vResp) || '{}');
out.verify = { pass: vJson.pass, errors: (vJson.errors || []).length, warnings: (vJson.warnings || []).length, pages: vJson.pages };

out.read = (() => { return 'skipped'; })();

console.log(JSON.stringify(out, null, 2));
console.log('--- stderr ---');
console.log(stderr.trim().split('\n').slice(0, 4).join('\n'));
child.stdin.end(); child.kill();
