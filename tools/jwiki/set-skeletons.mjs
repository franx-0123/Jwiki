// 把 6 类骨架写进 corpus.json（pageSkeletons），供审计与后续校验使用。
// 用法: node set-skeletons.mjs <corpusDir> [--dry-run]
import fs from 'node:fs';
import path from 'node:path';

const [, , dir, ...rest] = process.argv;
if (!dir) { console.error('用法: node set-skeletons.mjs <corpusDir> [--dry-run]'); process.exit(2); }
const DRY = rest.includes('--dry-run');

// 6 类骨架（定稿）。每项是"可接受的节名变体"，第一个为标准名。
const SKELETONS = {
  concept: [
    ['概述'], ['关键结论', '一句话结论', '结论'], ['工作原理', '机制', '原理'],
    ['边界与例外', '边界', '例外', '争议与未证实'], ['常见误解', '误解', '误区'],
    ['相关文档', '交叉链接'], ['来源', '出处'],
  ],
  procedure: [
    ['概述'], ['前提条件', '前提', '准备'], ['操作步骤', '步骤', '怎么做', '操作'],
    ['参数说明', '参数', '灸量', '穴位'], ['结果验证', '验证', '反应判读'],
    ['常见问题', '排错', 'FAQ'], ['相关文档', '交叉链接'], ['来源', '出处'],
  ],
  metric: [
    ['概述'], ['参考范围与分级', '参考范围', '分级', '可逆性分级'],
    ['为什么会异常', '为什么', '机制'], ['怎么处理', '处理', '可操作', '生活方式'],
    ['什么时候必须就医', '必须就医', '就医'], ['常见问题', '排错'],
    ['相关文档', '交叉链接'], ['来源', '出处'],
  ],
  decision: [
    ['概述'], ['判断条件', '条件'], ['选项对比', '对比', '方案'],
    ['推荐路径', '推荐', '结论'], ['反例与边界', '反例', '边界', '争议与未证实'],
    ['相关文档', '交叉链接'], ['来源', '出处'],
  ],
  index: [
    ['用途', '怎么用', '说明'], ['索引表', '表格', '清单'], ['未收录', '待建', '待补'],
    ['相关文档', '交叉链接'], ['来源', '出处'],
  ],
  record: [
    ['用途', '怎么用', '导读'], ['原文', '原文节选', '摘录'],
    ['与现代视角的对照', '对照', '导读'], ['疑点', '争议', '待核实'],
    ['相关文档', '交叉链接'], ['来源', '出处'],
  ],
};

const cfgPath = path.join(dir, 'corpus.json');
const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
cfg.pageSkeletons = SKELETONS;
cfg.formatPlan = {
  types: Object.keys(SKELETONS),
  note: '6 类形态定稿。形态在"簇成型后"判定，入库阶段只判域与主题。',
  decidedAt: new Date().toISOString().slice(0, 10),
};
if (DRY) { console.log(JSON.stringify(cfg.pageSkeletons, null, 2)); process.exit(0); }
fs.writeFileSync(cfgPath, JSON.stringify(cfg, null, 2) + '\n', 'utf8');
console.log(`已写入 6 类骨架：${Object.keys(SKELETONS).join(' / ')}`);
for (const [k, v] of Object.entries(SKELETONS)) console.log(`  ${k}: ${v.map((x) => x[0]).join(' → ')}`);
