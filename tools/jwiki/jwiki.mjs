#!/usr/bin/env node
/**
 * Jwiki CLI —— 碎片 → 知识库（raw/wiki/entities/maps）→ 检索 → 带引用回答
 *
 * 设计原则
 *   1. 工具只做确定性的事（落盘、去重、检索、打分、校验、排队）；写作与综合交给 agent/LLM。
 *   2. 领域无关：主题树、隐私模式、页面骨架、路由阈值全部来自 corpus.json。
 *   3. 单写者安全：add / review / apply 都在文件锁内执行，支持多进程并发。
 *
 * 命令
 *   init     <dir> [--name] [--profile general|health|business] [--sensitive-mode internal|public]
 *   adopt    <dir> --profile health [--dry-run]        接管已有库（不改原 manifest）
 *   add      <dir> <file|-> --title "…" [--tag] [--url] [--trust 0-20]
 *   classify <dir> <id> [--page 页名]                  给单条素材算置信度与去向
 *   plan     <dir> [--write-queue] [--limit N]         给所有未编译素材算去向
 *   review   <dir> list|approve|reject <id> [--page] [--reason]
 *   apply    <dir> <id> --to <页名>                     机械并入页面（加来源 + 证据块）
 *   query    <dir> "问题" [--k 8] [--include-private] [--raw-only]
 *   read     <dir> <名称>
 *   list     <dir> [--privacy …]
 *   status   <dir>
 *   verify   <dir>
 *   nebula   <dir> [--out 文件] [--name 名称] [--queries "a|b"]   导出星云检索可视化（单文件 HTML）
 */
import fs from 'node:fs';
import v8 from 'node:v8';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

// ---------------------------------------------------------------- 基础
const die = (m) => { console.error(`错误：${m}`); process.exit(2); };
const today = () => new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10);
const sha = (s) => crypto.createHash('sha256').update(s, 'utf8').digest('hex');
const readJSON = (p, fb) => (fs.existsSync(p) ? JSON.parse(fs.readFileSync(p, 'utf8')) : fb);
const writeJSON = (p, o) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, JSON.stringify(o, null, 2) + '\n', 'utf8'); };
const writeText = (p, s) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, s, 'utf8'); };
const rel = (root, p) => path.relative(root, p).split(path.sep).join('/');

function parseArgs(args) {
  const pos = []; const opt = {};
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a.startsWith('--')) {
      const k = a.slice(2); const v = args[i + 1];
      if (v === undefined || v.startsWith('--')) opt[k] = true; else { opt[k] = v; i++; }
    } else pos.push(a);
  }
  return { pos, opt };
}

function walk(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (e.name.toLowerCase().endsWith('.md')) out.push(p);
  }
  return out;
}

// ---------------------------------------------------------------- 并发锁
const LOCK_STALE_MS = 120_000;
const sleepSync = (ms) => { try { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); } catch { /* ignore */ } };

function withLock(dir, fn) {
  const lock = path.join(dir, '.jwiki.lock');
  const deadline = Date.now() + 15_000;
  for (;;) {
    try {
      fs.writeFileSync(lock, `${process.pid} ${new Date().toISOString()}`, { flag: 'wx' });
      break;
    } catch (e) {
      if (e.code !== 'EEXIST') throw e;
      // 陈旧锁：持有者崩溃或超时
      try {
        const st = fs.statSync(lock);
        if (Date.now() - st.mtimeMs > LOCK_STALE_MS) { fs.unlinkSync(lock); continue; }
      } catch { continue; }
      if (Date.now() > deadline) die('写入锁被占用超过 15 秒（可能是另一个进程正在写）。可删除 .jwiki.lock 后重试');
      sleepSync(120);
    }
  }
  try { return fn(); } finally { try { fs.unlinkSync(lock); } catch { /* ignore */ } }
}

// ---------------------------------------------------------------- 域配置
const PROFILES = {
  general: {
    name: '通用知识库', idPattern: 'S\\d{3}', idPrefix: 'S',
    domains: [{ key: '通用', dir: 'wiki/通用', keywords: [] }],
    privacy: {
      personal: ['我(的)?(家人|孩子|女儿|儿子|父母|太太|先生)', '本人', '我(自己)?的?(体重|体检|病历)'],
      thirdParty: ['客户', '患者', '当事人', '某公司', '某机构'],
      measure: ['\\d+(\\.\\d+)?\\s*(公斤|kg|斤|mmHg|mmol)', '\\d+\\s*岁'],
    },
    pageSections: ['一句话结论', '要点', '可操作', '争议与未证实', '交叉链接', '来源'],
    disclaimer: '本页内容来自素材整理，未经独立核实；涉及专业决策请以权威来源为准。',
  },
  health: {
    name: '健康知识库', idPattern: 'Q\\d{3}', idPrefix: 'Q',
    domains: [
      { key: '生理机制', dir: 'wiki/生理机制', keywords: ['细胞', '激素', '炎症', '菌群', '代谢', '神经', '节律'] },
      { key: '营养饮食', dir: 'wiki/营养饮食', keywords: ['营养', '蛋白', '脂肪', '维生', '纤维', '碳水'] },
      { key: '运动减脂', dir: 'wiki/运动减脂', keywords: ['运动', '减脂', '脂肪', '肌肉', '跑步'] },
      { key: '症状指标', dir: 'wiki/症状指标', keywords: ['血脂', '血糖', '尿酸', '血压', '指标', '斑块'] },
      { key: '中医干预', dir: 'wiki/中医干预', keywords: ['艾灸', '穴位', '经络', '体质', '热敷'] },
      { key: '皮肤头发', dir: 'wiki/皮肤头发', keywords: ['皮肤', '痘', '头发', '胶原', '脱发'] },
      { key: '备孕生殖', dir: 'wiki/备孕生殖', keywords: ['备孕', '着床', '试管', '内膜', '囊胚'] },
      { key: '商业团队', dir: 'wiki/商业团队', keywords: ['团队', '客户', '增员', '保险', '投保'] },
    ],
    privacy: {
      personal: ['我(的)?(太太|老婆|孩子|女儿|儿子|父母|妈妈|爸爸)', '我在帮', '我家'],
      thirdParty: ['客户', '一位女士', '有一位\\s*\\d+\\s*岁', '患者', '病人'],
      measure: ['\\d+(\\.\\d+)?\\s*(公斤|kg|斤|mmHg|mmol)', '\\d+\\s*岁\\s*(的)?\\s*(女性|男性|女士|先生)'],
    },
    pageSections: ['性质声明', '一句话结论', '机制', '可操作', '争议与未证实', '交叉链接', '来源'],
    disclaimer: '本页为科普整理，不是诊疗建议；用药与指标目标以医生和指南为准。',
  },
  business: {
    name: '商业知识库', idPattern: 'B\\d{3}', idPrefix: 'B',
    domains: [
      { key: '客户', dir: 'wiki/客户', keywords: ['客户', '沟通', '异议', '转介绍'] },
      { key: '团队', dir: 'wiki/团队', keywords: ['团队', '增员', '培训', '管理'] },
      { key: '行业', dir: 'wiki/行业', keywords: ['行业', '公司', '模式', '竞争', '调研'] },
    ],
    privacy: {
      personal: [],
      thirdParty: ['客户', '某公司', '对方(姓名|公司)', '创始人', '董事长'],
      measure: ['\\d+\\s*万元', '\\d+\\s*%', '\\d+\\s*人'],
    },
    pageSections: ['一句话结论', '拆解', '可操作', '争议与未证实', '交叉链接', '来源'],
    disclaimer: '本页为个人经验整理，不构成投资、法律或职业建议。',
  },
};

// 六类页面骨架：外层每项是一节，内层是该节的可接受名称（第一个为标准名）。
// 与领域无关；换领域通常只需改少数节名（如 metric 的「什么时候必须就医」）。
const DEFAULT_SKELETONS = {
  concept: [['概述'], ['关键结论', '一句话结论', '结论'], ['工作原理', '机制', '原理'],
    ['边界与例外', '边界', '例外', '争议与未证实'], ['常见误解', '误解', '误区'],
    ['相关文档', '交叉链接'], ['来源', '出处']],
  procedure: [['概述'], ['前提条件', '前提', '准备'], ['操作步骤', '步骤', '怎么做', '操作'],
    ['参数说明', '参数'], ['结果验证', '验证', '反应判读'], ['常见问题', '排错', 'FAQ'],
    ['相关文档', '交叉链接'], ['来源', '出处']],
  metric: [['概述'], ['参考范围与分级', '参考范围', '分级'], ['为什么会异常', '为什么', '机制'],
    ['怎么处理', '处理', '可操作'], ['什么时候必须就医', '必须就医', '就医', '什么时候必须停止'],
    ['常见问题', '排错'], ['相关文档', '交叉链接'], ['来源', '出处']],
  decision: [['概述'], ['判断条件', '条件'], ['选项对比', '对比', '方案'], ['推荐路径', '推荐', '结论'],
    ['反例与边界', '反例', '边界', '争议与未证实'], ['相关文档', '交叉链接'], ['来源', '出处']],
  index: [['用途', '怎么用', '说明'], ['索引表', '表格', '清单'], ['未收录', '待建', '待补'],
    ['相关文档', '交叉链接'], ['来源', '出处']],
  record: [['用途', '怎么用', '导读'], ['原文', '原文节选', '摘录'], ['与现代视角的对照', '对照'],
    ['疑点', '争议', '待核实'], ['相关文档', '交叉链接'], ['来源', '出处']],
};
// 骨架校验级别：off（老库默认，不动存量）| warn（新库默认）| error
const DEFAULT_SKELETON_LEVEL = 'warn';

// 三维阈值：M=归属匹配、Δ=信息增量、C=可信度（都是 0-1，不再是百分制）
const DEFAULT_ROUTING = {
  mFloor: 0.25,   // M < 此值且不构成簇 → 域外，直接归档
  mMerge: 0.35,   // M ≥ 此值视为"同域且有归属页"（标定：0.35 保住 93% 的已知正样本）
  dReuse: 0.15,   // Δ < 此值视为"重复内容"，只挂 sources 不重写
  dNew: 0.45,     // Δ ≥ 此值且簇够大 → 可自动新建维度
  dReview: 0.30,  // Δ ≥ 此值但归属不明 → 人工
  cMin: 0.35,     // C < 此值视为来源/结构过弱 → 人工
  minCluster: 3,  // 自动新建要求同主题未编译素材 ≥ 该数
  trustDefault: 0.5, // 未标注来源时的可信度基数（0-1）
};

function loadCorpus(dir) {
  const p = path.join(dir, 'corpus.json');
  if (!fs.existsSync(p)) die(`不是知识库目录（缺 corpus.json）：${dir}\n先 init 或 adopt`);
  const cfg = readJSON(p);
  cfg.root = dir;
  cfg._manifestPath = path.join(dir, cfg.manifestFile || 'manifest.json');
  cfg.routing = { ...DEFAULT_ROUTING, ...(cfg.routing || {}) };
  return cfg;
}

// ---------------------------------------------------------------- 分词与相似度
function tokenize(s) {
  const out = new Set();
  for (const w of String(s).split(/[\s，。、；：？！,.;:?!（）()\[\]{}"'“”‘’「」<>《》/\\|—–\-]+/)) {
    if (!w) continue;
    if (/[\u4e00-\u9fa5]/.test(w)) {
      if (w.length <= 4) out.add(w);
      for (let i = 0; i + 2 <= w.length; i++) out.add(w.slice(i, i + 2));
    } else if (w.length >= 2) out.add(w.toLowerCase());
  }
  return out;
}

function jaccard(a, b) {
  if (!a.size || !b.size) return 0;
  let inter = 0;
  for (const x of a) if (b.has(x)) inter++;
  return inter / (a.size + b.size - inter);
}

// 覆盖率：素材的词有多少比例已经出现在目标里（比 Jaccard 更适合"小素材 vs 大页面"）
function coverage(mat, target) {
  if (!mat.size) return 0;
  let inter = 0;
  for (const x of mat) if (target.has(x)) inter++;
  return inter / mat.size;
}

// IDF 加权覆盖：只算"有区分度"的词，避免通用二元组把覆盖率稀释
function weightedCoverage(mat, target, idf) {
  if (!mat.size) return 0;
  let tot = 0; let hit = 0;
  for (const x of mat) {
    const w = idf.get(x) ?? 1;
    tot += w;
    if (target.has(x)) hit += w;
  }
  return tot ? hit / tot : 0;
}

// ---------------------------------------------------------------- init

// 生成完整版 AGENTS.md：把「页面长什么样」的约定固化成程序产物，而不是靠某个库里手工维护。
function renderAgentsMd(cfg, dirName = '') {
  const id = cfg.idPrefix;
  const sec = cfg.pageSections;
  const sk = Object.entries(cfg.pageSkeletons || {})
    .map(([k, arr]) => `| \`${k}\` | ${arr.map((s) => s[0]).join(' · ')} |`).join('\n');
  return `# AGENTS.md —— 本知识库的约定（给任何进入本目录的 AI 代理看）

这是一个 **LLM Wiki 型知识库**：\`raw/\` 是不可变原文，\`wiki/\` 是由模型编译、由人审核的知识页。任何代理在本目录里工作，先读这一页。

## 目录结构

\`\`\`text
${dirName || '<知识库>'}/
├── purpose.md      # 为什么建这个库、给谁看
├── index.md        # 全局目录（唯一入口）
├── log.md          # 操作日志（只追加，不删改历史）
├── manifest.json   # 素材清单（脚本产物，勿手改）
├── raw/            # 不可变原文，按日期分目录
│   └── YYYY-MM-DD/${id}nnn 标题.md
├── wiki/           # 编译页，按领域分目录
│   └── <域>/
├── entities/       # 实体页：概念 / 指标 / 公司 / 法规
└── maps/           # 主题地图（MOC）：领域总图
\`\`\`

## 三层不可越界

| 层 | 谁改 | 规则 |
| --- | --- | --- |
| \`raw/\` | **没人改** | 逐字保留原始素材。要修正、要打脸，写进 \`wiki/\`，不要动 raw |
| \`wiki/\` \`entities/\` \`maps/\` | 模型起草，人审核 | 每条结论必须挂 \`${id}nnn\` 来源 |
| \`index.md\` \`log.md\` | 模型维护 | index 是目录；log 只追加 |

## 页面 frontmatter（必填）

普通页（wiki/）：

\`\`\`yaml
---
title: <页面标题>            # 用主题词，不用问句
type: concept                 # concept | procedure | metric | decision | index | record
status: draft                 # draft | reviewed | stale
topics: [<域名>]              # 与 index 分区一致
sources: ["${id}001", "${id}002"]   # 必须是 raw 里存在、且 privacy=public 的编号
confidence: mixed             # extracted | inferred | mixed | unverified
updated: YYYY-MM-DD           # 人工审校时间
---
\`\`\`

导航页（\`maps/\`、\`entities/\`，\`type: map\` 或 \`type: index\`）只写 title/type/topics/status/updated，**不写 \`sources\` 与 \`confidence\`**——它只做链接跳转、不下新结论。一旦导航页里出现「」逐字引用或 \`（${id}nnn）\` 标注，它就变成普通页，必须补来源清单。

## 正文骨架

\`\`\`markdown
# 标题

> 一句话：<这是什么、为什么重要>　适用：<场景>　更新：<日期>

> [!warning] 性质声明        ← 医疗/投资类页面必写
> 科普整理，非诊疗建议…

${sec.map((s) => `## ${s}`).join('\n')}
\`\`\`

六类形态各自的完整骨架（节名允许右侧别名，校验按此判断）：

| type | 小节（标准名 · 允许的别名） |
| --- | --- |
${sk}

形态由**内容性质**决定，不由来源或领域决定；判不准时回退到最通用的 \`concept\` 并人工确认一次。

## 六条写作铁律

1. **溯源到编号**：每个结论后面标 \`（${id}nnn）\`；\`## 来源\` 列全页引用过的编号，带日期与原始标题。
2. **置信度四档标注**（行内用反引号）：
   - \`extracted\` —— 原文直接说了，且没做加工
   - \`inferred\` —— 从多段原文推断出来
   - \`unverified\` —— 原文说了但可能不准，需外部核实
   - \`conflict\` —— 原文之间互相矛盾，**必须两说并列**，不许悄悄合并
3. **隐私红线**：\`privacy != public\` 的条目**不得作为页面来源**，也不得把其中的个体信息写进页面。需要指向时只写"见 raw/…（含个人场景，未引用）"。
4. **原文不可变**：不得编辑 \`raw/\` 下任何文件；不得改写引用原话。引用用「」，一字不改。
5. **敢写"不知道"**：没有依据的部分写 \`待核实\`，不要用通顺的话把空白填满。
6. **冲突显式化**：同一主题前后说法不一致时，两段并列并标 \`conflict\`，写清哪段更可能是现行说法、为什么。

## 命名

- 页面名用**主题词**，不用问句：\`HPA轴与皮质醇节律\`（✓）／\`皮质醇高怎么办\`（✗）
- 文件名禁用 \`\\ / : * ? " < > | # [ ] %\`；中文可用
- 一页一个主题。行数规则：**超过 300 行必须拆分**；200–300 行要在页内写一句为什么不分

## 数据缺陷

清单里某条若带 \`damaged: true\`，说明**源文件本身已损坏**，不是本库处理所致。这类条目：

- 只允许引用其中**真实可读的片段**，并在页面里显式声明该条损坏、可读内容不完整
- 不得据残缺部分推断"原文大概说了什么"
- 如需完整原文，只能从原始来源重新导出

## 链接

- 用双链：\`[[页面名]]\`；指向原文用 \`[[${id}nnn 标题]]\` 或路径
- 指向尚未创建的页面，先写 \`待建：\\\`页名\\\`\`，不要留死链

## 校验（每次批量编译后跑）

\`\`\`powershell
node jwiki.mjs verify <库目录>          # 0 error 才可发布
node selftest.mjs <库目录> --quick      # 校验 + 检索回归 + 回答协议
\`\`\`

检查项：frontmatter 必填、来源存在且 public、引用逐字、断链、超长页、**按 type 的骨架缺节**（\`corpus.json\` 的 \`skeletonLevel\` 控制：\`off\` / \`warn\` / \`error\`）。

## 免责

${cfg.disclaimer}
`;
}

// 敏感信息的默认识别规则（init 时写入 corpus.sensitive，redact/verify 共用同一套语义）
const DEFAULT_SENSITIVE_PATTERNS = ['password', 'ip', 'account', 'entity'];
const DEFAULT_SENSITIVE_MODE = 'internal';

function cmdInit(args) {
  const { pos, opt } = parseArgs(args);
  const dir = pos[0] || die('需要目录：init <dir>');
  const key = opt.profile || 'general';
  const profile = PROFILES[key] || die(`未知 profile：${key}`);
  if (fs.existsSync(path.join(dir, 'corpus.json'))) die(`已是知识库：${dir}`);

  const cfg = {
    name: opt.name || profile.name, profile: key, version: 1,
    idPattern: profile.idPattern, idPrefix: profile.idPrefix,
    domains: profile.domains, privacy: profile.privacy,
    pageSections: profile.pageSections, disclaimer: profile.disclaimer,
    pageSkeletons: DEFAULT_SKELETONS, skeletonLevel: DEFAULT_SKELETON_LEVEL,
    // 敏感信息策略：internal = 内网自用，账号/实名/IP 照常显示；public = 对外，编译时打码且可还原
    sensitive: {
      mode: ['internal', 'public'].includes(opt['sensitive-mode']) ? opt['sensitive-mode'] : DEFAULT_SENSITIVE_MODE,
      patterns: DEFAULT_SENSITIVE_PATTERNS,
      keepOriginal: true,          // 打码时写 review/.redact-map.json，保留可还原能力
    },
    routing: DEFAULT_ROUTING, createdAt: new Date().toISOString(),
  };
  writeJSON(path.join(dir, 'corpus.json'), cfg);
  writeJSON(path.join(dir, 'manifest.json'), { version: 1, items: [] });
  for (const d of ['raw', 'wiki', 'entities', 'maps', 'review']) fs.mkdirSync(path.join(dir, d), { recursive: true });

  writeText(path.join(dir, 'purpose.md'), `# purpose.md\n\n## 一句话\n\n把零散素材（${cfg.name}）编译成可按主题检索、每条结论都能追回来源的知识库。\n\n## 读者\n\n<!-- 只有自己 / 团队 / 对外问答 -->\n\n## 边界\n\n- ${cfg.disclaimer}\n`);

  writeText(path.join(dir, 'AGENTS.md'), renderAgentsMd(cfg, path.basename(dir)));

  writeText(path.join(dir, 'index.md'), `# ${cfg.name} · 总目录\n\n| 指标 | 数量 |\n| --- | --- |\n| 素材 | 0 |\n| 页面 | 0 |\n| 待审 | 0 |\n\n## 已完成页面\n\n## 待编译素材\n`);
  writeText(path.join(dir, 'log.md'), `# log.md —— 操作日志（只追加）\n\n## ${today()} · 初始化\n\n- profile: ${key}\n- 目录：raw / wiki / review / entities / maps\n`);
  writeJSON(path.join(dir, 'review', 'queue.json'), { updatedAt: null, items: [] });
  console.log(`已初始化：${dir}（profile=${key}）`);
}

// ---------------------------------------------------------------- adopt
function cmdAdopt(args) {
  const { pos, opt } = parseArgs(args);
  const dir = pos[0] || die('需要目录：adopt <dir>');
  const key = opt.profile || 'health';
  const profile = PROFILES[key] || die(`未知 profile：${key}`);
  const dry = Boolean(opt['dry-run']);
  const legacyPath = path.join(dir, 'manifest.json');
  if (!fs.existsSync(legacyPath)) die(`找不到原 manifest：${legacyPath}`);
  const legacy = readJSON(legacyPath, { items: [] });
  const items = legacy.items || [];
  if (!items.length) die('原 manifest 没有 items');

  const out = []; const problems = [];
  for (const it of items) {
    const id = it.id || it.q;
    if (!id) { problems.push('某条缺 id/q'); continue; }
    const file = it.file || it.path;
    if (!file) { problems.push(`${id} 缺 file/path`); continue; }
    let hash = it.hash;
    if (!hash) {
      const abs = path.join(dir, file);
      hash = fs.existsSync(abs) ? sha(fs.readFileSync(abs, 'utf8')) : null;
      if (!hash) problems.push(`${id} 文件不存在：${file}`);
    }
    out.push({
      id, title: it.title || id, added: it.added || it.date || null, file,
      hash: (hash || '').slice(0, 16),
      domain: it.domain || (Array.isArray(it.topics) ? it.topics[0] : null) || profile.domains[0].key,
      privacy: it.privacy || 'public', chars: it.chars ?? null,
      ...(it.damaged ? { damaged: true } : {}),
      source: it.source || it.url || 'legacy',
    });
  }

  const cfg = {
    name: opt.name || `${profile.name}（adopt）`, profile: key, version: 1,
    idPattern: profile.idPattern, idPrefix: profile.idPrefix,
    domains: profile.domains, privacy: profile.privacy,
    pageSections: profile.pageSections, disclaimer: profile.disclaimer,
    routing: DEFAULT_ROUTING, manifestFile: 'manifest.wikictl.json',
    adoptedFrom: 'manifest.json', createdAt: new Date().toISOString(),
  };
  const report = { dir: path.resolve(dir), dryRun: dry, adopted: out.length, skipped: problems.length,
    byPrivacy: out.reduce((a, i) => (a[i.privacy] = (a[i.privacy] || 0) + 1, a), {}), problems };
  if (!dry) {
    writeJSON(path.join(dir, 'corpus.json'), cfg);
    writeJSON(path.join(dir, 'manifest.wikictl.json'), { version: 1, items: out, adoptedAt: new Date().toISOString() });
    fs.mkdirSync(path.join(dir, 'review'), { recursive: true });
    writeJSON(path.join(dir, 'review', 'queue.json'), { updatedAt: null, items: [] });
    fs.appendFileSync(path.join(dir, 'log.md'), `\n## ${today()} · 接管（adopt）\n\n- profile: ${key}\n- 从 manifest.json 接管 ${out.length} 条，原文件未改动\n- 新清单：manifest.wikictl.json\n`, 'utf8');
  }
  console.log(JSON.stringify(report, null, 2));
}

// ---------------------------------------------------------------- add
function detectPrivacy(cfg, text) {
  const P = cfg.privacy || {};
  for (const re of P.thirdParty || []) if (new RegExp(re).test(text)) return 'third-party';
  for (const re of P.personal || []) if (new RegExp(re).test(text)) return 'personal';
  for (const re of P.measure || []) if (new RegExp(re).test(text)) return 'personal';
  return 'public';
}

function guessDomain(cfg, text) {
  let best = cfg.domains[0].key; let bestScore = 0;
  for (const d of cfg.domains) {
    let s = 0;
    for (const k of d.keywords || []) s += text.split(k).length - 1;
    if (s > bestScore) { bestScore = s; best = d.key; }
  }
  return best;
}

const slugify = (s) => s.replace(/[\\/:*?"<>|#\[\]%`]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 40) || '未命名';

function nextId(cfg, items) {
  let max = 0;
  const re = new RegExp(`^${cfg.idPrefix}(\\d+)$`);
  for (const it of items) { const m = it.id.match(re); if (m) max = Math.max(max, Number(m[1])); }
  return `${cfg.idPrefix}${String(max + 1).padStart(3, '0')}`;
}

function cmdAdd(args) {
  const { pos, opt } = parseArgs(args);
  const dir = pos[0] || die('需要知识库目录');
  const src = pos[1] || die('需要素材文件（- 表示 stdin）');
  const cfg = loadCorpus(dir);
  const raw = src === '-' ? fs.readFileSync(0, 'utf8') : fs.readFileSync(src, 'utf8');
  const text = raw.replace(/\r\n/g, '\n').trim();
  if (!text) die('素材为空');

  return withLock(dir, () => {
    const manifest = readJSON(cfg._manifestPath, { version: 1, items: [] });
    const hash = sha(text);
    const dup = manifest.items.find((it) => it.hash === hash);
    if (dup) { console.log(`跳过（重复素材）：${dup.id} ${dup.title}`); return; }

    const title = opt.title || text.split('\n').find((l) => l.trim()).slice(0, 40) || '未命名';
    const id = nextId(cfg, manifest.items);
    const date = today();
    const file = path.join(dir, 'raw', date, `${id} ${slugify(title)}.md`);
    const privacy = detectPrivacy(cfg, text);
    const domain = guessDomain(cfg, text);

    writeText(file, [
      '---', `id: ${id}`, `title: "${String(title).replace(/"/g, '\\"')}"`, `added: ${date}`,
      `source: ${opt.url ? `"${opt.url}"` : 'paste'}`, `hash: ${hash.slice(0, 16)}`,
      `domain: ${domain}`, `privacy: ${privacy}`,
      `tags: [${(opt.tag || '').split(',').filter(Boolean).join(', ')}]`, `chars: ${text.length}`, '---', '', text, '',
    ].join('\n'));

    manifest.items.push({ id, title, added: date, file: rel(dir, file), hash, domain, privacy, chars: text.length, source: opt.url || 'paste' });
    manifest.updatedAt = new Date().toISOString();
    writeJSON(cfg._manifestPath, manifest);
    fs.appendFileSync(path.join(dir, 'log.md'), `\n## ${date} · 采集\n\n- ${id} ${title}（domain=${domain}, privacy=${privacy}, ${text.length} 字）\n`, 'utf8');
    console.log(`已采集：${id}  ${title}  [${domain} / ${privacy}]  ${text.length} 字`);
  });
}

// ---------------------------------------------------------------- 打分引擎
/**
 * 置信度 = 主题匹配(0-40) + 来源可信(0-15) + 结构质量(0-10) + 一致性(0-25) + 新颖度(0-10)，上限 100
 * 主题匹配用「页面显式关键词被素材命中的比例」——可解释、不依赖分词质量。
 */
function buildPageIndex(cfg) {
  const pages = walk(path.join(cfg.root, 'wiki')).map((f) => {
    const t = fs.readFileSync(f, 'utf8');
    const fm = (t.match(/^---\n([\s\S]*?)\n---/) || [])[1] || '';
    const body = t.replace(/^---\n[\s\S]*?\n---\n?/, '');
    const title = (fm.match(/^title:\s*(.+)$/m) || [])[1] || path.basename(f, '.md');
    const topics = (fm.match(/^topics:\s*(.+)$/m) || [])[1] || '';
    const kwLine = (fm.match(/^keywords:\s*(.+)$/m) || [])[1] || '';
    let keywords = [...kwLine.matchAll(/[^\s,\[\]"']+/g)].map((m) => m[0]).filter((k) => k.length >= 2);
    if (!keywords.length) {
      // 未声明时从标题+主题词推导：按"与/和/、/-"切成语义段，不硬切字符
      const seg = `${title.replace(/[（(].*?[)）]/g, '')} ${topics}`
        .split(/[\s，,、;；:：\-—()（）\[\]【】]+|与|和|及|跟/)
        .map((w) => w.trim())
        .filter((w) => w.length >= 2 && !/^(的|之|等|类)$/.test(w));
      keywords = [...new Set(seg)].slice(0, 8);
    }
    const domain = (topics.match(/[^\s,\[\]]+/) || [])[0] || path.basename(path.dirname(f));
    // aliases / keywords 也要进 BM25 索引：主题合并后原文档名只存在于 aliases 里，
    // 不进索引就按原名搜不到（这是合并后指标反而下降的直接原因）
    const alLine = (fm.match(/^aliases:\s*(.+)$/m) || [])[1] || '';
    const aliases = [...alLine.matchAll(/[^\s,\[\]"']+/g)].map((m) => m[0]).filter((k) => k.length >= 2);
    return {
      name: path.basename(f, '.md'), file: f, title, body, keywords, aliases, domain,
      // 标题词：只用来判断"是不是同一主题"，与关键词分开，避免关键词漂移
      titleTerms: [...new Set(title.replace(/[（(].*?[)）]/g, '')
        .split(/[\s，,、;；:：·・\-—()（）\[\]【】\/]+|与|和|及|跟/)
        .map((s) => s.trim()).filter((s) => s.length >= 2))].slice(0, 3),
      // 字段权重用"重复 token"近似（BM25 没有字段权重概念）：
      // 标题 ×3、aliases ×2 —— 合并后的主题页才能被原文档名召回
      tokens: tokenize(`${title} ${title} ${title} ${aliases.join(' ')} ${aliases.join(' ')} ${topics} ${body}`),
      sources: [...((fm.match(/^sources:\s*(.+)$/m) || [])[1] || '').matchAll(/[A-Z]\d{3}/g)].map((m) => m[0]),
    };
  });
  return pages;
}

/**
 * 打分：三个正交维度 + 布尔门禁 + 规则决策（不再用单一百分数定去留）
 *
 *   M 归属匹配   0-1  这条素材属于哪个已有页？
 *   Δ 信息增量   0-1  相对该页，它带来多少新信息？（决定"要不要改写页面"）
 *   C 可信度     0-1  来源与结构够不够硬？
 *   gates          隐私 / 损坏 / 冲突风险 / 来源过弱 / 不能建薄页 → 一律人工
 *
 * displayScore 只用于排序展示，不参与决策。
 */
function scoreMaterial(cfg, material, pages, rawAll, opts = {}) {
  const matTokens = tokenize(material.body);
  const R = cfg.routing;
  const reasons = [];

  // ---------- M：归属匹配 ----------
  let target = null; let bestM = 0; let bestHits = []; let bestBodyCov = 0;
  const pool = opts.onlyPage ? [opts.onlyPage] : pages;
  for (const p of pool) {
    if (!p.keywords || !p.keywords.length) continue;
    const hits = p.keywords.filter((k) => material.body.includes(k) || matTokens.has(k));
    const kwHit = hits.length / p.keywords.length;
    const bodyCov = Math.min(1, coverage(matTokens, p.tokens) / 0.35);
    const sameDomain = (p.domain || material.domain) === material.domain ? 1 : 0.5;
    const m = 0.6 * kwHit + 0.3 * bodyCov + 0.1 * sameDomain;
    if (m > bestM) { bestM = m; bestHits = hits; bestBodyCov = bodyCov; target = p; }
  }
  const M = +bestM.toFixed(3);
  if (target) {
    reasons.push(`归属：命中页面「${target.title}」关键词 ${bestHits.length}/${target.keywords.length}（${bestHits.slice(0, 5).join('、') || '无'}），正文重合 ${(bestBodyCov * 100).toFixed(0)}% → M=${M}`);
  } else {
    reasons.push('归属：页面库为空或无可用关键词 → M=0');
  }

  // ---------- Δ：信息增量 ----------
  // 页面已覆盖素材多少词（重复度高 → 增量低）
  const pageCover = target ? coverage(matTokens, target.tokens) : 0;
  // 与库里其它素材的最大重合（去重）
  const sameDomain = rawAll.filter((x) => x.domain === material.domain && x.id !== material.id).slice(0, 120);
  const others = rawAll.filter((x) => x.domain !== material.domain && x.id !== material.id).slice(0, 30);
  const cmpPool = sameDomain.concat(others);
  let dupSim = 0;
  for (const it of cmpPool) {
    const c = coverage(matTokens, it.tokens);
    if (c > dupSim) dupSim = c;
  }
  // 具体信息密度：数字+单位、列表步骤（"新事实"的代理指标）
  const factMarkers = (material.body.match(/\d+(\.\d+)?\s*(%|mg|g|kg|cm|mm|小时|分钟|次|天|周|个月|年|度|℃|mmol|mmHg|元|人|倍|万)/g) || []).length;
  const steps = (material.body.match(/^\s*(\d+[.、]|[-*])\s/gm) || []).length;
  const newFacts = Math.min(1, factMarkers * 0.15 + steps * 0.1);
  const globalCover = Math.max(pageCover, dupSim);
  const delta = 0.45 * (1 - globalCover) + 0.35 * (1 - dupSim) + 0.20 * newFacts;
  const D = +Math.min(1, delta).toFixed(3);
  reasons.push(`增量：页面已覆盖 ${(pageCover * 100).toFixed(0)}%、库里最相似 ${(dupSim * 100).toFixed(0)}%、具体信息 ${factMarkers} 处/步骤 ${steps} 条 → Δ=${D}`);

  // ---------- C：可信度 ----------
  const src = String(material.source || '');
  let sourceTrust = Number(opts.trust ?? 0.5);
  if (opts.trust !== undefined) sourceTrust = Number(opts.trust) > 1 ? Number(opts.trust) / 15 : Number(opts.trust);
  else if (/paste|会议|手记|笔记|亲自|口述/.test(src)) sourceTrust = 1.0;
  else if (/^https?:\/\//.test(src)) sourceTrust = 0.7;
  const lines = material.body.split('\n').filter((l) => l.trim()).length;
  let structure = 0.4;
  if (lines >= 3) structure = 0.6;
  if (/(^|\n)\s*([-*]\s|\d+[.、])/.test(material.body)) structure = 0.8;
  if (factMarkers >= 2) structure = 1.0;
  const C = +(0.6 * Math.min(1, sourceTrust) + 0.4 * structure).toFixed(3);
  reasons.push(`可信：来源 ${sourceTrust.toFixed(2)}（${src.slice(0, 20) || '未标注'}）、结构 ${structure.toFixed(2)}（${material.body.length} 字 / ${lines} 行）→ C=${C}`);

  // ---------- 门禁 ----------
  // 冲突风险：只在"强否定词 + 紧邻页面关键词"时成立。
  // 单看"不是/不能"会误伤——健康类文本里这两个词到处都是，第一版就因此把 M=0.98 的素材全拦下了。
  const STRONG_CUES = /并非|恰恰相反|相反地|其实是错|推翻|纠正为|不是这样|完全不是|有相反证据/g;
  const conflictHits = [];
  for (const m of material.body.matchAll(STRONG_CUES)) {
    const near = material.body.slice(Math.max(0, m.index - 30), m.index + 30);
    const kw = target ? target.keywords.find((k) => near.includes(k)) : null;
    if (kw) conflictHits.push(`${m[0]}（近「${kw}」）`);
  }
  const conflictRisk = Boolean(target) && M >= 0.5 && conflictHits.length > 0;
  const cluster = cmpPool.filter((it) => !it.cited && coverage(matTokens, it.tokens) > 0.3).length;

  const gates = [];
  if (material.privacy && material.privacy !== 'public') gates.push({ code: 'privacy', reason: `素材隐私级别 ${material.privacy}` });
  if (material.damaged) gates.push({ code: 'damaged', reason: '源数据损坏（导出即残缺）' });
  if (conflictRisk) gates.push({ code: 'conflict', reason: `疑似冲突：${conflictHits.slice(0, 2).join('、')}` });
  if (C < (R.cMin ?? 0.35)) gates.push({ code: 'weak-source', reason: `可信度 ${C} 低于下限 ${R.cMin ?? 0.35}` });
  if (!target && cluster < (R.minCluster ?? 3)) gates.push({ code: 'thin-cluster', reason: `无匹配页且同主题素材仅 ${cluster} 条（<${R.minCluster ?? 3}），暂不建页` });

  // 标题词护栏：只命中页面关键词、没命中页面标题词 → 可能只是"提到同一个术语"，不是同一主题
  if (target && target.titleTerms && target.titleTerms.length) {
    const titleHits = target.titleTerms.filter((t) => material.body.includes(t));
    if (!titleHits.length) {
      gates.push({ code: 'off-topic', reason: `未命中页面标题词（${target.titleTerms.join('、')}），可能只是提到相同术语` });
    }
  }

  // ---------- 规则决策 ----------
  const mMerge = R.mMerge ?? 0.55;
  const dReuse = R.dReuse ?? 0.15;
  const dNew = R.dNew ?? 0.45;
  const dReview = R.dReview ?? 0.30;

  const mFloor = R.mFloor ?? 0.25;

  let action; let why;
  if (gates.length) {
    action = 'review';
    why = `触发门禁：${gates.map((g) => g.reason).join('；')}`;
  } else if (M < mFloor && cluster < (R.minCluster ?? 3)) {
    action = 'archive';
    why = `与现有页面几乎不相关（M<${mFloor}）且不构成主题簇，归档且不打扰人`;
  } else if (M < mFloor && D >= dNew) {
    action = 'auto-new';
    why = `与现有页面不相关（M<${mFloor}），但同主题已有 ${cluster} 条素材且增量大（Δ≥${dNew}），可新建维度`;
  } else if (M >= mMerge && D < dReuse) {
    action = 'adopt-as-source';
    why = `已归属且几乎无新信息（Δ<${dReuse}），只把 id 挂到页面 sources，不重写正文`;
  } else if (M >= mMerge) {
    action = 'auto-merge';
    why = `归属明确（M≥${mMerge}）且带来新信息（Δ≥${dReuse}），可并入并补写对应小节`;
  } else if (D >= dReview) {
    action = 'review';
    why = `归属模糊（${mFloor}≤M<${mMerge}）但增量可观（Δ≥${dReview}），需人判断该并入哪页或新建`;
  } else {
    action = 'archive';
    why = `归属模糊且增量低（Δ<${dReview}），归档且不打扰人`;
  }

  const displayScore = Math.round(100 * (0.5 * M + 0.3 * D + 0.2 * C));

  return {
    id: material.id, title: material.title, domain: material.domain, privacy: material.privacy,
    match: { score: M, page: target ? target.name : null, pageTitle: target ? target.title : null, keywordHits: bestHits },
    delta: { score: D, pageCoverage: +pageCover.toFixed(3), duplicate: +dupSim.toFixed(3), facts: factMarkers, steps },
    confidence: { score: C, sourceTrust: +sourceTrust.toFixed(2), structure },
    gates, conflictHints: conflictHits, cluster, action, why,
    displayScore,               // 仅用于排序/展示
    reasons,
  };
}

// 脱敏库的校验支持：磁盘上是打码的，校验时按映射表在内存里还原成原文再比对。
// 这样「」逐字校验仍成立，而检索/导出看到的依旧是打码内容。
function loadRedactIndex(root) {
  const mp = path.join(root, 'review', '.redact-map.json');
  if (!fs.existsSync(mp)) return null;
  let map; try { map = JSON.parse(fs.readFileSync(mp, 'utf8')); } catch { return null; }
  if (!map || !Array.isArray(map.entries)) return null;
  const idx = new Map();
  for (const e of map.entries) {
    if (!idx.has(e.file)) idx.set(e.file, new Map());
    const m = idx.get(e.file);
    if (!m.has(e.line)) m.set(e.line, []);
    m.get(e.line).push(e);
  }
  return idx;
}
// 脱敏库的校验支持：把 raw 原文按映射表打码，再和页面里已打码的引用比对。
// 为什么不反向还原：同一个 mask 可能对应多个原值（例如所有密码都打成 ***），无法唯一还原。
function loadRedactMap(root) {
  const mp = path.join(root, 'review', '.redact-map.json');
  if (!fs.existsSync(mp)) return null;
  let map; try { map = JSON.parse(fs.readFileSync(mp, 'utf8')); } catch { return null; }
  if (!map || !Array.isArray(map.entries)) return null;
  const uniq = new Map();
  for (const e of map.entries) if (e.original && e.mask) uniq.set(e.original, e.mask);
  return [...uniq.entries()].map(([o, m]) => ({ o, m })).sort((a, b) => b.o.length - a.o.length);
}
function maskText(text, list) {
  if (!list || !list.length) return text;
  let t = text;
  for (const { o, m } of list) t = t.split(o).join(m);
  return t;
}

function unmaskRaw(relFile, text, idx) {
  if (!idx) return text;
  const fm = idx.get(relFile);
  if (!fm) return text;
  const lines = text.split('\n');
  for (const [lineNo, entries] of fm) {
    const i = lineNo - 1;
    if (i < 0 || i >= lines.length) continue;
    let line = lines[i];
    for (const e of entries) {
      const pos = line.indexOf(e.mask);
      if (pos >= 0) line = line.slice(0, pos) + e.original + line.slice(pos + e.mask.length);
    }
    lines[i] = line;
  }
  return lines.join('\n');
}

function loadRawAll(cfg) {
  const manifest = readJSON(cfg._manifestPath, { items: [] });
  const pages = buildPageIndex(cfg);
  const cited = new Set();
  for (const p of pages) for (const s of p.sources) cited.add(s);
  const items = manifest.items.map((it) => {
    const abs = path.join(cfg.root, it.file);
    const rawText = fs.existsSync(abs) ? fs.readFileSync(abs, 'utf8') : '';
    const body = rawText.replace(/^---\n[\s\S]*?\n---\n?/, '');
    const fmTitle = (rawText.match(/^title:\s*"?(.+?)"?$/m) || [])[1];
    const damaged = Boolean(it.damaged) || /(^|\n)damaged:\s*true\s*($|\n)/.test((rawText.match(/^---\n([\s\S]*?)\n---/) || [])[1] || '');
    return { ...it, title: it.title || fmTitle || it.id, body, tokens: tokenize(`${it.title || ''} ${body}`), cited: cited.has(it.id), damaged };
  });
  return { manifest, pages, items };
}

function cmdClassify(args) {
  const { pos, opt } = parseArgs(args);
  const dir = pos[0] || die('需要知识库目录');
  const id = pos[1] || die('需要素材 id');
  const cfg = loadCorpus(dir);
  const { items, pages } = loadRawAll(cfg);
  const mat = items.find((i) => i.id === id);
  if (!mat) die(`找不到素材：${id}`);
  let targetOverride = null;
  if (opt.page) {
    targetOverride = pages.find((p) => p.name === opt.page || p.title === opt.page);
    if (!targetOverride) die(`找不到页面：${opt.page}`);
  }
  const r = scoreMaterial(cfg, mat, pages, items, { trust: opt.trust, onlyPage: targetOverride || undefined });
  console.log(JSON.stringify(r, null, 2));
}

function cmdPlan(args) {
  const { pos, opt } = parseArgs(args);
  const dir = pos[0] || die('需要知识库目录');
  const cfg = loadCorpus(dir);
  const { items, pages } = loadRawAll(cfg);
  const pending = items.filter((i) => !i.cited);
  const limit = Number(opt.limit || 0) || pending.length;

  const results = pending.slice(0, limit).map((m) => scoreMaterial(cfg, m, pages, items));
  results.sort((a, b) => b.displayScore - a.displayScore);

  const byAction = results.reduce((a, r) => (a[r.action] = (a[r.action] || 0) + 1, a), {});
  const all = results.filter((r) => r.action === 'review' || r.action === 'auto-merge' || r.action === 'auto-new' || r.action === 'adopt-as-source');
  const maxQueue = Number(opt['max-queue'] || 100);
  const queue = all.slice(0, maxQueue);

  if (opt['write-queue']) {
    withLock(dir, () => {
      const queuePath = path.join(dir, 'review', 'queue.json');
      // 合并而不是覆盖：已处理条目保留，未处理的用最新打分刷新，新条目追加
      const prev = fs.existsSync(queuePath) ? readJSON(queuePath, { items: [] }) : { items: [] };
      const prevItems = Array.isArray(prev.items) ? prev.items : [];
      const incoming = new Map(queue.map((r) => [r.id, {
        id: r.id, title: r.title, displayScore: r.displayScore,
        match: r.match, delta: r.delta, confidence: r.confidence,
        gates: r.gates, action: r.action, target: r.match?.page || null,
        why: r.why, reasons: r.reasons, status: 'pending',
      }]));
      const mergedItems = [];
      for (const p of prevItems) {
        const fresh = incoming.get(p.id);
        if (!fresh || ['merged', 'rejected', 'archived'].includes(p.status)) mergedItems.push(p);
        else mergedItems.push({ ...fresh, status: 'pending' });
        incoming.delete(p.id);
      }
      for (const it of incoming.values()) mergedItems.push(it);
      writeJSON(queuePath, {
        updatedAt: new Date().toISOString(),
        thresholds: cfg.routing,
        counts: byAction,
        合并前条数: prevItems.length,
        本次新增: incoming.size,
        items: mergedItems,
      });
    });
    fs.mkdirSync(path.join(dir, 'review', 'pending'), { recursive: true });
    for (const r of queue) {
      const m = items.find((i) => i.id === r.id);
      writeText(path.join(dir, 'review', 'pending', `${r.id}.md`),
        `---\nid: ${r.id}\ntitle: "${String(r.title).replace(/"/g, '\\"')}"\ndisplayScore: ${r.displayScore}\naction: ${r.action}\ntarget: ${r.match?.page || ''}\nupdated: ${today()}\n---\n\n# 待审：${r.title}\n\n## 打分\n${r.reasons.map((x) => `- ${x}`).join('\n')}\n\n## 判定\n- 建议：**${r.action}**\n- 理由：${r.why}\n\n## 素材原文\n\n\`\`\`\n${(m?.body || '').slice(0, 4000)}\n\`\`\`\n`);
    }
  }

  console.log(JSON.stringify({
    pending: pending.length,
    scored: results.length,
    counts: byAction,
    thresholds: cfg.routing,
    queueWritten: Boolean(opt['write-queue']),
    queueSize: queue.length,
    queueTruncated: all.length - queue.length,
    top: results.slice(0, 12).map((r) => ({ id: r.id, displayScore: r.displayScore, M: r.match.score, D: r.delta.score, C: r.confidence.score, action: r.action, target: r.match?.page || null, title: r.title })),
  }, null, 2));
}

function cmdReview(args) {
  const { pos, opt } = parseArgs(args);
  const dir = pos[0] || die('需要知识库目录');
  const sub = pos[1] || 'list';
  const id = pos[2];
  const cfg = loadCorpus(dir);
  const qPath = path.join(dir, 'review', 'queue.json');
  const queue = readJSON(qPath, { items: [] });

  if (sub === 'list') {
    const pending = (queue.items || []).filter((i) => i.status === 'pending');
    const byAction = pending.reduce((a, i) => (a[i.action] = (a[i.action] || 0) + 1, a), {});
    console.log(JSON.stringify({ total: queue.items?.length || 0, pending: pending.length, byAction,
      items: pending.slice(0, 15).map((i) => ({ id: i.id, displayScore: i.displayScore, action: i.action, target: i.target, title: i.title })) }, null, 2));
    return;
  }
  if (!id) die(`需要素材 id：review ${sub} <id>`);

  withLock(dir, () => {
    const it = (queue.items || []).find((x) => x.id === id);
    if (!it) die(`队列里没有 ${id}（先跑 plan --write-queue）`);
    if (sub === 'approve') {
      it.status = 'approved';
      it.decidedAt = new Date().toISOString();
      if (opt.page) it.target = opt.page;
      it.decision = opt.page ? `并入 ${opt.page}` : (it.action === 'auto-new' ? '新建维度' : '并入');
    } else if (sub === 'reject') {
      it.status = 'rejected'; it.decidedAt = new Date().toISOString();
      it.decision = opt.reason || '人工驳回';
    } else die(`未知子命令：${sub}（list|approve|reject）`);
    queue.updatedAt = new Date().toISOString();
    writeJSON(qPath, queue);
    fs.appendFileSync(path.join(dir, 'log.md'), `\n## ${today()} · 审核\n\n- ${id} → ${it.status}（${it.decision}，displayScore ${it.displayScore}）\n`, 'utf8');
    console.log(`${id} → ${it.status}（${it.decision}）`);
  });
}

function cmdApply(args) {
  const { pos, opt } = parseArgs(args);
  const dir = pos[0] || die('需要知识库目录');
  const id = pos[1] || die('需要素材 id');
  const pageName = opt.to || die('需要目标页：--to <页名>');
  const cfg = loadCorpus(dir);
  const manifest = readJSON(cfg._manifestPath, { items: [] });
  const mat = manifest.items.find((i) => i.id === id) || die(`找不到素材：${id}`);
  if (mat.privacy !== 'public') die(`素材 privacy=${mat.privacy}，不允许并入页面`);

  const target = walk(path.join(cfg.root, 'wiki')).find((f) => path.basename(f, '.md') === pageName)
    || walk(path.join(cfg.root, 'wiki')).find((f) => path.basename(f, '.md').includes(pageName))
    || die(`找不到页面：${pageName}`);

  return withLock(dir, () => {
    let text = fs.readFileSync(target, 'utf8');
    const fmMatch = text.match(/^---\n([\s\S]*?)\n---\n?/);
    if (!fmMatch) die('目标页缺 frontmatter');
    let fm = fmMatch[1];
    const body = text.slice(fmMatch[0].length);

    // 1) sources 里加 id
    const sm = fm.match(/^sources:\s*(.+)$/m);
    if (sm) {
      const ids = [...sm[1].matchAll(/[A-Z]\d{3}/g)].map((m) => m[0]);
      if (!ids.includes(id)) fm = fm.replace(/^sources:\s*(.+)$/m, `sources: [${[...ids, id].map((x) => `"${x}"`).join(', ')}]`);
    } else {
      fm += `\nsources: ["${id}"]`;
    }

    // 2) 末尾追加证据块（逐字摘录第一句，verify 可通过）
    const rawAbs = path.join(cfg.root, mat.file);
    const rawText = fs.readFileSync(rawAbs, 'utf8').replace(/^---\n[\s\S]*?\n---\n?/, '');
    // 摘取"实质回答的第一句"：优先取 `## 答` 之后的内容，跳过标题/问句/列表符号/元信息
    const answerMatch = rawText.match(/^#{1,3}\s*答\s*$/m);
    const bodyForQuote = answerMatch ? rawText.slice(answerMatch.index + answerMatch[0].length) : rawText;
    const matTitle = String(mat.title || '').replace(/\s+/g, '');
    const candidateLines = bodyForQuote.split('\n')
      // 先剥掉列表/编号标记再过滤：短答案常以列表形式出现，不能因标记被整行丢弃
      .map((l) => l.trim().replace(/^[-*+]\s+/, '').replace(/^\d+[.、)]\s*/, ''))
      .filter((l) => l && !l.startsWith('#') && !l.startsWith('---') && !/^[|>]/.test(l))
      .filter((l) => !/^(这是|本节|本文|以下|说明)\s*[:：]/.test(l))
      .filter((l) => l.replace(/\s/g, '') !== matTitle)                       // 与标题重复的行
      .filter((l) => !/[「」]/.test(l))                                       // 含嵌套引号会破坏引用解析
      .filter((l) => l.replace(/\s/g, '').length >= 8);
    // 从候选行里挑"最像正文句子"的一条：有句读、有长度、少编号引用
    // 注意：quote 必须逐字保留原文（含 ** 等标记），只对"打分用的副本"做清洗
    const scoredLines = candidateLines.slice(0, 12).map((l) => {
      const verbatim = l.replace(/\s+/g, ' ').trim();
      const clean = verbatim.replace(/\*\*/g, '').replace(/`/g, '');
      const bracketRatio = ((clean.match(/[[\]\d]/g) || []).length) / Math.max(1, clean.length);
      let s = 0;
      if (/[。！？]/.test(clean)) s += 3;
      if (/[，、；]/.test(clean)) s += 2;
      if (clean.length >= 30) s += 2;
      if (clean.length >= 60) s += 1;
      s += bracketRatio < 0.2 ? 3 : -6;
      if (/^(参考|来源|注|引用|注释)/.test(clean)) s -= 4;
      if (verbatim.includes('**')) s -= 1;   // 优先无粗体标记的行，读起来干净
      return { verbatim, clean, s };
    });
    scoredLines.sort((a, b) => b.s - a.s);
    // 摘不出可用正文时不要写占位句：占位句放进「」会变成"伪造引用"，verify 必然报错
    if (!scoredLines[0]?.verbatim) {
      console.log(`跳过：${id} 原文没有可用正文，需人工补摘录（未写入页面）`);
      return;
    }
    let quote = scoredLines[0].verbatim
      .replace(/」/g, '');
    if (quote.length > 120) {
      // 截断必须是"原文的前缀"，否则 verify 会判定不是逐字引用（不能加省略号）
      const cut = quote.slice(0, 120);
      const lastPunc = Math.max(cut.lastIndexOf('。'), cut.lastIndexOf('！'), cut.lastIndexOf('？'), cut.lastIndexOf('；'));
      quote = lastPunc > 40 ? cut.slice(0, lastPunc + 1) : cut;
    }
    // 紧凑格式：一条素材一行，挂在统一的「证据补充」小节下，避免把页面撑长
    const evidenceLine = `- **${id}**｜[[${path.basename(rawAbs, '.md')}]]（${mat.added || ''}）｜「${quote}」`;
    let bodyClean = body
      // 移除旧式五段块（含本 id 与其它 id 的历史格式），统一迁移到紧凑列表
      .replace(/\n### 证据补充 · [A-Z]\d{3}\n\n- 来源：[\s\S]*?(?=\n### 证据补充 ·|\n## |$)/g, '')
      // 移除本 id 已有的紧凑行，保证幂等
      .replace(new RegExp(`\\n\\- \\*\\*${id}\\*\\*｜[^\\n]*`), '');

    const SECTION = '## 证据补充（逐字摘录）';
    if (bodyClean.includes(SECTION)) {
      // 插到该小节最后一行之后
      const lines = bodyClean.split('\n');
      const start = lines.findIndex((l) => l.trim() === SECTION);
      let end = lines.length;
      for (let i = start + 1; i < lines.length; i++) {
        if (/^##\s/.test(lines[i])) { end = i; break; }
      }
      while (end > start + 1 && lines[end - 1].trim() === '') end--;
      lines.splice(end, 0, evidenceLine);
      bodyClean = lines.join('\n');
    } else {
      bodyClean = `${bodyClean.replace(/\n+$/, '')}\n\n${SECTION}\n\n${evidenceLine}\n`;
    }
    // 并入会改变内容，但 `updated` 表示"人工审校时间"，另记 `lastMerged` 供时效权重使用
    const fmMerged = /^lastMerged:/m.test(fm)
      ? fm.replace(/^lastMerged:.*$/m, `lastMerged: ${today()}`)
      : `${fm}\nlastMerged: ${today()}`;
    const updated = `---\n${fmMerged}\n---\n\n${bodyClean.replace(/\n{3,}/g, '\n\n').replace(/\n+$/, '')}\n`;
    fs.writeFileSync(target, updated, 'utf8');
    fs.appendFileSync(path.join(dir, 'log.md'), `\n## ${today()} · 并入\n\n- ${id} → ${path.basename(target, '.md')}\n`, 'utf8');
    console.log(`已并入：${id} → ${path.basename(target, '.md')}（sources 已加，证据块已追加）`);
  });
}

// ---------------------------------------------------------------- list / status
function cmdList(args) {
  const { pos, opt } = parseArgs(args);
  const cfg = loadCorpus(pos[0] || die('需要知识库目录'));
  const m = readJSON(cfg._manifestPath, { items: [] });
  const rows = opt.privacy ? m.items.filter((i) => i.privacy === opt.privacy) : m.items;
  if (!rows.length) { console.log('（无素材）'); return; }
  for (const it of rows) console.log(`${it.id}\t${it.privacy}\t${it.domain}\t${it.chars}字\t${it.title}`);
  console.log(`共 ${rows.length} 条`);
}

function cmdStatus(args) {
  const { pos } = parseArgs(args);
  const cfg = loadCorpus(pos[0] || die('需要知识库目录'));
  const { items, pages } = loadRawAll(cfg);
  const byDomain = {}; const byPrivacy = {};
  for (const it of items) {
    byDomain[it.domain] = (byDomain[it.domain] || 0) + 1;
    byPrivacy[it.privacy] = (byPrivacy[it.privacy] || 0) + 1;
  }
  const queue = readJSON(path.join(cfg.root, 'review', 'queue.json'), { items: [] });
  const uncovered = items.filter((i) => !i.cited);
  console.log(JSON.stringify({
    name: cfg.name, raw: items.length, wikiPages: pages.length,
    byDomain, byPrivacy,
    citedRaw: items.length - uncovered.length,
    uncoveredRaw: uncovered.length,
    reviewPending: (queue.items || []).filter((i) => i.status === 'pending').length,
    routing: cfg.routing,
  }, null, 2));
}

// ---------------------------------------------------------------- query
// ---------------------------------------------------------------- 检索
// 六步：查询归一 → 条件构造 → 候选召回(BM25) → 合并去重 → 主题覆盖重排 → 组装与拒答

const Q_WORDS = /为什么|为啥|怎么样|怎么|如何|是不是|能不能|可不可以|要不要|有没有|会不会|多少|哪些|什么|哪种|哪个|吗|呢|吧|到底|请问|我想知道|想问|帮我|看一下/g;
const Q_PRONOUN = /这个|那个|这些|那些|它|他|她|那东西|这种东西|这种|那种/g;

function normalizeQuery(q) {
  const stripped = String(q).replace(Q_WORDS, ' ').replace(Q_PRONOUN, ' ').replace(/[，。！？、；：""''（）()]/g, ' ');
  const t = stripped.replace(/\s+/g, ' ').trim();
  return { normalized: t || String(q).trim(), stripped: t !== String(q).trim() };
}

// 编辑距离是否 ≤1（仅用于长词容错，短词不用）
// 关键词模糊命中：允许一个错字（长词）或首字相同的两字词（"艾久"→"艾灸"）
function fuzzyHit(kw, text) {
  if (kw.length < 2) return false;
  if (kw.length < 3) return false;
  for (const len of [kw.length - 1, kw.length, kw.length + 1]) {
    for (let i = 0; i + len <= text.length; i++) {
      const win = text.slice(i, i + len);
      if (kw.length === 2 || len === 2) { if (win[0] !== kw[0]) continue; }
      if (editDistanceAtMost1(kw, win)) return true;
    }
  }
  return false;
}

function editDistanceAtMost1(a, b) {
  if (Math.abs(a.length - b.length) > 1) return false;
  if (a === b) return true;
  let i = 0, j = 0, diff = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) { i++; j++; continue; }
    if (++diff > 1) return false;
    if (a.length > b.length) i++;
    else if (a.length < b.length) j++;
    else { i++; j++; }
  }
  diff += (a.length - i) + (b.length - j);
  return diff <= 1;
}

const daysSince = (s, nowMs) => {
  const t = Date.parse(String(s || '').slice(0, 10));
  return Number.isFinite(t) ? Math.max(0, (nowMs - t) / 86400000) : null;
};

const countOcc = (hay, needle) => {
  if (!needle) return 0;
  let n = 0, i = 0;
  for (;;) { const j = hay.indexOf(needle, i); if (j < 0) break; n++; i = j + needle.length; }
  return n;
};

// ---------------------------------------------------------------- 检索索引（带缓存）
// 每次查询重扫全部文件是本实现的主要延迟来源：把解析结果按"文件指纹"缓存到磁盘。
const INDEX_VERSION = 5;   // 索引结构（tokens 构成 / 字段权重）变更时必须递增，否则旧缓存会被复用
function indexKey(cfg) {
  const h = crypto.createHash('sha256');
  h.update(`v${INDEX_VERSION}`);
  const man = cfg._manifestPath;
  if (fs.existsSync(man)) h.update(fs.readFileSync(man));
  for (const dir of ['raw', 'wiki']) {
    for (const f of walk(path.join(cfg.root, dir)).sort()) {
      const st = fs.statSync(f);
      h.update(f + ':' + st.size + ':' + Math.round(st.mtimeMs));
    }
  }
  return h.digest('hex').slice(0, 16);
}

// 缓存清理：指纹随文件变化，每次改动都会生成新缓存；不清理会无限堆积（实测可到 13 份 / 40 MB）。
// 只保留最近 keep 份（默认 2），刚写入的那份按名字豁免。
function pruneIndexCache(root, keepName, keep = 2) {
  const dir = path.join(root, 'review');
  let names;
  try { names = fs.readdirSync(dir).filter((n) => n.startsWith('.检索索引-') && n.endsWith('.bin')); } catch { return; }
  if (names.length <= keep) return;
  const mtime = (n) => { try { return fs.statSync(path.join(dir, n)).mtimeMs; } catch { return 0; } };
  names.sort((a, b) => mtime(b) - mtime(a));
  for (const n of names.slice(keep)) {
    if (n === keepName) continue;
    try { fs.rmSync(path.join(dir, n), { force: true }); } catch { /* 并发删除时忽略 */ }
  }
}

let PREBUILT_INDEX = null;   // serve 模式：索引只建一次，之后每次查询复用
function buildIndex(cfg) {
  const pages = [];
  for (const f of walk(path.join(cfg.root, 'wiki'))) {
    const t = fs.readFileSync(f, 'utf8');
    const fm = (t.match(/^---\n([\s\S]*?)\n---/) || [])[1] || '';
    const body = t.replace(/^---\n[\s\S]*?\n---\n?/, '');
    const get = (k) => (fm.match(new RegExp(`^${k}:\\s*(.+)$`, 'm')) || [])[1] || '';
    pages.push({
      staging: /待整合素材$/.test(path.basename(f, '.md')) || get('status') === 'private',   // 暂存页与私有页：不进检索
      kind: 'wiki', id: path.basename(f, '.md'), title: get('title').replace(/^"|"$/g, '') || path.basename(f, '.md'),
      file: rel(cfg.root, f), body,
      // 类型/主题域是排序信号（concept/procedure 比 record 更像"制度/规范"），缺了它们排序只能靠 hk
      type: get('type').trim().replace(/^"|"$/g, '') || 'concept',
      topics: get('topics').replace(/^\[|\]$/g, '').split(',').map((s) => s.trim().replace(/^"|"$/g, '')).filter(Boolean),
      // 注意：frontmatter 里是 JSON 数组写法（["a","b"]），split 后每项还带双引号，必须剥掉
      keywords: get('keywords').replace(/^\[|\]$/g, '').split(',').map((s) => s.trim().replace(/^"|"$/g, '')).filter(Boolean),
      aliases: get('aliases').replace(/^\[|\]$/g, '').split(',').map((s) => s.trim().replace(/^"|"$/g, '')).filter(Boolean),
      sources: [...(get('sources').match(/[A-Z]\d{3}/g) || [])],
      updated: get('lastMerged') || get('updated'),
      parent: get('parent'),
    });
  }
  const rawToPages = {};
  for (const p of pages) for (const s of p.sources) (rawToPages[s] ||= []).push(p.id);
  const pageByName = new Map(pages.map((p) => [p.id, p]));
  const manifest = readJSON(cfg._manifestPath, { items: [] });
  const privacyOf = new Map(manifest.items.map((i) => [i.id, i.privacy]));
  const rawDocs = [];
  for (const f of walk(path.join(cfg.root, 'raw'))) {
    const t = fs.readFileSync(f, 'utf8');
    const body = t.replace(/^---\n[\s\S]*?\n---\n?/, '');
    const id = (t.match(/^id:\s*(\S+)$/m) || [])[1] || (path.basename(f, '.md').match(/^[A-Z]\d{3}/) || [])[0] || path.basename(f, '.md');
    const fmTitle = (t.match(/^title:\s*"?(.+?)"?$/m) || [])[1];
    const privacy = privacyOf.get(id) || 'public';
    const inherited = new Set();
    for (const pn of rawToPages[id] || []) for (const k of pageByName.get(pn)?.keywords || []) inherited.add(k);
    rawDocs.push({
      kind: 'raw', id, title: fmTitle || path.basename(f, '.md').replace(/^[A-Z]\d{3}\s*/, ''),
      file: rel(cfg.root, f), body, keywords: [...inherited], privacy,
      added: (t.match(/^added:\s*(\S+)$/m) || [])[1] || (t.match(/^date:\s*(\S+)$/m) || [])[1] || '',
    });
  }
  return { version: INDEX_VERSION, pages, rawToPages, rawDocs };   // 索引结构变更时递增，强制重建缓存
}

function cmdQuery(args) {
  const { pos, opt } = parseArgs(args);
  const cfg = loadCorpus(pos[0] || die('需要知识库目录'));
  const rawQ = pos.slice(1).join(' ').trim() || die('需要查询内容');
  const K = Number(opt.k || 8);
  const TOPN = Number(opt.topn || cfg.retrieval?.topN || 30);
  const COV_MIN = Number(opt['cov-min'] ?? cfg.retrieval?.coverageMin ?? 0);   // 0 = 只看命中，不设覆盖下限
  const K1 = Number(cfg.retrieval?.bm25?.k1 ?? 1.2);
  const B = Number(cfg.retrieval?.bm25?.b ?? 0.75);
  const TITLE_BOOST = Number(cfg.retrieval?.titleBoost ?? 1.5);
  const PAGE_BOOST = Number(cfg.retrieval?.pageBoost ?? 1.3);
  const FRESH = cfg.retrieval?.freshness || { halfLifeDays: 365, weight: 0.15, floor: 0.85 };
  const NOW = opt.now ? Date.parse(opt.now) : Date.now();
  const includePrivate = Boolean(opt['include-private']);

  // 检索排序 v2（骨架级）：把"标题是否精确/覆盖"和"页面类型"纳入最终排序分。
  // 旧行为是 hk 字典序优先，导致 hk=1 的故障记录压过标题完全匹配的制度页。
  const V2 = process.env.JWIKI_RETRIEVAL_V2 !== '0';   // 默认开启，设为 0 完全回退旧排序
  const V2_FLAGS = {
    title: V2 && process.env.JWIKI_V2_TITLE !== '0',
    type: V2 && process.env.JWIKI_V2_TYPE !== '0',
    sort: V2 && process.env.JWIKI_V2_SORT !== '0',
  };
  const TYPE_BOOST = { concept: 1.10, procedure: 1.08, index: 1.04, record: 0.99, map: 1.0 };

  // ① 查询归一
  const { normalized } = normalizeQuery(rawQ);
  const tokens = [...tokenize(normalized)];
  if (!tokens.length) die('查询内容为空');

  // ② 索引（带磁盘缓存）：键 = manifest + 全部文件的大小与修改时间
  const cachePath = path.join(cfg.root, 'review', `.检索索引-${indexKey(cfg)}.bin`);
  let built = PREBUILT_INDEX;
  if (!opt['no-cache'] && fs.existsSync(cachePath)) {
    try { built = v8.deserialize(fs.readFileSync(cachePath)); if (built && built.version !== 3) built = null; } catch { built = null; }
  }
  if (!built) {
    built = buildIndex(cfg);
    try {
      fs.mkdirSync(path.dirname(cachePath), { recursive: true });
      fs.writeFileSync(cachePath, v8.serialize(built));
      pruneIndexCache(cfg.root, path.basename(cachePath), Number(opt['cache-keep'] || 2));
    } catch {}
  }
  const pages = built.pages;
  const T0 = Date.now(); const mark = (k) => { if (opt.timing) process.stderr.write(`[timing] ${k}: ${Date.now() - T0}ms` + String.fromCharCode(10)); };
  const pageByName = new Map(pages.map((p) => [p.id, p]));
  const rawToPages = new Map(Object.entries(built.rawToPages));

  // ③ 候选池（缓存里已带隐私标记，这里只做过滤）
  const docs = []; let filtered = 0;
  for (const d of built.rawDocs) {
    if (d.privacy !== 'public' && !includePrivate) { filtered++; continue; }
    docs.push(d);
  }
  // 暂存页只是证据容器，不作为检索单元（否则会改变 avgdl/idf 并挤占结果）
  if (!opt['raw-only']) docs.push(...pages.filter((p) => !p.staging));

  mark('索引就绪'); const N = docs.length || 1;
  const avgdl = docs.reduce((s, d) => s + d.body.length, 0) / N;

  // 大小写不敏感副本：分词时拉丁词已转小写，正文与标题也必须按小写比对
  for (const d of docs) {
    d.bodyLower = d.body.toLowerCase();
    // aliases 并入 titleLower：合并页的原文档名要享受与标题相同的权重（含 TITLE_BOOST）
    d.titleLower = (d.title + ' ' + (d.aliases || []).join(' ')).toLowerCase();
    // 预拼接 aliases：合并页的原文档名只存在于别名里，BM25 必须能命中它
    d.aliasLower = (d.aliases || []).join(' ').toLowerCase();
  }

  // ④ BM25 基础分
  const df = new Map();
  for (const tk of tokens) df.set(tk, docs.filter((d) => countOcc(d.bodyLower, tk) > 0 || d.titleLower.includes(tk)).length);
  const idf = (tk) => Math.log((N - (df.get(tk) || 0) + 0.5) / ((df.get(tk) || 0) + 0.5) + 1);

  const scored = [];
  for (const d of docs) {
    let score = 0; const matched = [];
    for (const tk of tokens) {
      // 词频 = 正文命中 + 标题命中×2 + aliases 命中×3（把一个词当三次，近似字段权重）
      const tf = countOcc(d.bodyLower, tk) + (d.titleLower.includes(tk) ? 2 : 0) + (d.aliasLower.includes(tk) ? 3 : 0);
      if (!tf) continue;
      matched.push(tk);
      const norm = 1 - B + B * (d.body.length / (avgdl || 1));
      score += idf(tk) * (tf * (K1 + 1)) / (tf + K1 * norm);
    }

    // ⑤ 主题覆盖（第二段信号）：与正文命中无关，可救回"正文用词 ≠ 提问用词"的页面
    const kws = [...new Set([...(d.keywords || []), ...(d.aliases || [])])];
    const overlaps = (k, tk) => {
      if (tk === k) return true;
      const cover = (a, b) => a.length >= 2 && b.length >= 2 && a.includes(b) && b.length / a.length >= 0.6;
      if (cover(k, tk) || cover(tk, k)) return true;
      // 容一个错字（"皮质淳" vs "皮质醇"）：只在长词上启用，避免短词乱配
      return k.length >= 3 && tk.length >= 3 && editDistanceAtMost1(k, tk);
    };
    const hits = kws.filter((k) => normalized.includes(k) || tokens.some((tk) => overlaps(k, tk)));
    const strong = kws.filter((k) => normalized.includes(k) || tokens.includes(k) || (normalized.includes(k[0]) && fuzzyHit(k, normalized)));
    // 正文一个词都没命中、主题词也没强命中 → 不进候选
    if (!matched.length && !strong.length) continue;

    if (matched.length && matched.some((tk) => d.titleLower.includes(tk))) score *= TITLE_BOOST;
    // 别名精确命中（查询原文档名）：合并页最强的召回信号，给足权重
    if ((d.aliases || []).some((a) => a && (normalized.includes(a) || a.includes(normalized)))) score *= 2.2;
    // 子页轻微降权：拆页后子页内容更聚焦，容易压过父页；读者要的是主题入口
    if (d.parent) score *= 0.92;
    if (d.kind === 'wiki') score *= PAGE_BOOST;
    // 时效权重：同等相关性下，旧内容降权（不剔除，只调整排序）
    const dateStr = d.kind === 'wiki' ? d.updated : d.added;
    const ageDays = daysSince(dateStr, NOW);
    const fresh = ageDays === null ? 1 : FRESH.floor + (1 - FRESH.floor) * Math.pow(0.5, ageDays / FRESH.halfLifeDays);
    const adjusted = score * (1 - FRESH.weight + FRESH.weight * fresh);
    // 排序 v2：标题精确/覆盖 + 类型信号，最终排序用 rankScore（hk 只做并列项）
    let finalScore = adjusted;
    if (V2 && d.kind === 'wiki') {
      const tOnly = (d.title || '').toLowerCase();
      const titleHits = tokens.filter((tk) => tOnly.includes(tk));
      const titleCov = tokens.length ? titleHits.length / tokens.length : 0;
      const titleExact = normalized && tOnly && (tOnly === normalized || tOnly.includes(normalized) || normalized.includes(tOnly));
      if (V2_FLAGS.title) {
        if (titleExact) finalScore *= 2.2;
        else if (titleCov >= 0.6) finalScore *= 1 + 1.2 * titleCov;
        if (titleCov >= 0.8) finalScore *= 1.15;
      }
      if (V2_FLAGS.type) finalScore *= TYPE_BOOST[d.type] || 1;
    }
    const topicN = kws.length || 1;
    scored.push({
      ...d, rawScore: +score.toFixed(3), baseScore: +adjusted.toFixed(3), rankScore: +finalScore.toFixed(3),
      freshness: +fresh.toFixed(3), ageDays, matchedTerms: matched,
      hk: hits.length, strongHk: strong.length,
      coverage: +(hits.length / topicN).toFixed(3),
      matchedKeywords: hits, strongKeywords: strong, topicTerms: topicN,
    });
  }
  mark('打分完成');
  if (V2_FLAGS.sort) scored.sort((a, b) => b.rankScore - a.rankScore || b.hk - a.hk || b.baseScore - a.baseScore);
  else scored.sort((a, b) => (b.hk > 0) - (a.hk > 0) || b.hk - a.hk || b.baseScore - a.baseScore);


  // ⑥ 组装：页面通道 / 证据通道 + 同源归并
  // 通道分别取 Top：页面与素材不混排，否则素材（继承关键词）会把页面挤出候选窗口
  const top = scored.slice(0, Math.max(K, TOPN));
  const pageHits = scored.filter((d) => d.kind === 'wiki' && !d.staging);   // 暂存页只走证据通道
  const rawHits = scored.filter((d) => d.kind === 'raw');
  const shownPages = pageHits.slice(0, K);
  const shownRaw = rawHits
    .filter((d) => !(rawToPages.get(d.id) || []).some((pn) => shownPages.some((p) => p.id === pn)))
    .slice(0, Math.max(3, Math.ceil(K / 2)));

  // 越界判定：查询里出现"库外话题"的词（眼科/冰箱/品牌/股票…）→ 直接判超范围
  const OUT_SCOPE = cfg.retrieval?.outOfScope || [];
  const scopeHit = OUT_SCOPE.find((t) => normalized.includes(t));
  const outOfScope = Boolean(scopeHit);
  // 可用性只在页面上判定：素材继承的关键词集合太宽，容易误判
  const pageTop = scored.slice(0, TOPN).filter((d) => d.kind === "wiki");
  const bestHk = pageTop.length ? Math.max(...pageTop.map((d) => d.strongHk)) : 0;
  const sufficient = !outOfScope && pageTop.some((d) => (d.strongHk >= 1 || d.hk >= 2) && (COV_MIN <= 0 || d.coverage >= COV_MIN));
  const best = top[0] || null;

  const shape = (d) => ({
    kind: d.kind, id: d.id, title: d.title, score: d.baseScore, rawScore: d.rawScore,
    rankScore: d.rankScore, type: d.type || null,
    parent: d.parent || null,
    hk: d.hk, strongHk: d.strongHk, coverage: d.coverage,
    matchedKeywords: d.matchedKeywords, strongKeywords: d.strongKeywords,
    freshness: d.freshness, ageDays: d.ageDays === null ? null : Math.round(d.ageDays),
    matchedTerms: d.matchedTerms.length,
    file: d.file,
    snippet: (d.body.split('\n').find((l) => l.trim() && d.matchedTerms.some((tk) => l.includes(tk))) || d.body.slice(0, 120)).trim().slice(0, 160),
  });

  console.log(JSON.stringify({
    query: rawQ,
    normalized,
    queryTokens: tokens,
    privacyFilter: includePrivate ? 'off（含 private）' : 'on（仅 public）',
    filteredByPrivacy: filtered,
    sufficient,
    sufficientWhy: outOfScope
      ? `查询涉及库外话题（${scopeHit}），按超范围拒答`
      : (sufficient ? '存在可用依据（强命中或双命中）'
        : (scored.some((d) => d.hk > 0) ? '只有弱命中，未达拒答阈值' : '没有任何候选命中页面主题词')),
    coverage: best ? best.coverage : 0,
    maxCoverage: scored.length ? Math.max(...scored.map((d) => d.coverage)) : 0,
    maxHk: scored.length ? Math.max(...scored.map((d) => d.hk)) : 0,
    maxStrongHk: scored.length ? Math.max(...scored.map((d) => d.strongHk)) : 0,
    topScore: best ? best.baseScore : 0,
    pages: shownPages.map(shape),
    evidence: shownRaw.map(shape),
    // 兼容旧调用方：合并列表（页面在前）
    hits: [...shownPages, ...shownRaw].map(shape),
    ...(opt.debug ? {
      debug: {
        语料文档数: N, 候选数: scored.length, 候选召回TopN: TOPN,
        平均文档长度: Math.round(avgdl), 查询词数: tokens.length,
        词频表: Object.fromEntries(tokens.map((tk) => [tk, { df: df.get(tk) || 0, idf: +idf(tk).toFixed(3) }])),
        权重: { k1: K1, b: B, 标题: TITLE_BOOST, 页面: PAGE_BOOST, 时效: FRESH },
        候选前10: top.slice(0, 10).map((d) => ({
          id: d.id, kind: d.kind, rawScore: d.rawScore, score: d.baseScore,
          hk: d.hk, strongHk: d.strongHk, coverage: d.coverage,
          freshness: d.freshness, matchedKeywords: d.matchedKeywords,
        })),
      },
    } : {}),
    totalHits: scored.length,
  }, null, 2));

  // 检索日志（--log）：每次查询追加一行，供线上复盘与归因
  if (opt.log) {
    const logPath = path.join(cfg.root, 'review', '检索日志.jsonl');
    fs.mkdirSync(path.dirname(logPath), { recursive: true });
    fs.appendFileSync(logPath, JSON.stringify({
      ts: new Date().toISOString(),
      query: rawQ, normalized, tokens,
      sufficient,
      why: sufficient ? 'ok' : (scored.some((d) => d.hk > 0) ? 'weak-hit-only' : 'no-topic-hit'),
      topScore: best ? best.baseScore : 0,
      maxHk: scored.length ? Math.max(...scored.map((d) => d.hk)) : 0,
      maxStrongHk: scored.length ? Math.max(...scored.map((d) => d.strongHk)) : 0,
      filteredByPrivacy: filtered, candidates: scored.length,
      top: top.slice(0, 5).map((d) => ({ id: d.id, kind: d.kind, score: d.baseScore, hk: d.hk, strongHk: d.strongHk })),
    }) + '\n', 'utf8');
  }
}
// ---------------------------------------------------------------- serve（批量/常驻）
// 索引只建一次，查询在进程内完成：避免每次 CLI 启动 + 反序列化 4MB 缓存的开销。
function cmdServe(args) {
  const { pos, opt } = parseArgs(args);
  const cfg = loadCorpus(pos[0] || die('需要知识库目录'));
  const batch = opt.batch ? (path.isAbsolute(opt.batch) ? opt.batch : path.join(cfg.root, opt.batch)) : null;
  if (!batch || !fs.existsSync(batch)) die('需要 --batch <问题清单，每行一条>');
  const questions = fs.readFileSync(batch, 'utf8').split('\n').map((s) => s.trim()).filter(Boolean);
  const t0 = Date.now();
  PREBUILT_INDEX = buildIndex(cfg);
  const tBuild = Date.now() - t0;
  const times = [];
  const results = [];
  for (const q of questions) {
    const t = Date.now();
    const logs = [];
    const origLog = console.log;
    console.log = (...a) => logs.push(a.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join(' '));
    try { cmdQuery([pos[0], q, '--k', String(opt.k || 5)]); } finally { console.log = origLog; }
    times.push(Date.now() - t);
    try { results.push({ q, ...JSON.parse(logs.join('\n')) }); } catch { results.push({ q, raw: logs.join('\n') }); }
  }
  times.sort((a, b) => a - b);
  PREBUILT_INDEX = null;
  console.log(JSON.stringify({
    查询数: questions.length,
    建索引毫秒: tBuild,
    'P50(ms)': times[Math.floor(times.length * 0.5)] ?? 0,
    'P95(ms)': times[Math.floor(times.length * 0.95)] ?? times[times.length - 1] ?? 0,
    均值毫秒: +(times.reduce((a, b) => a + b, 0) / Math.max(1, times.length)).toFixed(1),
    结果: opt.out ? undefined : results.slice(0, 3),
  }, null, 2));
  if (opt.out) {
    const p = path.isAbsolute(opt.out) ? opt.out : path.join(cfg.root, opt.out);
    fs.writeFileSync(p, JSON.stringify(results, null, 2), 'utf8');
  }
}

function cmdRead(args) {
  const { pos } = parseArgs(args);
  const dir = pos[0] || die('需要知识库目录');
  const target = pos[1] || die('需要名称');
  const cfg = loadCorpus(dir);
  for (const d of ['wiki', 'maps', 'entities', 'raw']) {
    const hit = walk(path.join(cfg.root, d)).find((f) => path.basename(f, '.md') === target
      || path.basename(f, '.md').startsWith(target));
    if (hit) {
      console.log(JSON.stringify({ file: rel(cfg.root, hit), content: fs.readFileSync(hit, 'utf8').slice(0, 60000) }, null, 2));
      return;
    }
  }
  die(`找不到：${target}`);
}

// ---------------------------------------------------------------- verify
function parsePage(text) {
  const m = text.match(/^---\n([\s\S]*?)\n---\n?/);
  const fm = m ? m[1] : '';
  const body = m ? text.slice(m[0].length) : text;
  const get = (k) => (fm.match(new RegExp(`^${k}:\\s*(.+)$`, 'm')) || [])[1];
  return { fm, body, get };
}

function cmdVerify(args) {
  // 脱敏库：校验时把打码内容还原成原文比对（只在内存）
  let REDACT_IDX = null;
  const { pos } = parseArgs(args);
  const cfg = loadCorpus(pos[0] || die('需要知识库目录'));
  const manifest = readJSON(cfg._manifestPath, { items: [] });
  const byId = new Map(manifest.items.map((i) => [i.id, i]));
  const pages = walk(path.join(cfg.root, 'wiki'));
  const navPages = walk(path.join(cfg.root, 'maps')).concat(walk(path.join(cfg.root, 'entities')));
  const rawFiles = walk(path.join(cfg.root, 'raw'));

  const linkTargets = new Set();
  for (const f of pages.concat(navPages)) linkTargets.add(path.basename(f, '.md'));
  for (const f of rawFiles) {
    const base = path.basename(f, '.md');
    linkTargets.add(base);
    const m = base.match(/^[A-Z]\d{3}/);
    if (m) linkTargets.add(m[0]);
  }

  const errors = []; const warnings = [];
  const idRe = new RegExp(cfg.idPattern, 'g');
  const REQUIRED = ['title', 'type', 'status', 'updated'];

  for (const f of pages.concat(navPages)) {
    const r = rel(cfg.root, f);
    const text = fs.readFileSync(f, 'utf8');
    if (REDACT_IDX === null) {
      REDACT_IDX = loadRedactMap(cfg.root);   // 惰性加载（只读映射表，不写盘）
      // 策略是「对外」但还没脱敏 → 提示先处理，避免带明文外发
      if (!REDACT_IDX && (cfg.sensitive?.mode === 'public')) {
        warnings.push(`敏感策略为 public，但库尚未脱敏：先跑 node redact.mjs apply ${cfg.root}`);
      }
    }
    const { fm, body, get } = parsePage(text);
    if (!fm) { errors.push(`${r}: 缺 frontmatter`); continue; }
    const isNav = /^type:\s*(map|index)\s*$/m.test(fm) || (!/「[^」]+」/.test(body) && !new RegExp(`（${cfg.idPattern}）`).test(body));
    for (const k of REQUIRED) if (!get(k)) errors.push(`${r}: frontmatter 缺 ${k}`);
    if (!isNav && !get('sources')) errors.push(`${r}: 缺 sources`);

    const srcs = [...((get('sources') || '').match(idRe) || [])];
    for (const s of srcs) {
      const it = byId.get(s);
      if (!it) errors.push(`${r}: 来源 ${s} 不在 manifest`);
      else if (it.privacy !== 'public') errors.push(`${r}: 来源 ${s} 的 privacy=${it.privacy}，不得入页`);
    }

    for (const m of body.matchAll(/「([^」]{2,300})」/g)) {
      const q = m[1].replace(/\s+/g, ' ').trim();
      let ok = false;
      for (const s of srcs) {
        const it = byId.get(s);
        if (!it) continue;
        const raw = maskText(fs.readFileSync(path.join(cfg.root, it.file), 'utf8'), REDACT_IDX).replace(/\s+/g, ' ');
        if (raw.includes(maskText(q, REDACT_IDX))) { ok = true; break; }
      }
      // 脱敏库存在固有损失：引用如果是原文的子串（如 16.0.22 ⊂ 172.16.0.22），打码后子串关系断裂，
      // 无法自动修复，因此这时降级为 warning，由人工确认。
      if (!ok) (REDACT_IDX ? warnings : errors).push(`${r}: 引用不在任何声明来源中：${q.slice(0, 40)}…`);
    }

    for (const m of body.matchAll(/\[\[([^\]|#]+)/g)) {
      const t = m[1].trim();
      const ok = linkTargets.has(t)
        || fs.existsSync(path.join(cfg.root, `${t}.md`))
        || fs.existsSync(path.join(cfg.root, 'wiki', `${t}.md`));
      if (!ok) errors.push(`${r}: 断链 [[${t}]]`);
    }

    // 骨架校验：按 type 检查必需小节（corpus.json.skeletonLevel 控制 off/warn/error）
    // 只认 type，不靠"有没有引用"的启发式——否则刚起草、还没加引用的页面会被当成导航页漏检
    const skLevel = cfg.skeletonLevel || 'off';
    const pgType = (get('type') || '').trim();
    // 只校验「wiki 下的内容页」：暂存页（待整合素材）用 record 形态，但骨架是清单+证据，不是 record 六节；
    // 导航页在 maps/entities 下；private 索引页不对读者可见。这三类都跳过，否则会淹没真问题。
    const inWiki = path.resolve(f).startsWith(path.resolve(cfg.root, 'wiki'));
    const isStaging = path.basename(f, '.md').includes('·待整合素材');
    const isPrivate = (get('status') || '').trim() === 'private';
    // 拆页产物不适用完整骨架：子页（有 parent）是主题切面，父页（有「子页导航」）把边界/细节移走了
    const isChildPage = Boolean((get('parent') || '').trim());
    const isSplitParent = body.includes('## 子页导航');
    if (skLevel !== 'off' && pgType && pgType !== 'map' && inWiki && !isStaging && !isPrivate && !isChildPage && !isSplitParent) {
      const sk = (cfg.pageSkeletons || {})[pgType];
      const report = (msg) => (skLevel === 'error' ? errors : warnings).push(msg);
      if (!sk) report(`${r}: type=${pgType} 不在六类骨架中`);
      else {
        const heads = [...body.matchAll(/^##\s+(.+)$/gm)].map((m) => m[1].trim());
        for (const sec of sk) {
          const ok = heads.some((h) => sec.some((name) => h === name || h.startsWith(name)));
          if (!ok) report(`${r}: 骨架缺「${sec[0]}」（type=${pgType}）`);
        }
      }
    }

    const lines = text.split('\n').length;
    if (lines > 300) warnings.push(`${r}: ${lines} 行，超过 300 行应拆分`);
    else if (lines > 200 && !text.includes('为什么不拆页')) warnings.push(`${r}: ${lines} 行（200–300），需写「为什么不拆页」`);
  }

  console.log(JSON.stringify({ name: cfg.name, root: path.resolve(cfg.root), raw: manifest.items.length,
    pages: pages.length + navPages.length, errors, warnings }, null, 2));
  process.exit(errors.length ? 1 : 0);
}

// ---------------------------------------------------------------- stale 巡检
// 页面超过 N 个月没动，且同域有更多更新的未引用素材 → 建议标记为 stale
function cmdStale(args) {
  const { pos, opt } = parseArgs(args);
  const cfg = loadCorpus(pos[0] || die('需要知识库目录'));
  const months = Number(opt.months || 6);
  const write = Boolean(opt.write);
  const manifest = readJSON(cfg._manifestPath, { items: [] });
  const now = Date.now();
  const rows = [];
  for (const f of walk(path.join(cfg.root, 'wiki'))) {
    const t = fs.readFileSync(f, 'utf8');
    const fm = (t.match(/^---\n([\s\S]*?)\n---/) || [])[1] || '';
    const get = (k) => (fm.match(new RegExp(`^${k}:\\s*(.+)$`, 'm')) || [])[1] || '';
    const dateStr = get('lastMerged') || get('updated');
    const ageDays = daysSince(dateStr, now);
    if (ageDays === null) continue;
    const sources = new Set(get('sources').match(/[A-Z]\d{3}/g) || []);
    const domain = get('topics').replace(/^\[|\]$/g, '').split(',')[0].trim();
    const freshUnused = manifest.items.filter((i) => {
      if (i.privacy !== 'public' || sources.has(i.id) || (i.domain || '') !== domain) return false;
      const a = daysSince(i.added, now);
      return a !== null && a < ageDays - 30;
    });
    if (ageDays > months * 30 && freshUnused.length >= 3) {
      rows.push({ page: path.basename(f, '.md'), ageDays: Math.round(ageDays), domain, freshUnused: freshUnused.length, ids: freshUnused.slice(0, 5).map((x) => x.id) });
    }
  }
  if (write && rows.length) {
    for (const r of rows) {
      const fp = walk(path.join(cfg.root, 'wiki')).find((p) => path.basename(p, '.md') === r.page);
      if (!fp) continue;
      const t = fs.readFileSync(fp, 'utf8');
      if (/^status:\s*stale\s*$/m.test(t)) continue;
      fs.writeFileSync(fp, t.replace(/^status:\s*.+$/m, 'status: stale'), 'utf8');
    }
  }
  console.log(JSON.stringify({
    检查门限月数: months, 命中页面数: rows.length, 已写回: write,
    明细: rows.sort((a, b) => b.freshUnused - a.freshUnused),
  }, null, 2));
}

// ---------------------------------------------------------------- nebula
// 星云检索可视化：把库导出成一个自包含 HTML（节点/边/预置查询，可拖拽旋转、缩放看细节）。
// 实现在 export-nebula.mjs，这里只做参数转发，保证「一条命令出图」。
function cmdNebula(args) {
  const { pos, opt } = parseArgs(args);
  const dir = pos[0] || die('用法: node jwiki.mjs nebula <库> [--out 文件] [--name 名称] [--queries "a|b"]');
  if (!fs.existsSync(path.join(dir, 'corpus.json'))) die(`不是知识库：${dir}`);
  const here = path.dirname(fileURLToPath(import.meta.url));
  const out = opt.out || path.join(dir, 'review', '星云.html');
  fs.mkdirSync(path.dirname(path.resolve(out)), { recursive: true });
  const a = [path.join(here, 'export-nebula.mjs'), dir, '--out', out];
  if (opt.name) a.push('--name', String(opt.name));
  if (opt.queries) a.push('--queries', String(opt.queries));
  const r = spawnSync(process.execPath, a, { stdio: 'inherit' });
  process.exit(r.status ?? 0);
}

// ---------------------------------------------------------------- main
const commands = {
  init: cmdInit, adopt: cmdAdopt, add: cmdAdd, classify: cmdClassify, plan: cmdPlan,
  review: cmdReview, apply: cmdApply, list: cmdList, status: cmdStatus,
  query: cmdQuery, read: cmdRead, verify: cmdVerify, stale: cmdStale, serve: cmdServe,
  nebula: cmdNebula,
};
const { pos } = parseArgs(process.argv.slice(2));
const cmd = pos[0];
if (!cmd || !commands[cmd]) {
  console.error(`Jwiki CLI
用法：node jwiki.mjs <命令> ...
命令：${Object.keys(commands).join(' / ')}`);
  process.exit(2);
}
commands[cmd](process.argv.slice(3));












