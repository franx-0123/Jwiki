// 人工审核后的关键词表：把自动抽取的结果替换成按页面内容定的词。
// 目的：去掉元信息词（"未经文献""指南为准"）、句子片段（"让结晶逐步溶解"）与串题词（热敷页混入"抗体"）。
// 用法: node curated-keywords.mjs <corpusDir> [--dry-run]
import fs from 'node:fs';
import path from 'node:path';

const [, , dir, ...rest] = process.argv;
if (!dir) { console.error('用法: node curated-keywords.mjs <corpusDir> [--dry-run]'); process.exit(2); }
const DRY = rest.includes('--dry-run');

// 页名 → 关键词（每个 6-8 个，覆盖"主题 + 该页特有机制 + 可检索实体"）
const CURATED = {
  'HPA轴与皮质醇节律': ['HPA轴', '皮质醇', '皮质醇节律', 'ACTH', '束状带', '海马', '昼夜节律'],
  '睡眠-深度睡眠与修复': ['睡眠', '深度睡眠', '慢波睡眠', 'REM', '生长激素', '清运'],
  '昼夜节律与光照': ['昼夜节律', '光照', '主钟', '外周子钟', '褪黑素', '蓝光', 'SCN'],
  '交感副交感与迷走神经': ['交感神经', '副交感', '迷走神经', '肾上腺素', '乙酰胆碱', '张力'],
  '肠道菌群与肠漏': ['肠道菌群', '肠漏', '黏液层', 'sIgA', '生态位', '丁酸', '抗性淀粉'],
  '低度炎症与NF-κB': ['低度炎症', 'NF-κB', 'hs-CRP', 'IL-6', 'TNF-α', 'PAMP', 'DAMP'],
  '线粒体与自噬': ['线粒体', '自噬', '线粒体自噬', 'PINK1', 'Parkin', 'mTOR', '溶酶体'],
  '胰岛素抵抗与血糖': ['胰岛素抵抗', '血糖', '胰岛素受体', 'IRS-1', '空腹血糖', '脂解'],
  '甲状腺与激素轴': ['甲状腺', '激素轴', 'TSH', 'T3', 'T4', '尿碘', '结节'],

  '蛋白质与增肌': ['蛋白质', '增肌', '氨基酸', '亮氨酸', '训练后', '碳水'],
  '微量营养素-镁锌': ['镁', '锌', '微量营养素', '吸收', '植酸', '螯合'],
  'Omega3与鱼油': ['Omega-3', '鱼油', 'EPA', 'DHA', 'ALA', 'omega-6'],
  '膳食纤维与丁酸': ['膳食纤维', '丁酸', '抗性淀粉', '发酵', '菊粉', '短链脂肪酸'],
  '精制碳水与升糖': ['精制碳水', '升糖', 'GI', '糖醇', '赤藓糖醇', '阿斯巴甜', '胰岛素'],
  '补剂清单与证据强度': ['补剂', '证据强度', 'NMN', '剂量', '原文主张', '循证'],

  '艾灸-穴位与操作规范': ['艾灸', '穴位', '足三里', '涌泉', '操作规范', '艾烟', '烫伤'],
  '热敷-腹部与副交感': ['热敷', '腹部', '副交感', '血流', '平滑肌', '温度'],
  '经络与五输穴索引': ['经络', '五输穴', '井穴', '荥穴', '输穴', '合穴', '穴位表'],
  '体质辨证': ['体质', '阴虚', '湿热', '气虚', '阳虚', '辨证'],

  '成人痘的机制': ['成人痘', '皮脂腺', '角化', '毛囊', '雄激素', '炎症', 'NF-κB'],
  '湿疹皮炎与皮肤屏障': ['湿疹', '皮炎', '皮肤屏障', '角质层', '皮脂膜', '瘙痒', '保湿'],
  '脱发与头皮': ['脱发', '头皮', '毛囊', '毛母细胞', '角蛋白', '生长期', '激素'],
  '皮肤老化与胶原': ['皮肤老化', '胶原蛋白', '弹性蛋白', '糖化', '紫外线', '颈纹'],

  '胚胎着床与免疫耐受': ['胚胎着床', '免疫耐受', '着床窗口', 'Treg', '孕激素', '滋养层', '内膜'],
  '试管流程与费用': ['试管流程', '促排卵', '夜针', '取卵', '胚胎移植', '费用', 'HCG'],

  '血脂与动脉斑块': ['血脂', '动脉斑块', '胆固醇', 'LDL', '他汀', '泡沫细胞', 'LPL'],
  '尿酸与痛风': ['尿酸', '痛风', '血尿酸', '嘌呤', '排泄', '结晶'],
  '内脏脂肪与减脂机制': ['内脏脂肪', '减脂', '脂解', '胰岛素', '热量缺口', 'FFA'],

  '五行大义': ['五行大义', '五行', '相生', '相克', '体性', '导读'],
  '中医基础理论原文': ['中医基础理论', '阴阳', '五行', '经络', '脏腑', '原文节选'],

  '保险团队管理与增员': ['保险团队管理', '增员', '优增', '入职跟进', '六段流程', '促成', '首单'],
  '客户沟通与异议处理': ['客户沟通', '异议处理', '邀约', '话术', '自我怀疑', '外部偏见'],
  '商业调研笔记': ['商业调研', '六个必查面', '注册资本', '股权', '关键人', '尽调'],
  '行业研究-算力与电力': ['算力', '电力', '绿电直供', '智算中心', '电价', '商业模式'],
};

function walk(d, out = []) {
  if (!fs.existsSync(d)) return out;
  for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    const p = path.join(d, e.name);
    if (e.isDirectory()) walk(p, out); else if (e.name.endsWith('.md')) out.push(p);
  }
  return out;
}

const files = walk(path.join(dir, 'wiki'));
let changed = 0; const missing = [];
const report = [];
for (const f of files) {
  const name = path.basename(f, '.md');
  const kw = CURATED[name];
  if (!kw) { missing.push(name); continue; }
  const raw = fs.readFileSync(f, 'utf8');
  const m = raw.match(/^---\n([\s\S]*?)\n---\n?/);
  if (!m) { missing.push(`${name}（无 frontmatter）`); continue; }
  const lines = m[1].split('\n');
  const kwLine = `keywords: [${kw.join(', ')}]`;
  const idx = lines.findIndex((l) => /^keywords:/.test(l));
  const oldLine = idx >= 0 ? lines[idx] : '(无)';
  if (idx >= 0) lines[idx] = kwLine; else {
    const tIdx = lines.findIndex((l) => /^topics:/.test(l));
    if (tIdx >= 0) lines.splice(tIdx + 1, 0, kwLine); else lines.push(kwLine);
  }
  report.push({ name, old: oldLine.replace(/^keywords:\s*/, ''), now: kw.join(', ') });
  if (!DRY) fs.writeFileSync(f, `---\n${lines.join('\n')}\n---\n\n${raw.slice(m[0].length)}`, 'utf8');
  changed++;
}
for (const r of report) console.log(`${r.name.padEnd(22)} ${r.now}`);
console.log(`\n${DRY ? '（dry-run）' : ''}已更新 ${changed} 页${missing.length ? `；未覆盖 ${missing.length} 页：${missing.join('、')}` : ''}`);
