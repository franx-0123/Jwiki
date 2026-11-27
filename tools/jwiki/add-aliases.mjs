// 给页面补 aliases（别名/口语说法），供检索的"主题覆盖"与拒答判据使用。
// 用法: node add-aliases.mjs <corpusDir> [--dry-run]
import fs from 'node:fs';
import path from 'node:path';

const [, , dir, ...rest] = process.argv;
if (!dir) { console.error('用法: node add-aliases.mjs <corpusDir> [--dry-run]'); process.exit(2); }
const DRY = rest.includes('--dry-run');

// 页名 → 别名（口语说法、常见同义词、简称）。只收"同一主题的不同叫法"，不收近邻概念。
const ALIASES = {
  'HPA轴与皮质醇节律': ['皮质醇', '压力激素', '激素紊乱', '压力大', 'cortisol', 'HPA'],
  '睡眠-深度睡眠与修复': ['睡不好', '失眠', '睡不着', '睡不够', '睡够', '疲劳', '白天累', '午睡', '午休', 'deep sleep', 'sleep'],
  '昼夜节律与光照': ['生物钟', '作息', '晒太阳', '蓝光', '看手机', '手机', '情绪低落', '季节性', '冬天'],
  '交感副交感与迷走神经': ['交感', '迷走', '心跳快', '心慌', '紧张', '心率变异性', '自主神经', 'vagus', 'vagus nerve'],
  '肠道菌群与肠漏': ['菌群', '肠道', '肠漏', '益生菌', '肠子', '便溏', '拉肚子', 'gut', 'microbiome', 'leaky gut'],
  '低度炎症与NF-κB': ['慢性炎症', '发炎', '炎症指标', '抗炎', '促炎', 'inflammation', 'chronic inflammation'],
  '线粒体与自噬': ['细胞能量', '自噬', '清理垃圾', '空腹', '断食', 'autophagy', 'mitochondria'],
  '胰岛素抵抗与血糖': ['血糖', '胰岛素', '饭后困', 'insulin', 'insulin resistance'],
  '甲状腺与激素轴': ['甲状腺', '甲减', '甲亢', 'TSH', '碘', 'thyroid'],
  '蛋白质与增肌': ['蛋白', '增肌', '长肌肉', '氨基酸', 'protein'],
  '微量营养素-镁锌': ['镁', '锌', '微量元素', 'magnesium', 'zinc'],
  'Omega3与鱼油': ['鱼油', '欧米伽3', 'EPA', 'DHA', 'omega-3', 'fish oil'],
  '膳食纤维与丁酸': ['纤维', '益生元', '丁酸', '短链脂肪酸', '便秘', '排便', 'fiber', 'butyrate'],
  '精制碳水与升糖': ['碳水', '米饭', '升糖', 'GI', '血糖生成指数', '无糖饮料', '代糖', 'glycemic'],
  '补剂清单与证据强度': ['保健品', '营养补充剂', '智商税', 'supplement'],
  '艾灸-穴位与操作规范': ['艾灸', '灸', '艾烟', '熏', 'moxibustion'],
  '热敷-腹部与副交感': ['热敷', '敷肚子', '暖肚子', '温热'],
  '经络与五输穴索引': ['穴位', '经络', '五输穴', '找穴', '足三里', '定位'],
  '体质辨证': ['体质', '湿气', '阴虚', '湿热', '气虚', '脾虚', '脾胃'],
  '成人痘的机制': ['长痘', '痘痘', '痤疮', '痘印'],
  '湿疹皮炎与皮肤屏障': ['湿疹', '皮炎', '皮肤屏障', '干痒', '保湿', '激素脸'],
  '脱发与头皮': ['脱发', '掉头发', '头发', '头皮', '发际线', '洗发水', '洗头'],
  '皮肤老化与胶原': ['抗老', '胶原', '松弛', '皱纹', '糖化', '吃糖', '甜食'],
  '胚胎着床与免疫耐受': ['着床', '移植', '免疫耐受', '孕激素'],
  '试管流程与费用': ['试管', '试管婴儿', '促排', '取卵', '费用'],
  '血脂与动脉斑块': ['血脂', '胆固醇', '斑块', '低密度脂蛋白'],
  '尿酸与痛风': ['尿酸', '痛风', '嘌呤', '高尿酸'],
  '内脏脂肪与减脂机制': ['减脂', '减肥', '内脏脂肪', '肚子上的肉', '热量缺口', '瘦', '体脂率', '体脂'],
  '五行大义': ['五行', '相生相克', '阴阳五行'],
  '中医基础理论原文': ['中医基础', '阴阳', '脏腑', '经络'],
  '保险团队管理与增员': ['团队', '增员', '招人', '带新人', '新人', '留不住人'],
  '客户沟通与异议处理': ['客户', '异议', '拒绝', '话术', '约见', '嫌贵'],
  '行业研究-算力与电力': ['算力', '电力', '数据中心', '绿电', '电价'],
  '商业调研笔记': ['调研', '尽调', '查资料', '股权', '看公司', '摸清'],
};

function walk(d, out = []) {
  if (!fs.existsSync(d)) return out;
  for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    const p = path.join(d, e.name);
    if (e.isDirectory()) walk(p, out); else if (e.name.endsWith('.md')) out.push(p);
  }
  return out;
}

let done = 0; const missing = [];
const report = [];
for (const f of walk(path.join(dir, 'wiki'))) {
  const name = path.basename(f, '.md');
  const al = ALIASES[name];
  if (!al) { missing.push(name); continue; }
  const raw = fs.readFileSync(f, 'utf8');
  const m = raw.match(/^---\n([\s\S]*?)\n---\n?/);
  if (!m) { missing.push(name + '（无 frontmatter）'); continue; }
  const lines = m[1].split('\n');
  const line = `aliases: [${al.join(', ')}]`;
  const i = lines.findIndex((l) => /^aliases:/.test(l));
  if (i >= 0) { if (lines[i] === line) continue; lines[i] = line; }
  else {
    const k = lines.findIndex((l) => /^keywords:/.test(l));
    if (k >= 0) lines.splice(k + 1, 0, line); else lines.push(line);
  }
  if (!DRY) fs.writeFileSync(f, `---\n${lines.join('\n')}\n---\n${raw.slice(m[0].length)}`, 'utf8');
  report.push(`${name}: ${al.length} 个别名`);
  done++;
}
console.log(report.join('\n'));
console.log(`\n${DRY ? '（dry-run）' : ''}已写入 ${done} 页${missing.length ? `；未覆盖 ${missing.length} 页：${missing.join('、')}` : ''}`);
