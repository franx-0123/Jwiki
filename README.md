# Jwiki

把零散碎片编译成**可检索、可追溯**的知识库：每条结论都能追回一条原文，检索答不出时会明确拒答。

纯 Markdown + 目录约定 + Node 脚本，**零第三方依赖**（Node ≥ 18）。

## 它解决什么

- 碎片进来，自动判断"该并入已有页面、该建新页、还是该人工审"；
- 页面里的每条结论都挂着原文引用，`verify` 会逐字校验，编造会被拦下；
- 检索先看主题覆盖，再决定"够不够答"；不够就拒答，不硬编；
- 一条命令自检：校验 + 检索回归 + 回答协议。

## 快速开始

```bash
# 初始化
node tools/jwiki/jwiki.mjs init ./kb

# 一键入库：碎片目录 → 采集 → 定去向 → 自动并入 → 校验
node tools/jwiki/pipeline.mjs ./kb ./fragments

# 一键问答（不配模型时走抽取式，只拼可引用原文）
node tools/jwiki/gen-answers.mjs ./kb --ask "深睡怎么变多"

# 一键自检
node tools/jwiki/selftest.mjs ./kb
```

配置模型（可选，任意 OpenAI 兼容接口）：

```bash
export LLM_BASE_URL=https://api.example.com/v1
export LLM_API_KEY=sk-...
export LLM_MODEL=your-model
```

## 文档

- [技术方案](docs/Jwiki-技术方案.md)：数据契约、六类页面骨架、打分与决策、检索与拒答、评测体系、接入方式、实施顺序
- [检索环节实施清单](docs/Jwiki-检索环节实施清单.md)：每一轮做了什么、指标怎么变、踩过哪些坑

## 许可证

代码与文档以 **Apache License 2.0** 发布，见 [LICENSE](LICENSE) 与 [NOTICE](NOTICE)。允许商用、修改、再分发，需保留版权与许可声明。

**本仓库不包含任何知识库内容**（`raw/`、`wiki/`）。知识库内容可能来自第三方问答、访谈或个人记录，其版权与隐私归属各自权利人，不在本许可证覆盖范围内。用本工具处理内容前，请自行确认你对该内容有相应权利。
