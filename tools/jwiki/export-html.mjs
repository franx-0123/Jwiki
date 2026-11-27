// 把整个库导出成单文件 HTML（带侧边栏、搜索、锚点），用于通读与评审格式。
// 零依赖：内置一个小型 Markdown 渲染器，只支持本库实际用到的语法。
// 用法: node export-html.mjs <corpusDir> [--out 路径]
import fs from 'node:fs';
import path from 'node:path';

const [, , dir, ...rest] = process.argv;
if (!dir) { console.error('用法: node export-html.mjs <corpusDir> [--out 文件]'); process.exit(2); }
const opt = {};
for (let i = 0; i < rest.length; i++) if (rest[i].startsWith('--')) opt[rest[i].slice(2)] = rest[i + 1] && !rest[i + 1].startsWith('--') ? rest[++i] : true;
const OUT = opt.out || path.join(dir, '全库-阅读版.html');

function walk(d, out = []) {
  if (!fs.existsSync(d)) return out;
  for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    const p = path.join(d, e.name);
    if (e.isDirectory()) walk(p, out); else if (e.name.endsWith('.md')) out.push(p);
  }
  return out;
}

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const slug = (s) => encodeURIComponent(String(s).replace(/\s+/g, '-')).replace(/%/g, '');

// ---------- 迷你 Markdown 渲染 ----------
function inline(s) {
  let t = esc(s);
  t = t.replace(/`([^`]+)`/g, (_, c) => `<code>${c}</code>`);
  t = t.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  t = t.replace(/\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g, (m, target, label) => {
    const text = label || target;
    return `<a class="wiki" href="#${slug(target)}" title="跳转到：${esc(target)}">${esc(text)}</a>`;
  });
  t = t.replace(/「([^」]+)」/g, '<span class="quote">「$1」</span>');
  return t;
}

function renderMarkdown(md) {
  const lines = md.split('\n');
  const out = [];
  let i = 0;
  let inFence = false;
  let fenceBuf = [];
  while (i < lines.length) {
    const line = lines[i];

    if (/^```/.test(line)) {
      if (!inFence) { inFence = true; fenceBuf = []; }
      else { out.push(`<pre><code>${esc(fenceBuf.join('\n'))}</code></pre>`); inFence = false; }
      i++; continue;
    }
    if (inFence) { fenceBuf.push(line); i++; continue; }

    if (/^\s*$/.test(line)) { i++; continue; }

    // 表格
    if (/^\|/.test(line) && /^\|[\s:|-]+\|?\s*$/.test(lines[i + 1] || '')) {
      const head = line.split('|').slice(1, -1).map((c) => c.trim());
      i += 2;
      const rows = [];
      while (i < lines.length && /^\|/.test(lines[i])) {
        rows.push(lines[i].split('|').slice(1, -1).map((c) => c.trim()));
        i++;
      }
      out.push(`<table><thead><tr>${head.map((h) => `<th>${inline(h)}</th>`).join('')}</tr></thead><tbody>${
        rows.map((r) => `<tr>${r.map((c) => `<td>${inline(c)}</td>`).join('')}</tr>`).join('')}</tbody></table>`);
      continue;
    }

    const h = line.match(/^(#{1,6})\s+(.*)$/);
    if (h) {
      const lv = h[1].length;
      const text = h[2].trim();
      out.push(`<h${lv} id="${slug(text)}">${inline(text)}</h${lv}>`);
      i++; continue;
    }

    if (/^>\s?/.test(line)) {
      const buf = [];
      while (i < lines.length && /^>\s?/.test(lines[i])) { buf.push(lines[i].replace(/^>\s?/, '')); i++; }
      out.push(`<blockquote>${inline(buf.join(' '))}</blockquote>`);
      continue;
    }

    if (/^[-*]\s+/.test(line)) {
      const buf = [];
      while (i < lines.length && /^[-*]\s+/.test(lines[i])) { buf.push(lines[i].replace(/^[-*]\s+/, '')); i++; }
      out.push(`<ul>${buf.map((b) => `<li>${inline(b)}</li>`).join('')}</ul>`);
      continue;
    }

    if (/^\d+[.、]\s+/.test(line)) {
      const buf = [];
      while (i < lines.length && /^\d+[.、]\s+/.test(lines[i])) { buf.push(lines[i].replace(/^\d+[.、]\s+/, '')); i++; }
      out.push(`<ol>${buf.map((b) => `<li>${inline(b)}</li>`).join('')}</ol>`);
      continue;
    }

    if (/^---+$/.test(line)) { out.push('<hr>'); i++; continue; }

    const buf = [];
    while (i < lines.length && !/^\s*$/.test(lines[i]) && !/^#{1,6}\s/.test(lines[i]) && !/^[-*]\s/.test(lines[i]) && !/^\d+[.、]\s/.test(lines[i]) && !/^```/.test(lines[i]) && !/^\|/.test(lines[i]) && !/^>/.test(lines[i])) {
      buf.push(lines[i]); i++;
    }
    if (buf.length) out.push(`<p>${inline(buf.join(' '))}</p>`);
  }
  if (inFence) out.push(`<pre><code>${esc(fenceBuf.join('\n'))}</code></pre>`);
  return out.join('\n');
}

// ---------- 收集页面 ----------
const wikiFiles = walk(path.join(dir, 'wiki')).sort();
const docs = [];
for (const f of wikiFiles) {
  const raw = fs.readFileSync(f, 'utf8');
  const m = raw.match(/^---\n([\s\S]*?)\n---\n?/);
  const fm = m ? m[1] : '';
  const body = m ? raw.slice(m[0].length) : raw;
  const get = (k) => (fm.match(new RegExp(`^${k}:\\s*(.+)$`, 'm')) || [])[1] || '';
  const title = get('title').replace(/^"|"$/g, '') || path.basename(f, '.md');
  const group = path.basename(path.dirname(f));
  docs.push({
    file: f, rel: path.relative(dir, f).split(path.sep).join('/'),
    name: path.basename(f, '.md'), title, group, body,
    type: get('type'), status: get('status'),
    lines: raw.split('\n').length,
    sources: (get('sources').match(/[A-Z]\d{3}/g) || []).length,
    keywords: get('keywords').replace(/^\[|\]$/g, ''),
    evidence: (body.match(/^- \*\*[A-Z]\d{3}\*\*｜/gm) || []).length,
    updated: get('updated'),
  });
}
docs.sort((a, b) => a.group.localeCompare(b.group, 'zh') || a.name.localeCompare(b.name, 'zh'));

const groups = [...new Set(docs.map((d) => d.group))];
const nav = groups.map((g) => {
  const items = docs.filter((d) => d.group === g);
  return `<div class="group"><div class="gtitle">${esc(g)} <span class="cnt">${items.length}</span></div>${
    items.map((d) => `<a class="item" href="#doc-${slug(d.name)}" data-name="${esc(d.name)} ${esc(d.title)}"><span>${esc(d.name)}</span><span class="meta">${d.lines}行·证${d.evidence}</span></a>`).join('')}</div>`;
}).join('\n');

const body = docs.map((d) => `
<section class="doc" id="doc-${slug(d.name)}">
  <div class="dochead">
    <h1>${esc(d.title)}</h1>
    <div class="tags">
      <span class="tag">${esc(d.group)}</span>
      <span class="tag">type: ${esc(d.type || '-')}</span>
      <span class="tag">${d.lines} 行</span>
      <span class="tag">sources: ${d.sources}</span>
      <span class="tag">证据: ${d.evidence}</span>
      <span class="tag path">${esc(d.rel)}</span>
    </div>
    <div class="kw">keywords: ${esc(d.keywords)}</div>
  </div>
  <article>${renderMarkdown(d.body)}</article>
</section>`).join('\n');

const html = `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8">
<title>Jwiki 全库阅读版 · ${esc(path.basename(dir))}</title>
<style>
:root{--fg:#1f2328;--muted:#6b7280;--line:#e5e7eb;--bg:#fff;--accent:#0b6e4f;--warn:#b45309;--quote:#f3f4f6}
*{box-sizing:border-box}
body{margin:0;font:15px/1.75 -apple-system,"Segoe UI","Microsoft YaHei",sans-serif;color:var(--fg);background:var(--bg)}
#wrap{display:flex;min-height:100vh}
aside{width:300px;flex:0 0 300px;border-right:1px solid var(--line);padding:16px 12px;position:sticky;top:0;height:100vh;overflow:auto;background:#fafafa}
aside h1{font-size:15px;margin:0 0 4px}
aside .sub{color:var(--muted);font-size:12px;margin-bottom:12px}
input#q{width:100%;padding:7px 9px;border:1px solid var(--line);border-radius:6px;margin-bottom:12px;font-size:13px}
.group{margin-bottom:14px}
.gtitle{font-size:12px;color:var(--muted);letter-spacing:.04em;margin:6px 0 4px;font-weight:600}
.cnt{background:#eef2f7;border-radius:8px;padding:0 6px;font-weight:400}
.item{display:flex;justify-content:space-between;gap:8px;padding:4px 6px;border-radius:5px;color:var(--fg);text-decoration:none;font-size:13px}
.item:hover{background:#eef6f1}
.item .meta{color:var(--muted);font-size:11px;white-space:nowrap}
main{flex:1;padding:24px 36px;max-width:980px}
.doc{padding-bottom:36px;margin-bottom:28px;border-bottom:1px dashed var(--line)}
.dochead{margin-bottom:10px}
.dochead h1{font-size:26px;margin:0 0 8px}
.tags{display:flex;flex-wrap:wrap;gap:6px;margin-bottom:6px}
.tag{background:#eef2f7;color:#374151;border-radius:5px;padding:1px 7px;font-size:11px}
.tag.path{background:transparent;color:var(--muted);font-family:ui-monospace,Consolas,monospace}
.kw{font-size:12px;color:var(--muted);font-family:ui-monospace,Consolas,monospace}
article h2{font-size:19px;margin:22px 0 8px;padding-bottom:4px;border-bottom:1px solid var(--line)}
article h3{font-size:16px;margin:16px 0 6px}
article p{margin:8px 0}
article ul,article ol{margin:8px 0 8px 22px;padding:0}
article li{margin:3px 0}
table{border-collapse:collapse;width:100%;margin:10px 0;font-size:13px}
th,td{border:1px solid var(--line);padding:5px 8px;text-align:left;vertical-align:top}
th{background:#f6f8fa}
code{background:#f3f4f6;padding:1px 4px;border-radius:4px;font-size:12.5px;font-family:ui-monospace,Consolas,monospace}
pre{background:#f6f8fa;padding:10px;border-radius:6px;overflow:auto}
pre code{background:none;padding:0}
blockquote{margin:10px 0;padding:8px 12px;background:var(--quote);border-left:3px solid var(--line);color:#374151}
a.wiki{color:var(--accent);text-decoration:none;border-bottom:1px dotted var(--accent)}
.quote{background:#fff7ed}
hr{border:none;border-top:1px solid var(--line);margin:18px 0}
.back{position:fixed;right:22px;bottom:22px;background:var(--accent);color:#fff;padding:8px 12px;border-radius:20px;text-decoration:none;font-size:12px;opacity:.85}
.hidden{display:none}
</style></head><body>
<div id="wrap">
<aside>
  <h1>${esc(path.basename(dir))}</h1>
  <div class="sub">${docs.length} 页 · ${docs.reduce((s, d) => s + d.sources, 0)} 处来源 · 生成于 ${new Date().toLocaleString('zh-CN')}</div>
  <input id="q" placeholder="筛选页面名 / 标题…">
  ${nav}
</aside>
<main>${body}</main>
</div>
<a class="back" href="#top">↑ 顶部</a>
<script>
const q=document.getElementById('q');
q.addEventListener('input',()=>{
  const v=q.value.trim().toLowerCase();
  document.querySelectorAll('aside .item').forEach(a=>{
    a.classList.toggle('hidden', v && !a.dataset.name.toLowerCase().includes(v));
  });
});
</script>
</body></html>`;

fs.writeFileSync(OUT, html, 'utf8');
console.log(`已生成：${OUT}`);
console.log(`页面 ${docs.length} 个，来源引用 ${docs.reduce((s, d) => s + d.sources, 0)} 处，证据行 ${docs.reduce((s, d) => s + d.evidence, 0)} 条`);
console.log(`大小：${(fs.statSync(OUT).size / 1024).toFixed(0)} KB`);
