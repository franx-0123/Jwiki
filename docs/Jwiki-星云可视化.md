# Jwiki 星云/蜘蛛检索可视化

> 目标：把「检索调用路线」变成看得见的东西——中心核像蜘蛛，触须沿检索路径伸展，命中的页面变成粉色方块标签，底部仪表盘同步吐出日志与计数。
> 现状：**2.0 视觉 + 实时检索 + 历史回放 + 详情面板可用**。

---

## 1. 产物

| 文件 | 作用 |
| --- | --- |
| `tools/jwiki/export-nebula.mjs` | 导出数据（节点/边/预置查询/日志回放），内嵌成单文件 HTML |
| `tools/jwiki/nebula-template.html` | 渲染模板（Canvas 2D，零依赖） |
| `tools/jwiki/nebula-live.mjs` | 实时模式：本地服务，任意问题走真实检索 |
| `docs/nebula-demo.html` | 静态演示（预置查询 + 回放），双击即看 |
| `docs/assets/nebula2-*.png` | 效果截图 |

```powershell
# 静态演示
node tools\jwiki\export-nebula.mjs <库> --name "显示名" --out docs\nebula-demo.html

# 实时模式（推荐日常用）
node tools\jwiki\nebula-live.mjs <库> --port 7788 --name "显示名"
# 浏览器打开 http://127.0.0.1:7788/ ，输入任意问题都走真实检索
```

---

## 2. 视觉结构（对照参考效果）

```text
顶层   阶段条：NORMALIZE → RECALL → RERANK → REJECT → ASSEMBLE
中心   蜘蛛核：青色脉动球 + 粉色内核
触须   核 → 域：二次贝塞尔曲线，命中时亮青色并流动光点
末端   域标签：大字 + 「N/N pages · reading」副标题
节点   页面 = 方块；素材 = 星点
命中   页面变成粉色方块标签（屏幕空间固定字号）+ 涟漪
底部   CRAWL LOG / STAGES / COUNTERS / W·S 仪表
右侧   节点详情：sources / links / 命中状态 / 引用素材
```

三个关键渲染决策：

1. **标签必须在屏幕空间画**。早期版本把标签放在世界坐标里，缩放 0.58 时 14px 高的框被压成 8px，文字糊成一条。现在方块与命中点在世界坐标，文字标签在 restore 之后按固定像素绘制。
2. **页面默认是小方块，不是常显标签**。38 个标签同时显示会互相压字；改成命中/悬停/放大（cam.s > 1.15）才展开，正好对应“蜘蛛爬到哪里、哪里亮起”。
3. **域标题沿触须方向外移**，否则会被页面标签盖住。

---

## 3. 数据契约

```text
meta    { W, H, name, pages, raws, domains, edges, live? }
nodes[] { id, t: hub|domain|page|raw, label, x, y, r, c, domain, sources?, links? }
edges[] { s, t, k: tree|link|source }
queries[] { q, sufficient, pages[{id,score,hk,strongHk}], evidence[{id}], candidates? }
replay[]  { q, ts, sufficient, candidates, pages[], evidence[] }   ← 来自检索日志
```

**两个必须遵守的 id 规则**（都踩过，且都是静默失败）：

1. **页面节点 id 用文件名，不用 frontmatter `title`**。检索返回 `睡眠-深度睡眠与修复`，title 是 `睡眠、深度睡眠与修复`（顿号不同）、`HPA 轴` 多一个空格——用 title 时 5 个命中只亮 3 个，且不报错。
2. **`manifest.json` 字段是 `q` 不是 `id`**。按 `id` 取会让 756 个素材全变成 `R:undefined`，`source` 边一条都连不上（0/603）。

导出器输出里的 `命中节点 / pages` 就是用来暴露这类失配的。

---

## 4. 六项能力与实现方式

| # | 能力 | 实现 | 状态 |
| --- | --- | --- | --- |
| 1 | `--name` 显示名 | 导出器参数，默认读 `corpus.json.name` | ✅ |
| 2 | 实时检索 | `nebula-live.mjs` 起本地 HTTP，前端 `GET /query?q=` | ✅ |
| 3 | 历史回放 | 导出时读 `review/检索日志.jsonl`，把 `top[]` 的 wiki/raw id 映射成节点；点「↻ 回放历史」按序重播 | ✅ |
| 4 | 力导向 | 导出时对页面做 90 轮局部松弛（MIN_D=155）+ 轻微向心，避免标签重叠、不破坏域扇区 | ✅ |
| 5 | 规模 | **视口裁剪**（只处理屏幕内节点，命中页即使出屏也画）；804 节点 / 891 边在 Canvas 2D 下流畅 | ✅ |
| 6 | 节点详情 | 点页面/域弹右侧面板：sources / links / 命中状态 / 引用素材；`?pick=页面名` 可直接打开 | ✅ |

### 关于「3000+ 节点换 WebGL」

**没有上 WebGL**，判断依据：当前 804 节点 / 891 边在 Canvas 2D 下帧率足够，视口裁剪已经消除了平移缩放时的主要开销；真正到 3000+ 时应先看瓶颈在“每帧重绘”还是“布局计算”，直接换 WebGL 属于过早优化。

后续若要扩，按这个顺序：
1. 先量化（加 `?perf=1` 记录每帧绘制耗时与节点数）；
2. 视口裁剪 + 分域懒渲染（展开哪个域才画它的素材）；
3. 仍不够，再采样 WebGL 点渲染（点/线用 GPU，标签仍用 Canvas 叠加）。

---

## 5. 交互与调试参数

| 操作 | 效果 |
| --- | --- |
| 拖拽 / 滚轮 | 平移 / 以光标为中心缩放 |
| 悬停 | 高亮节点 |
| 点击页面 | 打开详情面板 |
| 输入 + 回车 | 静态模式查预置；实时模式走 `/query` |
| `?ff=<ms>` | 快进到指定毫秒（headless 截图用，rAF 在无头环境推进很慢） |
| `?pick=页面名` | 加载后直接打开该页详情 |
| `?debug=1` | 在标题下显示命中页坐标、缩放、时钟 |

---

## 6. 已知限制

- 静态版只内置 5 个查询；任意问题需用实时模式。
- 检索日志目前只有 1 条，回放按钮显示「（1）」；日志积累后自动变长（取最近 30 条）。
- 域大字与页面标签仍可能局部重叠（参考效果也如此），可继续做标签避让。
- 只渲染 `privacy = public` 的素材；受限素材不进图。
- `nebula-demo.html` 内嵌真实页面名与素材标题，属语料衍生内容——**不要提交到公开仓库**（`sync-to-repo.mjs` 已排除）。
