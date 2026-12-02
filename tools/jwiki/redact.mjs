#!/usr/bin/env node
/**
 * redact.mjs —— 敏感信息的「可逆脱敏」
 *
 * 设计目标
 *   1. 平时看页面/检索结果，密码、内网地址是打码的；
 *   2. 需要时能凭权限把原文还原（内部排障要用真实 IP / 口令）；
 *   3. 脱敏是「成对」的：页面正文与素材原文一起改，否则 verify 的「」逐字校验会全线失败。
 *
 * 用法
 *   node redact.mjs scan   <库> [--json]                    只读扫描，列出敏感命中
 *   node redact.mjs apply  <库> [--kinds password,ip,account,entity] [--encrypt]
 *                                                            执行脱敏（改写 raw/ 与 wiki/，写映射表）
 *   node redact.mjs reveal <库> [--all | --page <相对路径>] [--key <密钥>]
 *                                                            还原（默认从 review/.redact-key 读密钥）
 *   node redact.mjs status <库>                             查看脱敏状态与映射表规模
 *
 * 映射表
 *   review/.redact-map.json         明文映射（默认）
 *   review/.redact-map.json.enc     加密映射（--encrypt 时生成，AES-256-GCM）
 *   review/.redact-key              密钥文件（0600，gitignore）
 *
 * 安全边界
 *   映射表 = 原始敏感值，**不要提交仓库**；sync-to-repo 已排除 review/ 下全部文件。
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const die = (m) => { console.error(`错误：${m}`); process.exit(2); };
const readJSON = (p, fb) => (fs.existsSync(p) ? JSON.parse(fs.readFileSync(p, 'utf8')) : fb);
const writeJSON = (p, o) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, JSON.stringify(o, null, 2) + '\n', 'utf8'); };
const writeText = (p, s) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, s, 'utf8'); };

function walk(d, out = []) {
  if (!fs.existsSync(d)) return out;
  for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    const p = path.join(d, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (e.name.endsWith('.md')) out.push(p);
  }
  return out;
}

// ---- 敏感模式（与敏感信息清单 Excel 保持一致，便于对账）----
const RULES = {
  password: {
    label: '密码',
    re: /(?:密码|口令|password|passwd|pwd)\s*[:：=]\s*([^\s,;，；\]\)】」"']{1,40})/gi,
    mask: (v) => (v && !/^[□\-*x]{1,6}$/i.test(v) ? '***' : v),
    empty: (v) => !v || /^[□\-*x]{1,6}$/i.test(v),
  },
  ip: {
    label: '内网地址',
    re: /\b(?:10\.\d{1,3}|172\.(?:1[6-9]|2\d|3[01])|192\.168)\.\d{1,3}\.\d{1,3}\b/g,
    mask: (v) => {
      const p = v.split('.');
      return `${p[0]}.${p[1]}.x.x`;   // 保留网段，方便判断是哪张网
    },
    empty: () => false,
  },
  account: {
    label: '账号',
    re: /(?:账号|用户名|username|账户)\s*[:：=]\s*([^\s,;，；\]\)】」"']{1,40})/gi,
    mask: () => '***',
    empty: (v) => !v || /^[□\-*]{1,6}$/.test(v),
  },
  entity: {
    label: '第三方实名',
    re: /[\u4e00-\u9fa5]{2,12}(?:有限公司|有限责任公司|股份有限公司)/g,
    mask: (v) => `${v.slice(0, 2)}**公司`,
    empty: () => false,
  },
};

const MAP_FILE = 'review/.redact-map.json';
const ENC_FILE = 'review/.redact-map.json.enc';
const KEY_FILE = 'review/.redact-key';

// ---- 扫描 ----
function scan(dir, kinds) {
  const cfg = readJSON(path.join(dir, 'corpus.json'), {});
  const sens = cfg.sensitive || {};
  const skipKinds = new Set(kinds.filter((k) => !RULES[k]));
  for (const k of skipKinds) console.error(`  忽略未知类型：${k}`);
  const useKinds = Object.keys(RULES).filter((k) => !kinds.length || kinds.includes(k));

  const files = [
    ...walk(path.join(dir, 'raw')).map((f) => ({ f, layer: 'raw' })),
    ...walk(path.join(dir, 'wiki')).map((f) => ({ f, layer: 'wiki' })),
  ];
  const hits = [];
  const seen = new Set();
  for (const { f, layer } of files) {
    const text = fs.readFileSync(f, 'utf8');
    const lines = text.split('\n');
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      for (const k of useKinds) {
        const R = RULES[k];
        R.re.lastIndex = 0;
        const m = [...line.matchAll(R.re)];
        for (const mt of m) {
          const val = mt[1] !== undefined ? mt[1] : mt[0];
          if (R.empty(val)) continue;
          const key = `${f}|${i}|${k}|${mt[0]}`;   // 按「文件+行」去重：同一段原文出现在素材和页面里必须都改
          if (seen.has(key)) continue;
          seen.add(key);
          hits.push({
            layer, kind: k, label: R.label,
            file: path.relative(dir, f).split(path.sep).join('/'),
            line: i + 1, raw: mt[0], value: val,
            context: line.trim().slice(0, 140),
          });
        }
      }
    }
  }
  return { files: files.length, hits, cfg };
}

// ---- 加解密 ----
function loadKey(dir, explicit) {
  if (explicit) return Buffer.from(explicit.padEnd(32, '0').slice(0, 32));
  const kf = path.join(dir, KEY_FILE);
  if (fs.existsSync(kf)) return Buffer.from(fs.readFileSync(kf, 'utf8').trim().padEnd(32, '0').slice(0, 32));
  return null;
}
function encryptMap(map, key) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', key, iv);
  const data = Buffer.concat([c.update(JSON.stringify(map), 'utf8'), c.final()]);
  return JSON.stringify({ v: 1, alg: 'aes-256-gcm', iv: iv.toString('base64'), tag: c.getAuthTag().toString('base64'), data: data.toString('base64') });
}
function decryptMap(blob, key) {
  const o = JSON.parse(blob);
  const d = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(o.iv, 'base64'));
  d.setAuthTag(Buffer.from(o.tag, 'base64'));
  return JSON.parse(Buffer.concat([d.update(Buffer.from(o.data, 'base64')), d.final()]).toString('utf8'));
}

// ---- apply ----
function cmdApply(dir, opt) {
  const kinds = opt.kinds ? String(opt.kinds).split(',').map((s) => s.trim()).filter(Boolean) : [];
  const { files, hits } = scan(dir, kinds);
  if (!hits.length) { console.log('未发现需要脱敏的内容'); return; }

  // 按「文件 + 行」聚合，保证一行内多处替换也能按顺序还原
  const byFile = new Map();
  for (const h of hits) {
    if (!byFile.has(h.file)) byFile.set(h.file, []);
    byFile.get(h.file).push(h);
  }

  const entries = [];
  let changedFiles = 0, replaced = 0;
  for (const [rel, list] of byFile) {
    const abs = path.join(dir, rel);
    const original = fs.readFileSync(abs, 'utf8');
    const lines = original.split('\n');
    const perLine = new Map();
    for (const h of list) {
      if (!perLine.has(h.line)) perLine.set(h.line, []);
      perLine.get(h.line).push(h);
    }
    let fileChanged = false;
    for (const [lineNo, hs] of perLine) {
      let line = lines[lineNo - 1];
      // 保护双链目标：[[页面名]] 里可能有 IP/公司名，页面名改了会断链，所以整段跳过替换
      const prot = [];
      line = line.replace(/\[\[[^\]]+\]\]/g, (m) => { prot.push(m); return `\u0000P${prot.length - 1}\u0000`; });
      // 同一行可能多种类型，按出现先后替换；mask 相同的按序还原
      for (const h of hs) {
        const R = RULES[h.kind];
        const mask = R.mask(h.value);
        if (mask === h.value) continue;              // 无需变（空字段）
        const before = line;
        line = line.split(h.raw).join(h.raw.replace(h.value, mask));
        if (line !== before) {
          replaced++;
          entries.push({
            file: rel, line: lineNo, kind: h.kind, label: h.label,
            original: h.value, mask, raw: h.raw,
          });
          fileChanged = true;
        }
      }
      if (prot.length) line = line.replace(/\u0000P(\d+)\u0000/g, (_, i) => prot[+i]);
      lines[lineNo - 1] = line;
    }
    if (fileChanged) { writeText(abs, lines.join('\n')); changedFiles++; }
  }

  const map = {
    version: 1, createdAt: new Date().toISOString(), corpus: path.resolve(dir),
    kinds: kinds.length ? kinds : Object.keys(RULES),
    entries,
  };
  const mapPath = path.join(dir, MAP_FILE);
  if (opt.encrypt) {
    const key = crypto.randomBytes(32);
    writeText(path.join(dir, KEY_FILE), key.toString('hex'));
    try { fs.chmodSync(path.join(dir, KEY_FILE), 0o600); } catch {}
    writeText(path.join(dir, ENC_FILE), encryptMap(map, key));
    try { fs.unlinkSync(mapPath); } catch {}
    console.log(`已写入加密映射：${ENC_FILE}（密钥 ${KEY_FILE}，勿提交仓库）`);
  } else {
    writeJSON(mapPath, map);
    console.log(`已写入映射表：${MAP_FILE}`);
  }
  console.log(`扫描 ${files} 个文件，改写 ${changedFiles} 个文件，替换 ${replaced} 处，记录 ${entries.length} 条可还原项`);
  console.log(`提示：页面与素材已同步改写，「」逐字校验仍可通过；要还原用 reveal。`);
}

// ---- reveal ----
function cmdReveal(dir, opt) {
  const key = loadKey(dir, opt.key);
  let map = null;
  const mp = path.join(dir, MAP_FILE);
  const ep = path.join(dir, ENC_FILE);
  if (fs.existsSync(mp)) map = readJSON(mp, null);
  else if (fs.existsSync(ep)) {
    if (!key) die('映射表是加密的，需要密钥：--key 或 review/.redact-key');
    try { map = decryptMap(fs.readFileSync(ep, 'utf8'), key); }
    catch { die('解密失败：密钥不对'); }
  }
  if (!map) die('找不到映射表（该库还没做过脱敏）');

  const targets = opt.all
    ? [...new Set(map.entries.map((e) => e.file))]
    : opt.page ? [String(opt.page)] : die('用法：reveal <库> --all 或 --page <相对路径>');

  let restored = 0, touched = 0;
  for (const rel of targets) {
    const abs = path.join(dir, rel);
    if (!fs.existsSync(abs)) { console.error(`  跳过（不存在）：${rel}`); continue; }
    const lines = fs.readFileSync(abs, 'utf8').split('\n');
    const entries = map.entries.filter((e) => e.file === rel).sort((a, b) => b.line - a.line);
    for (const en of entries) {
      const i = en.line - 1;
      if (i < 0 || i >= lines.length) continue;
      if (!lines[i].includes(en.mask)) continue;
      lines[i] = lines[i].replace(en.mask, en.original);
      restored++;
    }
    writeText(abs, lines.join('\n'));
    touched++;
  }
  console.log(`还原 ${touched} 个文件，${restored} 处`);
}

// ---- 主入口 ----
const [, , cmd, dirArg, ...rest] = process.argv;
if (!cmd || !dirArg) {
  console.error(`redact.mjs —— 敏感信息可逆脱敏

用法：
  node redact.mjs scan   <库> [--json]
  node redact.mjs apply  <库> [--kinds password,ip,account,entity] [--encrypt]
  node redact.mjs reveal <库> [--all | --page <相对路径>] [--key <密钥>]
  node redact.mjs status <库>`);
  process.exit(2);
}
const DIR = path.resolve(dirArg);
if (!fs.existsSync(path.join(DIR, 'corpus.json'))) die(`不是知识库：${DIR}`);
const opt = {};
for (let i = 0; i < rest.length; i++) {
  if (rest[i].startsWith('--')) {
    const k = rest[i].slice(2);
    opt[k] = rest[i + 1] && !rest[i + 1].startsWith('--') ? rest[++i] : true;
  }
}

if (cmd === 'scan') {
  const { files, hits } = scan(DIR, opt.kinds ? String(opt.kinds).split(',') : []);
  const byKind = {};
  const byFile = new Set();
  for (const h of hits) { byKind[h.label] = (byKind[h.label] || 0) + 1; byFile.add(h.file); }
  if (opt.json) {
    console.log(JSON.stringify({ files, hitFiles: byFile.size, hits: hits.length, byKind, detail: hits }, null, 2));
  } else {
    console.log(`扫描 ${files} 个文件，命中 ${hits.length} 处，涉及 ${byFile.size} 个文件`);
    for (const [k, v] of Object.entries(byKind)) console.log(`  ${k}: ${v}`);
    console.log('\n前 12 条：');
    for (const h of hits.slice(0, 12)) console.log(`  [${h.label}] ${h.file}:${h.line}  ${h.context.slice(0, 70)}`);
  }
} else if (cmd === 'apply') {
  cmdApply(DIR, opt);
} else if (cmd === 'reveal') {
  cmdReveal(DIR, opt);
} else if (cmd === 'status') {
  const mp = path.join(DIR, MAP_FILE);
  const ep = path.join(DIR, ENC_FILE);
  const cfg = readJSON(path.join(DIR, 'corpus.json'), {});
  console.log(`敏感策略：${cfg.sensitive?.mode || '(未配置)'}`);
  if (fs.existsSync(mp)) {
    const m = readJSON(mp, {});
    console.log(`映射表：明文，${m.entries?.length || 0} 条，创建于 ${m.createdAt}`);
  } else if (fs.existsSync(ep)) {
    console.log('映射表：加密（需密钥才能查看）');
  } else {
    console.log('映射表：无（未做过脱敏）');
  }
} else {
  die(`未知命令：${cmd}`);
}


