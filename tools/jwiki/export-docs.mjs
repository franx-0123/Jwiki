// 云厂商文档 / 飞书知识库 风格的全库导出：
//   左：多级目录树（按域分组，可折叠）+ 搜索
//   中：面包屑 + 元信息条（更新时间/类型/来源数）+ 正文（callout / 步骤 / 参数表）
//   右：页内目录（scrollspy 高亮）
//   底：上一页 / 下一页
// 用法: node export-docs.mjs <corpusDir> [--out 路径]
import fs from 'node:fs';
import path from 'node:path';

const [, , dir, ...rest] = process.argv;
// 显示名优先用 corpus.json 的 name（目录名只是兜底），这样导出标题和库名一致
const KB_NAME = (() => {
  try { return JSON.parse(fs.readFileSync(path.join(dir, 'corpus.json'), 'utf8')).name || path.basename(path.resolve(dir)); }
  catch { return path.basename(path.resolve(dir)); }
})();
if (!dir) { console.error('用法: node export-docs.mjs <corpusDir> [--out 文件]'); process.exit(2); }
const opt = {};
for (let i = 0; i < rest.length; i++) if (rest[i].startsWith('--')) opt[rest[i].slice(2)] = rest[i + 1] && !rest[i + 1].startsWith('--') ? rest[++i] : true;
const OUT = opt.out || path.join(dir, '全库-文档版.html');

function walk(d, out = []) {
  if (!fs.existsSync(d)) return out;
  for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    const p = path.join(d, e.name);
    if (e.isDirectory()) walk(p, out); else if (e.name.endsWith('.md')) out.push(p);
  }
  return out;
}

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const anchorId = (s) => 'd-' + encodeURIComponent(String(s)).replace(/%/g, '_');

// ------------------------- Markdown 渲染 -------------------------
function inline(s) {
  let t = esc(s);
  t = t.replace(/`([^`]+)`/g, '<code>$1</code>');
  t = t.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  t = t.replace(/\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g, (m, target, label) =>
    `<a class="xlink" href="#doc-${anchorId(target)}" data-target="${esc(target)}">${esc(label || target)}</a>`);
  t = t.replace(/「([^」]+)」/g, '<span class="cite">「$1」</span>');
  t = t.replace(/(?<![`\w])`?extracted`?/g, '<span class="badge ext">extracted</span>');
  t = t.replace(/(?<![`\w])`?inferred`?/g, '<span class="badge inf">inferred</span>');
  t = t.replace(/(?<![`\w])`?unverified`?/g, '<span class="badge unv">unverified</span>');
  t = t.replace(/(?<![`\w])`?conflict`?/g, '<span class="badge cft">conflict</span>');
  return t;
}

const CALLOUT = { NOTE: ['note', '说明'], TIP: ['tip', '提示'], IMPORTANT: ['imp', '重要'], WARNING: ['warn', '注意'], CAUTION: ['warn', '警告'] };

function render(md, pageName) {
  const lines = md.split('\n');
  const out = [];
  const toc = [];
  let i = 0, inFence = false, fenceBuf = [];

  while (i < lines.length) {
    const line = lines[i];

    if (/^```/.test(line)) {
      if (!inFence) { inFence = true; fenceBuf = []; }
      else { out.push(`<pre class="code"><code>${esc(fenceBuf.join('\n'))}</code></pre>`); inFence = false; }
      i++; continue;
    }
    if (inFence) { fenceBuf.push(line); i++; continue; }
    if (/^\s*$/.test(line)) { i++; continue; }

    // callout: > [!warning] 标题 / 后续 > 内容
    const co = line.match(/^>\s*\[!(\w+)\]\s*(.*)$/);
    if (co) {
      const kind = CALLOUT[co[1].toUpperCase()] || ['note', co[1]];
      const title = co[2].trim() || kind[1];
      i++;
      const buf = [];
      while (i < lines.length && /^>\s?/.test(lines[i])) { buf.push(lines[i].replace(/^>\s?/, '')); i++; }
      out.push(`<div class="callout ${kind[0]}"><div class="co-title">${esc(title)}</div><div class="co-body">${
        buf.map((b) => (/^[-*]\s+/.test(b) ? inline(b.replace(/^[-*]\s+/, '• ')) : inline(b))).join('<br>')}</div></div>`);
      continue;
    }

    // 表格
    if (/^\|/.test(line) && /^\|[\s:|-]+\|?\s*$/.test(lines[i + 1] || '')) {
      const head = line.split('|').slice(1, -1).map((c) => c.trim());
      i += 2;
      const rows = [];
      while (i < lines.length && /^\|/.test(lines[i])) { rows.push(lines[i].split('|').slice(1, -1).map((c) => c.trim())); i++; }
      out.push(`<div class="table-wrap"><table><thead><tr>${head.map((h) => `<th>${inline(h)}</th>`).join('')}</tr></thead><tbody>${
        rows.map((r) => `<tr>${r.map((c) => `<td>${inline(c)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`);
      continue;
    }

    const h = line.match(/^(#{1,6})\s+(.*)$/);
    if (h) {
      const lv = h[1].length, text = h[2].trim();
      if (lv === 1) { i++; continue; }   // 页面标题已由 .pagetitle 呈现，正文不再重复 H1
      if (lv <= 3) toc.push({ lv, text, id: anchorId(`${pageName}:${text}`) });
      out.push(`<h${lv} id="${anchorId(`${pageName}:${text}`)}">${inline(text)}</h${lv}>`);
      i++; continue;
    }

    if (/^>\s?/.test(line)) {
      const buf = [];
      while (i < lines.length && /^>\s?/.test(lines[i])) { buf.push(lines[i].replace(/^>\s?/, '')); i++; }
      out.push(`<blockquote>${inline(buf.join(' '))}</blockquote>`);
      continue;
    }

    // 有序步骤
    if (/^\d+[.、]\s+/.test(line)) {
      const buf = [];
      while (i < lines.length && /^\d+[.、]\s+/.test(lines[i])) { buf.push(lines[i].replace(/^\d+[.、]\s+/, '')); i++; }
      out.push(`<ol class="steps">${buf.map((b) => `<li>${inline(b)}</li>`).join('')}</ol>`);
      continue;
    }

    if (/^[-*]\s+/.test(line)) {
      const buf = [];
      while (i < lines.length && /^[-*]\s+/.test(lines[i])) { buf.push(lines[i].replace(/^[-*]\s+/, '')); i++; }
      out.push(`<ul class="bullets">${buf.map((b) => `<li>${inline(b)}</li>`).join('')}</ul>`);
      continue;
    }

    if (/^---+$/.test(line)) { out.push('<hr>'); i++; continue; }

    const buf = [];
    while (i < lines.length && !/^\s*$/.test(lines[i]) && !/^#{1,6}\s/.test(lines[i]) && !/^[-*]\s/.test(lines[i])
      && !/^\d+[.、]\s/.test(lines[i]) && !/^```/.test(lines[i]) && !/^\|/.test(lines[i]) && !/^>/.test(lines[i])) {
      buf.push(lines[i]); i++;
    }
    if (buf.length) out.push(`<p>${inline(buf.join(' '))}</p>`);
    // 兜底：无法归类的行（例如孤立表格行、仅含 | 的行）也必须消费掉，否则 i 不前进会死循环
    else { out.push(`<p>${inline(line)}</p>`); i++; }
  }
  if (inFence) out.push(`<pre class="code"><code>${esc(fenceBuf.join('\n'))}</code></pre>`);
  return { html: out.join('\n'), toc };
}

// ------------------------- 读取页面 -------------------------
// 排除：证据暂存页（未整合素材，不参与检索）与下划线开头的私有索引页
const skipped = [];
const docs = walk(path.join(dir, 'wiki')).filter((f) => {
  const b = path.basename(f, '.md');
  if (b.includes('·待整合素材') || b.startsWith('_')) { skipped.push(b); return false; }
  return true;
}).map((f) => {
  const raw = fs.readFileSync(f, 'utf8');
  const m = raw.match(/^---\n([\s\S]*?)\n---\n?/);
  const fm = m ? m[1] : '';
  const body = m ? raw.slice(m[0].length) : raw;
  const get = (k) => (fm.match(new RegExp(`^${k}:\\s*(.+)$`, 'm')) || [])[1] || '';
  const title = get('title').replace(/^"|"$/g, '') || path.basename(f, '.md');
  const group = path.basename(path.dirname(f));
  const sources = (get('sources').match(/[A-Z]\d{3}/g) || []);
  return {
    name: path.basename(f, '.md'), title, group, body,
    type: get('type'), status: get('status'), updated: get('updated'),
    keywords: get('keywords').replace(/^\[|\]$/g, '').split(',').map((s) => s.trim()).filter(Boolean),
    sources, chars: body.replace(/\s/g, '').length,
  };
});
docs.sort((a, b) => a.group.localeCompare(b.group, 'zh') || a.name.localeCompare(b.name, 'zh'));

const byName = new Map(docs.map((d) => [d.name, d]));
const groups = [...new Set(docs.map((d) => d.group))];

const tree = groups.map((g) => {
  const items = docs.filter((d) => d.group === g);
  return `<div class="navgroup">
    <button class="navhead" data-g="${esc(g)}">${esc(g)}<span class="n">${items.length}</span></button>
    <div class="navitems">${items.map((d) => `<a class="navitem" href="#doc-${anchorId(d.name)}" data-key="${esc(d.name)} ${esc(d.title)} ${esc(d.keywords.join(' '))}">${esc(d.name)}</a>`).join('')}</div>
  </div>`;
}).join('\n');

const pages = docs.map((d, idx) => {
  const { html, toc } = render(d.body, d.name);
  const prev = docs[idx - 1], next = docs[idx + 1];
  const tocHtml = toc.filter((t) => t.lv === 2).map((t, k) => `<a href="#${t.id}" class="toclink${k === 0 ? ' active' : ''}">${esc(t.text)}</a>`).join('');
  return `<article class="page" id="doc-${anchorId(d.name)}" data-name="${esc(d.name)}" data-title="${esc(d.title)}">
    <div class="crumbs"><span>${esc(d.group)}</span><i>/</i><span class="cur">${esc(d.name)}</span></div>
    <h1 class="pagetitle">${esc(d.title)}</h1>
    <div class="metabar">
      <span class="mi">更新 ${esc(d.updated || '-')}</span>
      <span class="mi">${esc(d.type || '-')}</span>
      <span class="mi">${d.sources.length} 处来源</span>
      <span class="mi">${d.chars} 字</span>
      <span class="mi status-${esc(d.status || 'draft')}">${esc(d.status || 'draft')}</span>
    </div>
    <div class="kwrow">${d.keywords.map((k) => `<span class="kw">${esc(k)}</span>`).join('')}</div>
    <div class="content">${html}</div>
    <div class="pager">
      ${prev ? `<a class="pg prev" href="#doc-${anchorId(prev.name)}"><span>上一篇</span><b>${esc(prev.name)}</b></a>` : '<span></span>'}
      ${next ? `<a class="pg next" href="#doc-${anchorId(next.name)}"><span>下一篇</span><b>${esc(next.name)}</b></a>` : '<span></span>'}
    </div>
  </article>`;
}).join('\n');

const html = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
<title>${esc(KB_NAME)}</title>
<style>
:root{
  --fg:#1d2129;--sub:#4e5969;--muted:#86909c;--line:#e5e6eb;--bg:#fff;--bg-soft:#f7f8fa;
  --brand:#1664ff;--brand-soft:#eaf1ff;--warn:#ff7d00;--warn-soft:#fff7e8;--tip:#00b42a;--tip-soft:#e8ffea;
  --note:#1664ff;--note-soft:#eaf1ff;--imp:#722ed1;--imp-soft:#f5e8ff;
}
*{box-sizing:border-box}
html{scroll-behavior:smooth}
body{margin:0;font:14px/1.8 -apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif;color:var(--fg);background:var(--bg)}
header{position:sticky;top:0;z-index:30;height:56px;display:flex;align-items:center;gap:16px;padding:0 20px;background:#fff;border-bottom:1px solid var(--line)}
header .logo{font-weight:600;font-size:15px;white-space:nowrap}
header .logo span{color:var(--muted);font-weight:400;font-size:12px;margin-left:6px}
header .search{margin-left:auto;display:flex;align-items:center;gap:8px}
header input{width:280px;height:32px;border:1px solid var(--line);border-radius:6px;padding:0 10px;font-size:13px;outline:none}
header input:focus{border-color:var(--brand);box-shadow:0 0 0 3px var(--brand-soft)}
.layout{display:grid;grid-template-columns:250px minmax(0,1fr) 220px;min-height:calc(100vh - 56px);max-width:1500px;margin:0 auto}
nav{border-right:1px solid var(--line);padding:14px 8px 60px;position:sticky;top:56px;height:calc(100vh - 56px);overflow:auto}
.navgroup{margin-bottom:6px}
.navhead{width:100%;display:flex;justify-content:space-between;align-items:center;background:none;border:0;cursor:pointer;
  font-size:12.5px;color:var(--sub);font-weight:600;padding:6px 10px;border-radius:6px}
.navhead:hover{background:var(--bg-soft)}
.navhead .n{color:var(--muted);font-weight:400;font-size:11px}
.navitems{overflow:hidden}
.navitem{display:block;padding:5px 10px 5px 18px;color:var(--sub);text-decoration:none;font-size:13px;border-radius:6px;
  white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.navitem:hover{background:var(--bg-soft);color:var(--fg)}
.navitem.active{background:var(--brand-soft);color:var(--brand);font-weight:600}
main{padding:28px 40px 100px;min-width:0}
.crumbs{font-size:12.5px;color:var(--muted);margin-bottom:8px}
.crumbs span.cur{color:var(--sub)}
.crumbs i{font-style:normal;margin:0 6px;color:var(--line)}
.pagetitle{font-size:28px;line-height:1.35;margin:0 0 10px}
.metabar{display:flex;flex-wrap:wrap;gap:14px;padding:10px 0;border-bottom:1px solid var(--line);font-size:12.5px;color:var(--muted)}
.mi.status-reviewed{color:var(--tip)} .mi.status-draft{color:var(--warn)} .mi.status-stale{color:#f53f3f}
.kwrow{display:flex;flex-wrap:wrap;gap:6px;margin:12px 0 4px}
.kw{background:var(--bg-soft);color:var(--sub);border-radius:4px;padding:1px 8px;font-size:12px}
.content h2{font-size:20px;margin:34px 0 12px;padding-bottom:8px;border-bottom:1px solid var(--line)}
.content h3{font-size:16px;margin:22px 0 8px}
.content p{margin:10px 0}
.content ul,.content ol{margin:10px 0 10px 22px;padding:0}
.content li{margin:6px 0}
ol.steps{counter-reset:s;list-style:none;margin-left:0!important}
ol.steps>li{counter-increment:s;position:relative;padding-left:34px;margin:12px 0}
ol.steps>li:before{content:counter(s);position:absolute;left:0;top:1px;width:22px;height:22px;border-radius:50%;
  background:var(--brand);color:#fff;font-size:12px;font-weight:600;display:flex;align-items:center;justify-content:center}
.table-wrap{overflow:auto;margin:14px 0;border:1px solid var(--line);border-radius:8px}
table{border-collapse:collapse;width:100%;font-size:13px}
th,td{border-bottom:1px solid var(--line);padding:9px 12px;text-align:left;vertical-align:top}
th{background:var(--bg-soft);font-weight:600;white-space:nowrap}
tr:last-child td{border-bottom:0}
code{background:var(--bg-soft);border:1px solid var(--line);border-radius:4px;padding:0 4px;font-size:12.5px;
  font-family:ui-monospace,SFMono-Regular,Consolas,monospace}
pre.code{background:#f7f8fa;border:1px solid var(--line);border-radius:8px;padding:14px;overflow:auto}
pre.code code{background:none;border:0;padding:0}
.callout{border-left:3px solid var(--note);background:var(--note-soft);border-radius:6px;padding:12px 16px;margin:16px 0}
.callout .co-title{font-weight:600;font-size:13px;margin-bottom:4px}
.callout .co-body{font-size:13.5px;color:var(--sub)}
.callout.warn{border-color:var(--warn);background:var(--warn-soft)}
.callout.tip{border-color:var(--tip);background:var(--tip-soft)}
.callout.imp{border-color:var(--imp);background:var(--imp-soft)}
blockquote{margin:14px 0;padding:10px 14px;background:var(--bg-soft);border-left:3px solid var(--line);color:var(--sub);border-radius:4px}
.cite{background:#fff8e6;padding:0 2px;border-radius:3px}
.badge{display:inline-block;font-size:11px;padding:0 6px;border-radius:3px;margin:0 2px;vertical-align:1px;font-family:ui-monospace,monospace}
.badge.ext{background:#e8f7ef;color:#0e7a4a}
.badge.inf{background:#eaf1ff;color:#1664ff}
.badge.unv{background:#fff7e8;color:#b35900}
.badge.cft{background:#ffece8;color:#c33}
a.xlink{color:var(--brand);text-decoration:none;border-bottom:1px dashed var(--brand)}
a.xlink:hover{border-bottom-style:solid}
.pager{display:flex;justify-content:space-between;gap:16px;margin-top:56px;padding-top:20px;border-top:1px solid var(--line)}
.pg{flex:1;max-width:48%;border:1px solid var(--line);border-radius:8px;padding:10px 14px;text-decoration:none;color:var(--fg)}
.pg:hover{border-color:var(--brand)}
.pg span{display:block;font-size:12px;color:var(--muted)}
.pg b{font-size:13.5px}
.pg.next{text-align:right}
aside.toc{position:sticky;top:56px;height:calc(100vh - 56px);overflow:auto;padding:28px 16px;border-left:1px solid var(--line)}
aside.toc .t{font-size:12px;color:var(--muted);font-weight:600;margin-bottom:8px}
.toclink{display:block;font-size:12.5px;color:var(--sub);text-decoration:none;padding:4px 8px;border-left:2px solid transparent;border-radius:0 4px 4px 0}
.toclink:hover{color:var(--fg);background:var(--bg-soft)}
.toclink.active{color:var(--brand);border-left-color:var(--brand);background:var(--brand-soft);font-weight:600}
.page{display:none;padding-bottom:40px}
.page.active{display:block}
#readall{border:1px solid var(--line);background:#fff;border-radius:6px;height:32px;padding:0 12px;font-size:13px;cursor:pointer;color:var(--sub);white-space:nowrap}
#readall:hover{border-color:var(--brand);color:var(--brand)}
#readall.on{background:var(--brand);border-color:var(--brand);color:#fff}
/* 连续阅读：所有页面展开成一页，浏览器 Ctrl+F 可搜全库 */
body.readall .page{display:block}
body.readall .page:not(:first-child){margin-top:40px;padding-top:32px;border-top:1px solid var(--line)}
body.readall aside.toc{display:none}
body.readall .layout{grid-template-columns:250px minmax(0,1fr)}
body.readall .pager{display:none}
.page.filtered{display:none!important}
@media print{
  header,nav,aside.toc,.pager,#readall{display:none!important}
  .layout{grid-template-columns:1fr!important;max-width:none!important}
  .page{display:block!important;page-break-inside:auto}
  .page+.page{page-break-before:always;border-top:0!important}
  .metabar{border-bottom:1px solid #ccc}
}
@media (max-width:1200px){.layout{grid-template-columns:220px minmax(0,1fr)}aside.toc{display:none}}
@media (max-width:860px){.layout{grid-template-columns:1fr}nav{display:none}}
</style></head><body>
<header>
  <div class="logo">${esc(KB_NAME)}<span>${docs.length} 篇文档</span></div>
  <div class="search">
    <input id="q" placeholder="搜索标题 / 关键词 / 正文…">
    <button id="readall" title="连续阅读：所有页面展开成一页，Ctrl+F 可搜全库">连续阅读</button>
  </div>
</header>
<div class="layout">
  <nav>${tree}</nav>
  <main>${pages}</main>
  <aside class="toc"><div class="t">本页目录</div><div id="tocbox"></div></aside>
</div>
<script>
const pages=[...document.querySelectorAll('.page')];
const navitems=[...document.querySelectorAll('.navitem')];
// 正文纯文本缓存：用于全文搜索（标题/关键词/正文三者取并集）
const pageText=new Map(pages.map(p=>[p.dataset.name,((p.querySelector('.content')||{textContent:''}).textContent||'').toLowerCase()]));
const hitPage=(p,v)=>!v||p.dataset.name.toLowerCase().includes(v)||(p.dataset.title||'').toLowerCase().includes(v)||(pageText.get(p.dataset.name)||'').includes(v);
function show(name){
  pages.forEach(p=>p.classList.toggle('active', p.dataset.name===name));
  navitems.forEach(a=>a.classList.toggle('active', a.dataset.key.split(' ')[0]===name));
  const cur=pages.find(p=>p.dataset.name===name);
  if(cur){
    const hs=[...cur.querySelectorAll('h2')];
    document.getElementById('tocbox').innerHTML=hs.map((h,i)=>'<a class="toclink'+(i===0?' active':'')+'" href="#'+h.id+'">'+h.textContent+'</a>').join('');
    if(document.body.classList.contains('readall')) cur.scrollIntoView({block:'start'});
    else window.scrollTo({top:0});
  }
  location.hash='doc-'+hash(name);
}
function hash(s){return encodeURIComponent(s).replace(/%/g,'_')}
navitems.forEach(a=>a.addEventListener('click',e=>{e.preventDefault();show(a.dataset.key.split(' ')[0])}));
document.querySelectorAll('.xlink').forEach(a=>a.addEventListener('click',e=>{
  e.preventDefault();const t=a.dataset.target;
  if(pages.some(p=>p.dataset.name===t))show(t);else location.hash='#doc-'+hash(t);
}));
document.querySelectorAll('.navhead').forEach(b=>b.addEventListener('click',()=>{
  const box=b.nextElementSibling;box.style.display=box.style.display==='none'?'':'none';
}));
document.getElementById('q').addEventListener('input',e=>{
  const v=e.target.value.trim().toLowerCase();
  navitems.forEach(a=>{
    const p=pages.find(x=>x.dataset.name===a.dataset.key.split(' ')[0]);
    a.style.display=(!p||hitPage(p,v))?'':'none';
  });
  document.querySelectorAll('.navgroup').forEach(g=>{
    const any=[...g.querySelectorAll('.navitem')].some(a=>a.style.display!=='none');
    g.style.display=any?'':'none';
  });
  // 连续阅读模式下，同时过滤正文页面
  if(document.body.classList.contains('readall')){
    pages.forEach(p=>p.classList.toggle('filtered', !hitPage(p,v)));
  }
});
document.getElementById('readall').addEventListener('click',()=>{
  const on=!document.body.classList.contains('readall');
  document.body.classList.toggle('readall',on);
  const b=document.getElementById('readall');
  b.classList.toggle('on',on);
  b.textContent=on?'分页阅读':'连续阅读';
  if(on){
    document.getElementById('q').dispatchEvent(new Event('input'));
  }else{
    pages.forEach(p=>p.classList.remove('filtered'));
    const cur=pages.find(p=>p.classList.contains('active'))||pages[0];
    show(cur.dataset.name);
  }
});
const m=location.hash.match(/^#doc-(.+)$/);
show(m? (pages.find(p=>'doc-'+hash(p.dataset.name)===location.hash)?.dataset.name || pages[0].dataset.name) : pages[0].dataset.name);
// 支持 ?readall=1 直接进入连续阅读（便于分享/打印）
if(location.search.includes('readall')) document.getElementById('readall').click();
document.addEventListener('scroll',()=>{
  const cur=pages.find(p=>p.classList.contains('active'));if(!cur)return;
  const links=[...document.querySelectorAll('.toclink')];
  const hs=[...cur.querySelectorAll('h2')];
  let idx=0;hs.forEach((h,i)=>{if(h.getBoundingClientRect().top<120)idx=i});
  links.forEach((l,i)=>l.classList.toggle('active',i===idx));
},{passive:true});
</script></body></html>`;

fs.writeFileSync(OUT, html, 'utf8');
console.log(`已生成：${OUT}`);
console.log(`页面 ${docs.length} 篇 · ${groups.length} 个分组 · ${docs.reduce((s, d) => s + d.sources.length, 0)} 处来源`);
if (skipped.length) console.log(`已排除 ${skipped.length} 个非阅读页（暂存页 / 私有索引）`);
console.log(`大小：${(fs.statSync(OUT).size / 1024).toFixed(0)} KB`);

