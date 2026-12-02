# Jwiki

把碎片信息编译成可检索、带来源引用的知识库。零依赖（Node ≥ 18），纯 Markdown + JSON，Obsidian 可打开。

## 文件

| 文件 | 作用 |
| --- | --- |
| `jwiki.mjs` | CLI：init / adopt / add / classify / plan / review / apply / list / status / query / read / verify |
| `jwiki-mcp.mjs` | MCP server（stdio），10 个工具，给 agent 用 |
| `jwiki-server.mjs` | HTTP 服务，8 个端点，给平台后台用 |
| `export-docs.mjs` | 导出全库文档版 HTML（三栏 / 连续阅读 / 全文搜索 / 打印），**唯一导出器** |
| `export-nebula.mjs` | 导出星云检索路径动画（单文件 HTML，需 `nebula-template.html`） |
| `keywords.mjs` | 从页面结构抽 `keywords` 回填 frontmatter |
| `calibrate.mjs` | 标定 M 阈值（正样本 = 已引用素材） |
| `jwiki-mcp-smoke.mjs` | MCP 协议冒烟测试 |

## 30 秒上手

```bash
# 1. 建库
node jwiki.mjs init ./my-kb --profile general     # general | health | business
#    产出：corpus.json（含六类骨架 pageSkeletons + skeletonLevel=warn）
#          AGENTS.md（完整写作规范：frontmatter、六类骨架、六条铁律、命名、校验）

# 2. 丢碎片（也行 - 读 stdin）
node jwiki.mjs add ./my-kb note.txt --title "晨光与皮质醇" --url https://…

# 3. 问它该去哪（M/Δ/C 三个维度）
node jwiki.mjs classify ./my-kb S001

# 4. 批量定去向 + 生成人工审核队列
node jwiki.mjs plan ./my-kb --write-queue

# 5. 并入（机械：加 sources + 逐字证据块）
node jwiki.mjs apply ./my-kb S001 --to 晨光与皮质醇节律

# 6. 检索 / 校验
node jwiki.mjs query  ./my-kb "皮质醇 光照" --k 5
node jwiki.mjs verify ./my-kb            # 非零退出 = 不许发布
```

## 接管已有库

```bash
node jwiki.mjs adopt /path/to/old-kb --profile health --dry-run   # 先看会接管多少
node jwiki.mjs adopt /path/to/old-kb --profile health
```

生成 `corpus.json` + `manifest.wikictl.json`，**原 `manifest.json` 与素材一律不动**。

## 导出

```bash
node export-docs.mjs <库> [--out 文件]      # 文档版：三栏 / 连续阅读 / 全文搜索 / 打印
node export-nebula.mjs <库> [--out 文件]    # 星云检索路径动画
```

文档版默认排除证据暂存页与私有索引页；点「连续阅读」或加 `?readall=1` 可全库通读（Ctrl+F 搜全库）。

## MCP（给 agent）

```bash
node jwiki-mcp.mjs /path/to/kb            # 或 KB_CORPUS=... node jwiki-mcp.mjs
```

```json
{ "mcpServers": { "jwiki": { "command": "node",
  "args": ["/abs/jwiki-mcp.mjs", "/abs/kb"] } } }
```

工具：`kb_add` `kb_classify` `kb_plan` `kb_apply` `kb_review` `kb_query` `kb_read` `kb_verify` `kb_status` `kb_list`

冒烟测试：`node jwiki-mcp-smoke.mjs /path/to/kb`

## HTTP（给平台）

```bash
node jwiki-server.mjs /path/to/kb --port 7788 [--token xxx]
# POST /add /query /classify /plan /apply /review /verify ; GET /status
```

## 换领域

只改 `corpus.json` 里的 `domains`（主题树+关键词）、`privacy`（正则）、`pageSections`、`disclaimer`。
六类骨架在 `pageSkeletons`（`init` 已写入默认值），校验级别在 `skeletonLevel`（`off`/`warn`/`error`）。
换完跑一次 `node calibrate.mjs <kb>`，按"保住 ≥90% 正样本"定 `mMerge`。

详细规范见 `docs/Jwiki-技术方案.md`，接入见 `docs/Jwiki-接入贾维斯.md`。

## 演示库

`demo-corpus/` 是一个可删的跨领域示例（健康 + 商业 + 工程碎片混在同一库）。

## 星云可视化：三种入口

| 入口 | 用法 | 适合 |
| --- | --- | --- |
| CLI | `node jwiki.mjs nebula <库> [--out 文件] [--name 名称]` | 本地出单文件 HTML |
| HTTP | `node jwiki-server.mjs <库>` 后打开 `GET /nebula` | 浏览器直接看（60s 缓存） |
| MCP | 工具 `kb_nebula`（参数 out / name） | 其他 AI 代理调用 |
| 实时 | `node nebula-live.mjs <库> --port 7788` | 任意问题走真实检索 |

## 从真实库生成示例库

```bash
node make-sample-kb.mjs <源库> <目标目录> [--pages N] [--name 名称]
```

只保留 `privacy = public` 的素材与页面；指向未收录页的双链自动改写为「待建：」，产物可直接跑 `verify` / `export-docs` / `nebula`。
用途：把「代码 + 一套能跑的样例」一起交付，别人能完整复刻页面结构、全库文档版与星云效果。
