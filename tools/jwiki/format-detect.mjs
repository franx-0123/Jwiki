// 内容形态识别：从正文反推"该用哪套文档骨架"，输出打分、理由与置信度。
// 设计原则：只用可解释的语言信号；分不出时退回通用骨架并标记 needsReview，绝不硬猜。
// 用法: node format-detect.mjs <corpusDir> [--compare]   （--compare 与页面已声明的 type 对比）
import fs from 'node:fs';
import path from 'node:path';

const [, , dir, flag] = process.argv;
if (!dir) { console.error('用法: node format-detect.mjs <corpusDir> [--compare]'); process.exit(2); }

function walk(d, out = []) {
  if (!fs.existsSync(d)) return out;
  for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    const p = path.join(d, e.name);
    if (e.isDirectory()) walk(p, out); else if (e.name.endsWith('.md')) out.push(p);
  }
  return out;
}

// 七类形态。每类给出"语言指纹"，命中即加分，并记录理由。
const TYPES = {
  procedure: {
    label: '操作流程（SOP）',
    skeleton: ['概述', '前提条件', '操作步骤', '参数说明', '结果验证', '常见问题', '相关文档', '来源'],
    signals: [
      [/步骤|第[一二三四五六七八九十\d]+步|先把?.*再把?|接着|然后/, 3, '出现步骤词'],
      [/操作|用法|用量|温度|时长|频次|剂量|参数/, 3, '出现操作/参数词'],
      [/禁忌|不要|避免|不适合|停止|前提|准备/, 2, '出现前提/禁忌'],
      [/^(-|\*)\s+/m, 1, '有列表'],
    ],
    structure: (b) => {
      const steps = (b.match(/^\s*\d+[.、)]\s+/gm) || []).length;
      return steps >= 3 ? { score: 5, why: `编号步骤 ${steps} 条` } : { score: 0 };
    },
  },
  metric: {
    label: '指标解读',
    skeleton: ['概述', '参考范围与分级', '为什么会异常', '怎么处理', '什么时候必须就医', '常见问题', '相关文档', '来源'],
    signals: [
      [/\d+(\.\d+)?\s*(mmol|mmHg|mg|μg|ng|g|%|U\/L|μmol|℃)/g, 3, '数值+单位'],
      [/正常|偏高|偏低|临界|目标值|参考范围|阈值|上限|下限/, 3, '阈值/范围词'],
      [/指标|化验|检测|报告单|分级/, 2, '指标词'],
      [/～|~|-|至|±/, 1, '范围符'],
    ],
    structure: (b) => {
      const nums = (b.match(/\d+(\.\d+)?\s*(mmol|mmHg|mg|%|U\/L|μmol)/g) || []).length;
      return nums >= 4 ? { score: 4, why: `量化表述 ${nums} 处` } : { score: 0 };
    },
  },
  decision: {
    label: '决策/选型',
    skeleton: ['概述', '判断条件', '选项对比', '推荐路径', '反例与边界', '相关文档', '来源'],
    signals: [
      [/怎么选|该选哪个|选哪个|哪个更好|该怎么挑|取决于|问自己/, 4, '选型问句'],
      [/如果.*就|假如.*则|条件|取舍|权衡|对比|选哪种|该不该|要不要/, 2, '条件/取舍词'],
      [/判断条件|选项对比|推荐路径|反例与边界/, 3, '决策结构词'],
      [/方案[AB一二]|选项|备选|优缺点|成本|收益/, 2, '多方案词'],
      [/决策|选型|路线|策略/, 2, '决策词'],
    ],
    structure: (b) => {
      const conds = (b.match(/如果|假如|若/g) || []).length;
      const rows = (b.match(/^\|/gm) || []).length;
      let s = 0; const why = [];
      if (conds >= 3) { s += 3; why.push(`条件句 ${conds} 处`); }
      if (rows >= 6) { s += 3; why.push(`对比表 ${rows} 行`); }
      return why.length ? { score: s, why: why.join('、') } : { score: 0 };
    },
  },
  index: {
    label: '索引/清单',
    skeleton: ['用途', '索引表', '未收录', '相关文档', '来源'],
    signals: [
      [/索引|清单|一览|对照表|目录|汇总/, 3, '索引词'],
      [/^\|.*\|$/m, 2, '有表格'],
      [/待建|待补|未收录/, 1, '待补标记'],
    ],
    structure: (b) => {
      const rows = (b.match(/^\|/gm) || []).length;
      const shortLines = b.split('\n').filter((l) => /^[-*]\s+/.test(l) && l.length < 40).length;
      let s = 0; const why = [];
      if (rows >= 5) { s += 5; why.push(`表格 ${rows} 行`); }
      if (shortLines >= 5) { s += 3; why.push(`短条目 ${shortLines} 条`); }
      return why.length ? { score: s, why: why.join('、') } : { score: 0 };
    },
  },
  record: {
    label: '原始记录/原文',
    skeleton: ['用途', '原文', '导读', '与现代视角的对照', '疑点', '来源'],
    signals: [
      [/原文|摘录|节选|古籍|文献|出处/, 3, '原文/摘录词'],
      [/^##\s*问|^##\s*答|问[:：]|答[:：]/, 3, '问答结构'],
      [/我(问|说|觉得|当时)|对话/, 2, '第一人称/对话'],
      [/复盘|总结|回顾|教训|改进|事后/, 3, '复盘词'],
      [/时间线|经过|当时|随后|后来/, 2, '时序词'],
      [/\d{4}[-年]\d{1,2}[-月]\d{1,2}/, 1, '具体日期'],
      [/^#{1,6}\s/m, 1, '有标题结构'],
    ],
    structure: (b) => {
      const dates = new Set((b.match(/\d{4}[-年]\d{1,2}[-月]\d{1,2}/g) || [])).size;
      const qa = (b.match(/^##\s*[问答]/gm) || []).length;
      let s = 0; const why = [];
      if (dates >= 3) { s += 3; why.push(`不同日期 ${dates} 个`); }
      if (qa >= 2) { s += 3; why.push(`问答小节 ${qa} 个`); }
      return why.length ? { score: s, why: why.join('、') } : { score: 0 };
    },
  },
  concept: {
    label: '概念/机制',
    skeleton: ['概述', '关键结论', '工作原理', '边界与例外', '常见误解', '相关文档', '来源'],
    signals: [
      [/因为|所以|导致|机制|原理|本质|通路|回路|链条/, 2, '因果/机制词'],
      [/→|->/, 2, '因果箭头'],
      [/\b[A-Z]{2,6}\b/, 1, '术语缩写'],
      [/定义|指的是|所谓/, 1, '定义句式'],
    ],
    structure: (b) => {
      const because = (b.match(/因为|导致|机制|原理|通路/g) || []).length;
      const arrows = (b.match(/→/g) || []).length;
      let s = 0; const why = [];
      if (because >= 5) { s += 3; why.push(`机制词 ${because} 处`); }
      if (arrows >= 2) { s += 2; why.push(`因果链 ${arrows} 处`); }
      return why.length ? { score: s, why: why.join('、') } : { score: 0 };
    },
  },
};

function detect(text, title = '') {
  const body = text;
  const scores = [];
  for (const [type, def] of Object.entries(TYPES)) {
    let s = 0; const reasons = [];
    for (const [re, w, why] of def.signals) {
      const flags = re.global ? re.flags : re.flags + 'g';
      const rx = new RegExp(re.source, flags);
      const hits = (body.match(rx) || []).length;
      if (hits > 0) {
        const add = Math.min(3, hits) * w;
        s += add;
        reasons.push(`${why}×${hits} → +${add}`);
      }
    }
    // 指标类的硬门槛：正文必须真的在谈某个指标，否则数字再多也只是操作参数
    if (type === 'metric' && !/指标|化验|检测|报告单|血脂|血糖|血压|尿酸|激素|胆固醇|糖化/.test(body)) s = Math.round(s * 0.35);
    const st = def.structure(body);
    if (st.score) { s += st.score; reasons.push(`${st.why} → +${st.score}`); }
    scores.push({ type, label: def.label, score: s, reasons });
  }
  scores.sort((a, b) => b.score - a.score);
  const top = scores[0], second = scores[1];
  const weak = top.score < 6;   // 信号太弱才回退，不因为分差小就丢弃判断
  const margin = top.score - second.score;
  // 置信度 = 与第二名的相对差距（不以自身分数为分母，否则高分页永远不够自信）
  const confidence = top.score < 6 ? 0 : Math.min(1, margin / Math.max(6, second.score));
  return {
    type: confidence >= 0.15 && !weak ? top.type : 'concept',
    label: confidence >= 0.15 && !weak ? top.label : TYPES.concept.label + '（回退）',
    needsReview: weak || confidence < 0.15,
    confidence: +confidence.toFixed(2),
    scores: scores.map((s) => ({ type: s.type, score: s.score })),
    reasons: top.reasons,
    margin,
  };
}

// ---- 与页面声明的 type 对比 ----
const ALIAS = { mechanism: 'concept', intervention: 'procedure', symptom: 'metric', entity: 'index', map: 'index' };

if (flag === '--compare') {
  const rows = [];
  for (const f of walk(path.join(dir, 'wiki'))) {
    const raw = fs.readFileSync(f, 'utf8');
    const m = raw.match(/^---\n([\s\S]*?)\n---\n?/);
    const fm = m ? m[1] : '';
    const body = m ? raw.slice(m[0].length) : raw;
    const declared = ((fm.match(/^type:\s*(.+)$/m) || [])[1] || '').trim();
    const title = ((fm.match(/^title:\s*(.+)$/m) || [])[1] || '').trim();
    const d = detect(body, title);
    const expected = ALIAS[declared] || declared;
    rows.push({ name: path.basename(f, '.md'), declared, expected, detected: d.type, conf: d.confidence, agree: d.type === expected, scores: d.scores });
  }
  const agree = rows.filter((r) => r.agree).length;
  console.log(JSON.stringify({
    页面数: rows.length,
    一致: agree,
    一致率: +((agree / rows.length) * 100).toFixed(1),
    需人工复核: rows.filter((r) => r.conf < 0.15).length,
  }, null, 2));
  console.log('\n不一致的页面：');
  for (const r of rows.filter((x) => !x.agree)) {
    console.log(`  ${r.name}\n     声明=${r.declared}(${r.expected})  识别=${r.detected}  置信=${r.conf}  ${r.scores.slice(0, 3).map((s) => s.type + ':' + s.score).join(' ')}`);
  }
  console.log('\n各形态分布：');
  const dist = {};
  for (const r of rows) dist[r.detected] = (dist[r.detected] || 0) + 1;
  for (const [k, v] of Object.entries(dist).sort((a, b) => b[1] - a[1])) console.log(`  ${TYPES[k]?.label || k}: ${v}`);
  process.exit(0);
}

// ---- 单条素材检测 ----
const target = flag;
if (target) {
  const body = fs.readFileSync(target, 'utf8').replace(/^---\n[\s\S]*?\n---\n?/, '');
  console.log(JSON.stringify(detect(body), null, 2));
}
