# Jwiki 蜘蛛检索可视化（3D）

> 目标：把「检索调用路线」变成看得见的东西——中心是一只蜘蛛，8 条腿沿检索路径伸出去抓住命中的页面，整片知识库是立体的星云。
> 现状：**3D 星云 + 蜘蛛形态 + 爬行动画 + 实时检索 + 历史回放 + 详情面板**。

---

## 1. 产物

| 文件 | 作用 |
| --- | --- |
| `tools/jwiki/export-nebula.mjs` | 导出 3D 数据（节点 x/y/z、边、预置查询、日志回放），内嵌成单文件 HTML |
| `tools/jwiki/nebula-template.html` | 渲染模板（Canvas 2D 透视投影，零依赖） |
| `tools/jwiki/nebula-live.mjs` | 实时模式：本地服务，任意问题走真实检索 |
| `docs/nebula-demo.html` | 静态演示（预置查询 + 回放），双击即看 |
| `docs/assets/nebula3-*.png` | 效果截图 |

```powershell
# 静态演示
node tools\jwiki\export-nebula.mjs <库> --name "显示名" --out docs\nebula-demo.html

# 实时模式
node tools\jwiki\nebula-live.mjs <库> --port 7788 --name "显示名"
# 浏览器打开 http://127.0.0.1:7788/ ，输入任意问题
```

---

## 2. 视觉结构

```text
顶层   阶段条：NORMALIZE → RECALL → RERANK → REJECT → ASSEMBLE
中心   蜘蛛：头胸部（小椭圆）+ 腹部（大椭圆，随呼吸脉动）+ 粉色核心 + 两只黄眼
腿     8 条固定方向，两段折线（膝关节外凸），腿尖抓住目标
       粉色 = 抓到命中页；青色 = 指向域（未命中的支路）
星云   756 素材 + 38 页面分布在 3D 球体内，透视投影 → 近大远小
深度   全部节点按 z 排序绘制；远处更小更暗（景深）
底部   CRAWL LOG / STAGES / COUNTERS / W·S 仪表
右侧   节点详情（sources / links / 命中状态 / 引用素材）
```

---

## 3. 三个关键实现决策

### ① 3D 投影而不是平面坐标

```js
// 世界 → 屏幕：先绕 Y 轴（yaw）再绕 X 轴（pitch），然后透视除法
const s = (FOV / (z2 + dist)) * zoom;
```

- 域用**斐波那契球**在球面均匀分布，页面在域周围的**切向基**上撒开（这样才有"厚度"，不是同一个平面）
- 素材在所属页面的球内随机偏移，y 轴略压扁 → 星云呈盘状
- 每帧按 `z` 排序绘制，远先画；大小与透明度乘以 `s`

### ② 蜘蛛腿：固定方向 + 目标分配 + 两段折线

早期版本让腿直接伸向目标，结果"命中都堆在一侧时，8 条腿全挤向同一个方向"，看起来不像蜘蛛。

现在的做法：

1. **8 个固定方向**（`BASE_ANG`），左右各 4，永远对称张开；
2. **按角度分配目标**：每条腿在所有候选（命中页 + 域）里挑"方向最接近"的那个，避免重复；
3. 腿的方向只在基础角度上**微调 25%**，长度取到目标的真实距离（上限 430px）；
4. 画成 **两段折线**（根 → 膝 → 尖），膝关节沿法线外凸 → 蜘蛛腿的折角感。

### ③ 换查询 = 爬行动画

```text
旧查询 → 8 条腿依次收回（0.26s，每条腿轻微错峰）
      → 重新按角度分配目标
      → 8 条腿依次伸出（每条错开 70ms），身体随动作轻微下沉
      → 阶段条逐段点亮 + 日志滚动
```

这解决了"切换搜索是瞬间重置、没有连续感"的问题——蜘蛛是"收腿、转过去、再伸腿"。

---

## 4. 数据契约

```text
meta    { W, H, name, pages, raws, domains, edges, live? }
nodes[] { id, t: hub|domain|page|raw, label, x, y, z, r, c, domain, sources?, links? }
edges[] { s, t, k: tree|link|source }
queries[] { q, sufficient, pages[{id,score,hk,strongHk}], evidence[{id}], candidates? }
replay[]  { q, ts, sufficient, candidates, pages[], evidence[] }   ← 来自检索日志
```

**两个必须遵守的 id 规则**（都踩过，且都是静默失败）：

1. **页面节点 id 用文件名，不用 frontmatter `title`**。检索返回 `睡眠-深度睡眠与修复`，title 是 `睡眠、深度睡眠与修复`（顿号不同）、`HPA 轴` 多一个空格——用 title 时 5 个命中只亮 3 个，且不报错。
2. **`manifest.json` 字段是 `q` 不是 `id`**。按 `id` 取会让 756 个素材全变成 `R:undefined`，`source` 边一条都连不上。

导出器输出里的 `命中节点 / pages` 专门用来暴露这类失配。

---

## 5. 能力清单

| # | 能力 | 实现 |
| --- | --- | --- |
| 1 | `--name` 显示名 | 导出器参数，默认读 `corpus.json.name` |
| 2 | 实时检索 | `nebula-live.mjs` 本地 HTTP，前端 `GET /query?q=` |
| 3 | 历史回放 | 读 `review/检索日志.jsonl`，把 `top[]` 的 wiki/raw id 映射成节点 |
| 4 | 防重叠布局 | 3D 球面 + 切向基分布（替代 2D 力导向），页面不堆成一团 |
| 5 | 规模 | 视口裁剪 + 深度排序；804 节点 / 891 边 Canvas 流畅 |
| 6 | 节点详情 | 点页面/域弹右侧面板；`?pick=页面名` 可直接打开 |

---

## 6. 交互与调试

| 操作 | 效果 |
| --- | --- |
| 拖拽 | **旋转视角**（yaw / pitch），不再是平移 |
| 滚轮 | 缩放 |
| 双击 | 复位视角 |
| 悬停 / 点击 | 高亮 / 打开详情 |
| `?ff=<ms>` | 快进到指定毫秒（headless 截图用） |
| `?pick=页面名` | 加载后直接打开详情 |
| `?debug=1` | 显示腿数 / 视角 / 缩放 |

---

## 7. 已知限制

- 静态版只内置 5 个查询；任意问题需用实时模式。
- 蜘蛛腿上限 430px：命中页极远时腿尖停在上限处，不贴到标签。
- 域大字与页面标签仍可能局部重叠。
- 只渲染 `privacy = public` 的素材。
- `nebula-demo.html` 内嵌真实页面名与素材标题，属语料衍生内容——**不要提交到公开仓库**（`sync-to-repo.mjs` 已排除）。

---

## 8. 三种入口（集成）

| 入口 | 用法 | 实测 |
| --- | --- | --- |
| CLI | `node jwiki.mjs nebula <库> [--out f.html] [--name 名称]` | 804 节点库导出 271 KB |
| HTTP | `node jwiki-server.mjs <库>` → `GET /nebula[?name=]` | 首次 1.6s，命中缓存 0.01s |
| MCP | 工具 `kb_nebula`（参数 `out` / `name`），返回文件路径 | 复用 CLI，返回路径与提示 |

## 9. 性能优化（已落地）

804 节点 / 891 边规模下，原实现有 6 处明显开销，全部已处理：

| 优化 | 做法 | 收益 |
| --- | --- | --- |
| 三角函数缓存 | yaw/pitch 的 sin/cos 每帧只算一次，`proj` 内复用 | 原来每次 proj 4 次 trig，每帧 1400+ 次 |
| 深度排序降频 | 相机静止时每 6 帧重排一次，移动中立即重排 | 省掉 800 节点 × 每帧的 O(n log n) |
| 冷边批量合并 | 未命中边按 tree/link/source 合并成 3 条 path | 891 次独立 stroke → 约 10 次 |
| 视口裁剪 | 两端出屏的边、出屏的点直接跳过 | 放大时绘制量降到可见部分 |
| 文本宽度缓存 | `measureText` 结果按 (font,text) 缓存 | 标签/编号每帧几十次测量 → 0 |
| 后台暂停 | `document.hidden` 时跳过渲染 | 切到后台标签页不再烧 CPU |

`?perf=1` 会在标题下显示每帧耗时（注意：headless 浏览器的虚拟时钟会冻结 `performance.now()`，需在真实浏览器里看这个数字）。
