#!/usr/bin/env node
/**
 * Jwiki MCP server（stdio，零依赖）
 *
 *   node jwiki-mcp.mjs <corpusDir>          # 或 KB_CORPUS=... node jwiki-mcp.mjs
 *
 * 工具：kb_add / kb_query / kb_read / kb_classify / kb_plan / kb_apply / kb_review / kb_verify / kb_status / kb_list / kb_nebula
 * 协议：JSON-RPC 2.0，一行一条消息；日志一律走 stderr。
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';

const run = promisify(execFile);
const HERE = path.dirname(fileURLToPath(import.meta.url));
const CTL = path.join(HERE, 'jwiki.mjs');
const CORPUS = process.argv[2] || process.env.KB_CORPUS;
if (!CORPUS) { console.error('用法：node jwiki-mcp.mjs <corpusDir>（或 KB_CORPUS）'); process.exit(2); }
const log = (...a) => console.error('[jwiki-mcp]', ...a);

async function ctl(args) {
  try {
    const { stdout } = await run(process.execPath, [CTL, ...args], { maxBuffer: 64 * 1024 * 1024 });
    return { ok: true, out: stdout };
  } catch (e) {
    return { ok: false, out: (e.stdout || '') + (e.stderr || '') };
  }
}

const TOOLS = [
  {
    name: 'kb_add',
    description: '把碎片信息（笔记/聊天片段/网页摘要/会议记录）写入 Jwiki。重复内容自动去重。返回后建议再用 kb_classify 判断该并入哪页。',
    inputSchema: { type: 'object', properties: {
      text: { type: 'string', description: '素材正文（逐字保存）' },
      title: { type: 'string', description: '标题，不传取首行' },
      source: { type: 'string', description: '来源（URL 或"会议记录"等）' },
      tags: { type: 'array', items: { type: 'string' } },
    }, required: ['text'] },
  },
  {
    name: 'kb_classify',
    description: '给一条素材算置信度（0-100，含五项分解）并给出去向：auto-merge（并入已有页）/ auto-new（新建维度）/ review（人工）/ archive（仅归档）。',
    inputSchema: { type: 'object', properties: {
      id: { type: 'string', description: '素材 id，如 Q802' },
      page: { type: 'string', description: '可选：指定目标页名，按该页重算主题分' },
      trust: { type: 'number', description: '可选：覆盖来源可信分（0-20）' },
    }, required: ['id'] },
  },
  {
    name: 'kb_plan',
    description: '批量扫描所有未被引用的素材，算置信度与去向；write_queue=true 时把待审项写入 review 队列与 review/pending/*.md。',
    inputSchema: { type: 'object', properties: {
      write_queue: { type: 'boolean' },
      limit: { type: 'number' },
    } },
  },
  {
    name: 'kb_apply',
    description: '把一条 public 素材机械并入指定页面：写进 frontmatter sources，并在页尾追加"证据补充"块（逐字摘录）。不写论述，只加事实。',
    inputSchema: { type: 'object', properties: {
      id: { type: 'string' }, page: { type: 'string', description: '目标页名' },
    }, required: ['id', 'page'] },
  },
  {
    name: 'kb_review',
    description: '人工审核队列操作：list / approve / reject。',
    inputSchema: { type: 'object', properties: {
      action: { type: 'string', enum: ['list', 'approve', 'reject'] },
      id: { type: 'string' },
      page: { type: 'string' },
      reason: { type: 'string' },
    }, required: ['action'] },
  },
  {
    name: 'kb_query',
    description: '检索知识库，返回相关页面与素材（含命中片段与 id）。默认只返回可外发的 public 素材。',
    inputSchema: { type: 'object', properties: {
      query: { type: 'string' },
      k: { type: 'number' },
      include_private: { type: 'boolean', description: '默认 false；对外回答禁止开启' },
      raw_only: { type: 'boolean' },
    }, required: ['query'] },
  },
  {
    name: 'kb_read',
    description: '读取某个页面或素材全文（供综合答案）。',
    inputSchema: { type: 'object', properties: { name: { type: 'string' } }, required: ['name'] },
  },
  {
    name: 'kb_verify',
    description: '质量门：校验「」引用是否逐字出自声明来源、链接是否断、frontmatter 是否齐。pass=false 时不得对外发布。',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'kb_status',
    description: '知识库规模、按域/隐私分布、未被引用素材数、待审数、当前阈值。',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'kb_list',
    description: '列出素材清单（可按隐私级别过滤）。',
    inputSchema: { type: 'object', properties: { privacy: { type: 'string', enum: ['public', 'personal', 'third-party'] } } },
  },
  {
    name: 'kb_nebula',
    description: '导出星云检索可视化 HTML（节点/边/检索路径动画，单文件可离线打开）。返回生成的文件路径。',
    inputSchema: {
      type: 'object',
      properties: {
        out: { type: 'string', description: '输出文件路径，默认 <库>/review/星云.html' },
        name: { type: 'string', description: '图上显示的库名' },
      },
    },
  },
];

const okText = (o) => ({ content: [{ type: 'text', text: typeof o === 'string' ? o : JSON.stringify(o, null, 2) }] });
const errText = (m) => ({ content: [{ type: 'text', text: m }], isError: true });

async function callTool(name, a = {}) {
  switch (name) {
    case 'kb_add': {
      if (!a.text) return errText('text 必填');
      const tmp = path.join(os.tmpdir(), `jwiki-mcp-${Date.now()}-${Math.random().toString(36).slice(2)}.txt`);
      fs.writeFileSync(tmp, String(a.text), 'utf8');
      const args = ['add', CORPUS, tmp, '--title', String(a.title || '').slice(0, 80)];
      if (a.source) args.push('--url', String(a.source));
      if (Array.isArray(a.tags) && a.tags.length) args.push('--tag', a.tags.join(','));
      const r = await ctl(args); fs.unlinkSync(tmp);
      if (!r.ok) return errText(r.out.trim());
      return okText({ ok: true, deduped: /跳过（重复素材）/.test(r.out), detail: r.out.trim() });
    }
    case 'kb_classify': {
      if (!a.id) return errText('id 必填');
      const args = ['classify', CORPUS, String(a.id)];
      if (a.page) args.push('--page', String(a.page));
      if (a.trust !== undefined) args.push('--trust', String(a.trust));
      const r = await ctl(args);
      if (!r.ok) return errText(r.out.trim());
      try { return okText(JSON.parse(r.out)); } catch { return okText(r.out); }
    }
    case 'kb_plan': {
      const args = ['plan', CORPUS];
      if (a.write_queue) args.push('--write-queue');
      if (a.limit) args.push('--limit', String(a.limit));
      const r = await ctl(args);
      if (!r.ok) return errText(r.out.trim());
      try { return okText(JSON.parse(r.out)); } catch { return okText(r.out); }
    }
    case 'kb_apply': {
      if (!a.id || !a.page) return errText('id 与 page 必填');
      const r = await ctl(['apply', CORPUS, String(a.id), '--to', String(a.page)]);
      return r.ok ? okText({ ok: true, detail: r.out.trim() }) : errText(r.out.trim());
    }
    case 'kb_review': {
      const args = ['review', CORPUS, String(a.action)];
      if (a.action !== 'list') {
        if (!a.id) return errText('approve/reject 需要 id');
        args.push(String(a.id));
        if (a.page) args.push('--page', String(a.page));
        if (a.reason) args.push('--reason', String(a.reason));
      }
      const r = await ctl(args);
      if (!r.ok) return errText(r.out.trim());
      try { return okText(JSON.parse(r.out)); } catch { return okText(r.out); }
    }
    case 'kb_query': {
      if (!a.query) return errText('query 必填');
      const args = ['query', CORPUS, String(a.query), '--k', String(Number(a.k || 8))];
      if (a.include_private) args.push('--include-private');
      if (a.raw_only) args.push('--raw-only');
      const r = await ctl(args);
      if (!r.ok) return errText(r.out.trim());
      try { return okText(JSON.parse(r.out)); } catch { return okText(r.out); }
    }
    case 'kb_read': {
      if (!a.name) return errText('name 必填');
      const r = await ctl(['read', CORPUS, String(a.name)]);
      if (!r.ok) return errText(r.out.trim());
      try { return okText(JSON.parse(r.out)); } catch { return okText(r.out); }
    }
    case 'kb_verify': {
      const r = await ctl(['verify', CORPUS]);
      let p; try { p = JSON.parse(r.out); } catch { p = { raw: r.out }; }
      return okText({ pass: r.ok, ...p });
    }
    case 'kb_status': {
      const r = await ctl(['status', CORPUS]);
      try { return okText(JSON.parse(r.out)); } catch { return okText(r.out); }
    }
    case 'kb_list': {
      const args = ['list', CORPUS];
      if (a.privacy) args.push('--privacy', String(a.privacy));
      const r = await ctl(args);
      return okText(r.out.trim());
    }
    case 'kb_nebula': {
      const out = a.out || path.join(CORPUS, 'review', '星云.html');
      const args = ['nebula', CORPUS, '--out', String(out)];
      if (a.name) args.push('--name', String(a.name));
      const r = await ctl(args);
      if (!r.ok) return errText(r.out.trim());
      return okText({ ok: true, out: String(out), hint: '用浏览器打开该文件即可交互查看（拖拽旋转 / 滚轮缩放 / 点节点看详情）' });
    }
    default: return errText(`未知工具：${name}`);
  }
}

const send = (m) => process.stdout.write(JSON.stringify(m) + '\n');
const ok = (id, result) => send({ jsonrpc: '2.0', id, result });
const fail = (id, code, message) => send({ jsonrpc: '2.0', id, error: { code, message } });

let buf = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', async (chunk) => {
  buf += chunk;
  let nl;
  while ((nl = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, nl).trim(); buf = buf.slice(nl + 1);
    if (!line) continue;
    let req; try { req = JSON.parse(line); } catch { fail(null, -32700, 'Parse error'); continue; }
    await handle(req);
  }
});

async function handle(req) {
  const { id, method, params } = req;
  if (id === undefined || id === null) {
    if (method === 'notifications/initialized') log('client initialized');
    return;
  }
  switch (method) {
    case 'initialize':
      return ok(id, {
        protocolVersion: '2024-11-05',
        capabilities: { tools: {} },
        serverInfo: { name: 'jwiki-mcp', version: '1.0.0' },
        instructions: 'Jwiki 知识库工具集。写入后用 kb_classify 定去向；对外回答时 kb_query 不要开 include_private；发布前跑 kb_verify。',
      });
    case 'ping': return ok(id, {});
    case 'tools/list': return ok(id, { tools: TOOLS });
    case 'tools/call': {
      try { return ok(id, await callTool(params?.name, params?.arguments || {})); }
      catch (e) { return ok(id, errText(String(e.message || e))); }
    }
    case 'resources/list': return ok(id, { resources: [] });
    case 'prompts/list': return ok(id, { prompts: [] });
    default: return fail(id, -32601, `Method not found: ${method}`);
  }
}

log(`ready corpus=${CORPUS}`);
