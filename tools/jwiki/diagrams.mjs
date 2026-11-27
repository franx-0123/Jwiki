// 生成两张架构图（SVG，零依赖）：业务架构图、技术架构图
// 用法: node diagrams.mjs <输出目录>
import fs from 'node:fs';
import path from 'node:path';

const outDir = process.argv[2] || '.';
fs.mkdirSync(outDir, { recursive: true });

const FONT = `-apple-system,BlinkMacSystemFont,'Segoe UI','PingFang SC','Microsoft YaHei',sans-serif`;
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

function svg(w, h, body) {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" font-family="${FONT}">
<defs>
  <marker id="ar" markerWidth="10" markerHeight="8" refX="9" refY="4" orient="auto">
    <path d="M0,0 L10,4 L0,8 z" fill="#8a94a6"/>
  </marker>
  <marker id="arB" markerWidth="10" markerHeight="8" refX="9" refY="4" orient="auto">
    <path d="M0,0 L10,4 L0,8 z" fill="#1664ff"/>
  </marker>
  <filter id="sh" x="-20%" y="-20%" width="140%" height="140%">
    <feDropShadow dx="0" dy="1" stdDeviation="2" flood-opacity="0.08"/>
  </filter>
</defs>
<style>
  .t{font-size:13px;fill:#1d2129}
  .st{font-size:11.5px;fill:#5c6675}
  .band{font-size:13px;fill:#4e5969;font-weight:600}
  .title{font-size:22px;fill:#1d2129;font-weight:700}
  .sub{font-size:12.5px;fill:#86909c}
  .box{fill:#fff;stroke:#d7dbe2;rx:8}
  .arrow{stroke:#8a94a6;stroke-width:1.4;fill:none}
  .arrowB{stroke:#1664ff;stroke-width:1.6;fill:none}
</style>
<rect width="${w}" height="${h}" fill="#fbfcfd"/>
${body}
</svg>`;
}

// 圆角矩形 + 居中标题（+ 可选副标题）
function box(x, y, w, h, title, sub, opt = {}) {
  const fill = opt.fill || '#fff';
  const stroke = opt.stroke || '#d7dbe2';
  const tcol = opt.tcol || '#1d2129';
  const s = [`<g filter="url(#sh)"><rect x="${x}" y="${y}" width="${w}" height="${h}" rx="8" fill="${fill}" stroke="${stroke}"/></g>`];
  if (sub) {
    s.push(`<text class="t" x="${x + w / 2}" y="${y + h / 2 - 6}" text-anchor="middle" fill="${tcol}" font-weight="600">${esc(title)}</text>`);
    s.push(`<text class="st" x="${x + w / 2}" y="${y + h / 2 + 12}" text-anchor="middle">${esc(sub)}</text>`);
  } else {
    s.push(`<text class="t" x="${x + w / 2}" y="${y + h / 2 + 4}" text-anchor="middle" fill="${tcol}" font-weight="600">${esc(title)}</text>`);
  }
  return s.join('\n');
}
function arrow(x1, y1, x2, y2, cls = 'arrow') {
  return `<line class="${cls}" x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" marker-end="url(#${cls === 'arrowB' ? 'arB' : 'ar'})"/>`;
}
function bandLabel(x, y, text, n) {
  return `<text class="band" x="${x}" y="${y}">${n}　${esc(text)}</text>`;
}

// ───────────────────────── 业务架构图 ─────────────────────────
function business() {
  const W = 1240, H = 900;
  const L = 40, R = W - 40, CW = R - L;      // 内容区
  const parts = [];
  parts.push(`<text class="title" x="${L}" y="46">Jwiki 业务架构</text>`);
  parts.push(`<text class="sub" x="${L}" y="68">从碎片素材到可检索、可追溯的知识页面</text>`);

  // 1 输入
  let y = 92;
  parts.push(bandLabel(L, y + 16, '输入来源', '①'));
  const inputs = ['聊天记录', '个人笔记', '网页摘录', '会议纪要', '已有文档'];
  const iw = (CW - 4 * 14) / inputs.length;
  inputs.forEach((t, i) => {
    parts.push(box(L + i * (iw + 14), y + 28, iw, 52, t, null, { fill: '#f6f8fb' }));
  });

  // 2 核心能力
  y = 196;
  parts.push(bandLabel(L, y + 16, '核心业务能力', '②'));
  const caps = [
    ['采集入库', '去重 · 分级 · 定域'],
    ['归属判定', 'M / Δ / C 打分'],
    ['增量路由', '并入 · 新建 · 复核 · 归档'],
    ['页面编译', '六类骨架 · 挂来源'],
    ['质量校验', '引用逐字 · 结构合规'],
    ['检索问答', '加权召回 · 带引用'],
    ['审核治理', '队列 · 人工确认'],
  ];
  const cw = (CW - 6 * 10) / caps.length;
  caps.forEach(([t, s], i) => {
    parts.push(box(L + i * (cw + 10), y + 28, cw, 62, t, s, { fill: '#f0f6ff', stroke: '#c9dcff' }));
  });

  // 3 数据资产
  y = 320;
  parts.push(bandLabel(L, y + 16, '数据资产', '③'));
  const assets = [
    ['素材层 raw/', '不可变 · 逐字保留'],
    ['页面层 wiki/', '六类骨架 · 挂来源'],
    ['索引层', '总图 · 实体表'],
    ['队列与审计', '待审 · 审计报告'],
  ];
  const aw = (CW - 3 * 14) / assets.length;
  assets.forEach(([t, s], i) => {
    parts.push(box(L + i * (aw + 14), y + 28, aw, 58, t, s, { fill: '#f2fbf5', stroke: '#c8e9d3' }));
  });

  // 4 使用场景
  y = 438;
  parts.push(bandLabel(L, y + 16, '使用场景', '④'));
  const uses = [
    ['个人查阅', '按主题翻页'],
    ['对外问答', '只读公开内容'],
    ['系统集成', 'MCP / HTTP 调用'],
    ['内容运营', '持续增量维护'],
  ];
  const uw = (CW - 3 * 14) / uses.length;
  uses.forEach(([t, s], i) => {
    parts.push(box(L + i * (uw + 14), y + 28, uw, 58, t, s, { fill: '#fff8ee', stroke: '#f5dcb8' }));
  });

  // 5 治理
  y = 556;
  parts.push(bandLabel(L, y + 16, '治理与约束', '⑤'));
  const gov = [
    ['隐私分级', 'public / personal / third-party'],
    ['来源追溯', '每条结论挂素材 id'],
    ['置信度标注', 'extracted / inferred / unverified / conflict'],
    ['人工兜底', '门禁命中一律转人工'],
  ];
  const gw = (CW - 3 * 12) / gov.length;
  gov.forEach(([t, s], i) => {
    parts.push(box(L + i * (gw + 12), y + 28, gw, 54, t, s, { fill: '#fdf2f4', stroke: '#f3cdd6' }));
  });

  // 纵向箭头
  const cx = L + CW / 2;
  parts.push(arrow(cx, 172, cx, 222, 'arrowB'));
  parts.push(arrow(cx, 286, cx, 346, 'arrowB'));
  parts.push(arrow(cx - 200, 378, cx - 200, 464, 'arrow'));
  parts.push(arrow(cx + 200, 378, cx + 200, 464, 'arrow'));

  // 闭环注释
  parts.push(`<path class="arrow" d="M ${R - 10} 320 C ${W - 14} 390, ${W - 14} 470, ${R - 10} 596" marker-end="url(#ar)"/>`);
  parts.push(`<text class="st" x="${W - 96}" y="470">质量反馈</text>`);

  // 说明
  parts.push(`<text class="st" x="${L}" y="${H - 26}">流程：素材进入 → 自动化判定去向 → 需要时人工确认 → 编译为页面 → 校验后发布；检索与问答只读取，不修改库。</text>`);
  return svg(W, H, parts.join('\n'));
}

// ───────────────────────── 技术架构图 ─────────────────────────
function technical() {
  const W = 1240, H = 860;
  const L = 40, R = W - 40, CW = R - L;
  const p = [];
  p.push(`<text class="title" x="${L}" y="46">Jwiki 技术架构</text>`);
  p.push(`<text class="sub" x="${L}" y="68">纯文件存储 · 零依赖运行时 · 三种接入方式</text>`);

  // 调用方
  let y = 90;
  p.push(bandLabel(L, y + 14, '调用方', '①'));
  const callers = [
    ['Agent / LLM', '经 MCP 工具调用'],
    ['平台后端', '经 HTTP 接口调用'],
    ['运维 / 人工', '经命令行调用'],
  ];
  const cw2 = (CW - 2 * 16) / 3;
  callers.forEach(([t, s], i) => p.push(box(L + i * (cw2 + 16), y + 24, cw2, 56, t, s, { fill: '#f6f8fb' })));

  // 接入层
  y = 196;
  p.push(bandLabel(L, y + 14, '接入层', '②'));
  const access = [
    ['MCP Server', 'stdio · JSON-RPC · 10 个工具'],
    ['HTTP Server', '8 个端点 · 可选令牌校验'],
    ['CLI', '12 个命令 · 可脚本化'],
  ];
  access.forEach(([t, s], i) => p.push(box(L + i * (cw2 + 16), y + 24, cw2, 58, t, s, { fill: '#f0f6ff', stroke: '#c9dcff' })));

  // 编排层
  y = 300;
  p.push(bandLabel(L, y + 14, '编排层', '③'));
  const orch = ['命令调度', '写锁与重试', '队列与状态', '日志与审计', '配置加载'];
  const ow = (CW - 4 * 12) / orch.length;
  orch.forEach((t, i) => p.push(box(L + i * (ow + 12), y + 24, ow, 48, t, null, { fill: '#f7f4ff', stroke: '#ded3f7' })));

  // 核心引擎
  y = 396;
  p.push(bandLabel(L, y + 14, '核心引擎', '④'));
  const engines = [
    ['采集器', '归一化 · 去重 · 分级'],
    ['打分路由', 'M / Δ / C · 门禁'],
    ['形态识别', '语言指纹 · 簇投票'],
    ['检索', '分词 · IDF · 加权'],
    ['校验', '引用逐字 · 结构'],
    ['导出', '文档站 HTML'],
  ];
  const ew = (CW - 5 * 10) / engines.length;
  engines.forEach(([t, s], i) => p.push(box(L + i * (ew + 10), y + 24, ew, 60, t, s, { fill: '#eefaf3', stroke: '#c6e8d5' })));

  // 存储层
  y = 504;
  p.push(bandLabel(L, y + 14, '存储层（文件系统）', '⑤'));
  const stores = [
    ['corpus.json', '域与骨架配置'],
    ['manifest.json', '素材清单'],
    ['raw/', '不可变素材'],
    ['wiki/', '编译页面'],
    ['review/', '队列与审计'],
    ['.jwiki.lock', '写锁'],
  ];
  const sw = (CW - 5 * 10) / stores.length;
  stores.forEach(([t, s], i) => p.push(box(L + i * (sw + 10), y + 24, sw, 52, t, s, { fill: '#fffdf2', stroke: '#efe2b3' })));

  // 运行环境
  y = 604;
  p.push(bandLabel(L, y + 14, '运行环境', '⑥'));
  const env = ['Node ≥ 18', '零第三方依赖', '单机文件系统', '可容器化部署'];
  const vw = (CW - 3 * 12) / env.length;
  env.forEach((t, i) => p.push(box(L + i * (vw + 12), y + 24, vw, 44, t, null, { fill: '#f6f8fb' })));

  // 纵向箭头
  const cx = L + CW / 2;
  p.push(arrow(cx, 172, cx, 220, 'arrowB'));
  p.push(arrow(cx, 278, cx, 324, 'arrowB'));
  p.push(arrow(cx, 376, cx, 420, 'arrowB'));
  p.push(arrow(cx, 482, cx, 528, 'arrowB'));
  p.push(arrow(cx, 580, cx, 628, 'arrow'));

  // 侧注：读写分流
  p.push(`<text class="st" x="${R - 210}" y="${506 - 22}">写：采集 / 并入 / 审核（持锁）</text>`);
  p.push(`<text class="st" x="${R - 210}" y="${506 + 8}">读：检索 / 校验 / 导出（不持锁）</text>`);

  p.push(`<text class="st" x="${L}" y="${H - 26}">层间只依赖下一层；核心引擎不直接访问接入层，保证 CLI / MCP / HTTP 行为一致。</text>`);
  return svg(W, H, p.join('\n'));
}

const b = path.join(outDir, '架构-业务.svg');
const t = path.join(outDir, '架构-技术.svg');
fs.writeFileSync(b, business(), 'utf8');
const html = [
  '<!doctype html><meta charset="utf-8"><title>Jwiki 架构图</title>',
  '<style>body{font:14px/1.7 -apple-system,"Microsoft YaHei",sans-serif;margin:24px;background:#f7f8fa}',
  'h2{font-size:16px;margin:28px 0 8px}',
  'img{width:100%;max-width:1240px;background:#fff;border:1px solid #e5e6eb;border-radius:10px}</style>',
  '<h2>业务架构</h2><img src="架构-业务.svg">',
  '<h2>技术架构</h2><img src="架构-技术.svg">',
].join('\n');
fs.writeFileSync(path.join(outDir, '架构图.html'), html, 'utf8');
console.log('已生成：' + path.join(outDir, '架构图.html'));
fs.writeFileSync(t, technical(), 'utf8');
console.log(`已生成：${b}`);
console.log(`已生成：${t}`);
