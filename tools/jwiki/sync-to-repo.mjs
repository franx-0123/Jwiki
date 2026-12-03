// 把工作区的文档与正式脚本同步到公开仓库（白名单，防止一次性脚本/语料混入）
// 用法: node sync-to-repo.mjs [仓库路径]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

const HERE = path.dirname(fileURLToPath(import.meta.url));       // tools/jwiki
const WS = path.resolve(HERE, '..', '..');                        // 工作区根
const REPO = process.argv[2] || 'C:\\Users\\Administrator\\Documents\\Jwiki';

if (!fs.existsSync(path.join(REPO, '.git'))) {
  console.error('仓库路径不对（找不到 .git）：' + REPO);
  process.exit(2);
}

// 文档：docs 根目录的 md/html 与 assets
// 注意：不要把「内嵌真实知识库数据」的产物放进来（例如用真实库导出的 nebula-demo.html、
// 含真实页面内容的截图）。按技术方案 §16.4：开源方法，不开源素材。
const docFiles = ['Jwiki-技术方案.md', 'Jwiki-检索环节实施清单.md', 'Jwiki-星云可视化.md', '模板对照.html'];
const docAssets = ['assets/架构-技术.svg', 'assets/架构-业务.svg', 'assets/架构图.html'];

// 工具：仓库内已有的 + 明确要发布的（排除 _ 开头的一次性脚本）
const allowExtra = new Set([
  'jwiki.mjs', 'jwiki-mcp.mjs', 'jwiki-server.mjs', 'jwiki-friend-server.mjs', 'jwiki-friend-ui.html',
  'pipeline.mjs', 'eval-retrieval.mjs', 'eval-report.mjs', 'audit-format.mjs', 'profile.mjs',
  'integrate-staging.mjs', 'refile-staging.mjs', 'apply-grayzone.mjs', 'reconcile-queue.mjs',
  'review-batch.mjs', 'stage-evidence.mjs', 'split-page.mjs', 'export-docs.mjs', 'gen-answers.mjs',
  'make-subcorpus.mjs', 'make-full-pack.mjs', 'make-knowledge-pack.mjs', 'make-mini-pack.mjs', 'make-sample-kb.mjs', 'privacy-index.mjs',
  'export-nebula.mjs', 'nebula-live.mjs', 'nebula-template.html', 'redact.mjs', 'compile.mjs', 'normalize-pages.mjs', 'eval-gate.mjs', 'README.md',
  'sync-to-repo.mjs',
]);

const copied = [];
let skipped = 0;

for (const rel of [...docFiles, ...docAssets]) {
  const src = path.join(WS, 'docs', rel);
  const dst = path.join(REPO, 'docs', rel);
  if (!fs.existsSync(src)) { skipped++; continue; }
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  fs.copyFileSync(src, dst);
  copied.push('docs/' + rel);
}

const repoDir = path.join(REPO, 'tools', 'jwiki');
for (const name of fs.readdirSync(HERE)) {
  if (!name.endsWith('.mjs') && !name.endsWith('.html') && name !== 'README.md') continue;
  if (name.startsWith('_')) { skipped++; continue; }          // 一次性脚本不发布
  if (!allowExtra.has(name)) { skipped++; continue; }         // 不在白名单的不发布
  fs.mkdirSync(repoDir, { recursive: true });
  fs.copyFileSync(path.join(HERE, name), path.join(repoDir, name));
  copied.push('tools/jwiki/' + name);
}

let status = '';
try { status = execFileSync('git', ['-C', REPO, 'status', '--short'], { encoding: 'utf8' }); } catch { status = '(git status 读取失败)'; }

console.log(JSON.stringify({
  仓库: REPO,
  已同步文件: copied.length,
  跳过: skipped,
  改动: status.split('\n').filter(Boolean),
  下一步: 'cd ' + REPO + ' && git add -A && git commit -m "..." && git push origin main',
}, null, 2));




