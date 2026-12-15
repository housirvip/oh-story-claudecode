# Agent Note: omp 的资料研究员改用 magpie 命令行联网

Status: implemented
Date: 2026-12-15
Related: [资料研究助手改为 MCP 联网工具优先，CDP 降为最后兜底](2026-12-15-researcher-mcp-first.md)（本篇修正它对 omp 的前提）、[资料研究员默认改用快模型，关键查证才升级](2026-12-15-researcher-fast-model.md)、[omp 部署 7 个分工助手](2026-12-12-omp-agents.md)（生成器与正文改写规则的出处）

## Problem

[MCP 优先那篇](2026-12-15-researcher-mcp-first.md) 让资料研究员先走 MCP 联网工具，并按「omp 把 MCP 工具叠加在白名单之外、前言不写 `mcp` 就全带」推断 omp 的子助手也能用。作者在 omp 19.6.1 上实测：**子代理里调不到 MCP 工具**。`task` 工具提示和 `omp render-system` 的工具表里列着这些工具，但子助手调不通；[omp 部署那篇](2026-12-12-omp-agents.md)「MCP 工具：子代理照常可用」那一条只看过工具表，没有实际调用过。

结果是资料研究员在 omp 上没有一条稳定的联网途径：MCP 那一步每次都是死路，剩下的只有要点名才给的宿主内置 `web_search`（子代理里是否可用没有验证过）和要作者开着调试端口的 CDP。作者提出用 magpie 的命令行：omp 所在的机器装着 magpie 桌面端，`magpie tool <工具名>` 经正在运行的 magpie 调它的 MCP 工具，帮助文本写的是「call one through the running magpie, as an agent's MCP call is」。

## Decision

- omp 的资料研究员联网顺序是 **`magpie` 命令行 → `web_search` 与 `read`（读网页）→ CDP**。第二步写明两条命令，参数清单看 `magpie tools <工具名>`：

  ```bash
  magpie tool web_search "{搜索词}" --count 5
  magpie tool web_fetch --url "{搜索结果里的链接}" --max_chars 20000
  ```

  搜索结果只用来定位来源，正文要 `web_fetch` 打开读到；抓取失败（403、反爬、要登录、靠脚本渲染、超时）先换下一个来源，非它不可才留到第四步用 CDP；`magpie` 命令不存在、magpie 没开或命令报错才进第三步。返回 JSON 的 `search_engine` 在 omp 产物里取值 `magpie | websearch | google | bing`。
- 模板与其余宿主不动，改动都在 `scripts/generate-omp-agents.py`：替换表拆成 `RESEARCHER_DESCRIPTION_REPLACEMENTS` 与 `RESEARCHER_BODY_REPLACEMENTS`，逐句锚定模板；锚点找不到时生成器报错退出、不落盘（原先 `str.replace` 没命中也不吭声，产物会静默保留 Claude Code 的写法）。产物 `references/omp/agents/story-researcher.md` 重新生成，前言不变：`model: "@smol"`、`tools: read, grep, glob, write, bash, web_search`、不写 `mcp`。
- `agents_version` 不动（同前两篇，按发版节奏统一抬）；`UPGRADING.md`、`docs/architecture.md`、`docs/architecture_EN.md`、CONTRIBUTING 的 omp 一节同步，三篇同主题笔记里「omp 子代理能用 MCP 工具」的事实就地更正并链到本篇。

## Alternatives considered

- **保持 MCP 优先，只在产物里补一句「调不通就换命令行」**——最强理由：模板一行不改，各宿主的顺序口径一致，omp 只多一条兜底。不采用：作者实测 omp 子代理根本调不到 MCP 工具，留着「首选」等于每次查资料先走一条死路；magpie 命令只在装了 magpie 的机器上有，写进共享模板对其余宿主是噪音，所以放在 omp 专属的生成器里。
- **写进模板让所有宿主继承**——最强理由：一处写、处处有，在 Claude Code / ZCode / Codex 上装了 magpie 的人也用得上。不采用：多数宿主和机器没有 magpie，每个宿主的资料研究员都要先撞一次「命令找不到」；Antigravity 生成器本来就把非 CDP 的联网工具删掉，写进去也要再删。宿主专属能力走各宿主生成器，是仓库既有的做法（`web_search` 就是这么加的）。
- **从前言去掉 `web_search`，只靠 magpie 命令行**——最强理由：顺序最短，快模型不用在两条相近的途径之间选。不采用：omp 换别的模型线路也能跑，那时机器上可能没有 magpie，宿主内置的 `web_search` 与 `read` 是不开浏览器就能联网的唯一一条路。
- **把 MCP 搜索工具名写进 `tools` 白名单**——最强理由：看上去只是「没列进去」，列进去就行。不采用：omp 只认内置工具名，白名单里出现别的名字生成器就报 `unsupported omp capabilities`；MCP 工具本来就叠加在白名单之外、工具表里也列着，问题出在调用而不是列出。
- **omp 上不派资料研究员，主会话自己查**——最强理由：主会话本来就能调 MCP，零改动。不采用：搜索结果全进主会话上下文，和「例行查证用快模型、省检索 token」的方向相反，参考文件也没人落盘。

## Consequences

- **收益**：omp 的资料研究员有一条实测可用的联网途径，不动作者的 Chrome，也不占主会话上下文；快模型按两条固定命令就能搜和读网页。
- **代价与已知上限**：
  - 依赖 magpie 开着。没开、没装或命令报错时退回宿主内置 `web_search` / `read`，再退 CDP；内置 `web_search` 在子代理里是否可用本次没有验证。
  - `magpie tool web_search` 每条结果带页面节选，5 条实测 5.5–7.4 KB；`web_fetch` 单页默认 20000 字符、上限 100000，长页面分段（末尾提示用 `--offset` 接着读）。上下文开销靠 `--count` 与 `--max_chars` 控制。
  - 本机网络下 `web_fetch` 读 go.dev 两次失败（一次 30 秒超时、一次 `EOF`），百度百科返回 403，都是退出码 1 加一行原因；这些都走「换下一个来源」。
  - 替换表改成严格锚点：模板再改被锚定的句子，omp 生成器会报错并指出失配的锚点，要同步改表（原先静默）。
  - omp 产物不再提 MCP 联网工具。若将来 omp 让子代理能调 MCP 工具，结果与 magpie 命令行相同，不必改回。
  - ZCode、Codex、OpenCode、Antigravity、Claude Code 的产物逐字未变；ZCode 子代理里 MCP 是否可用没有验证。
  - `search_engine` 的取值 `mcp` 在 omp 产物里换成 `magpie`；下游没有脚本读这个字段。

## Verification

- `magpie 0.1.6343` 实测：`magpie tools web_search` / `web_fetch` 列出参数；`magpie tool web_search "Go 1.27 release notes" --count 5` 2.0 秒、5,522 字节，中文查询 5 条 7,398 字节（`--search_context_size low` 大小不变，没写进助手）；维基百科中英文、gov.cn 抓取 0–3 秒成功，长页 `--max_chars 300` 后按提示 `--offset 300` 接读；未知参数和缺必填参数都在调用前被拒、退出码 1。裸命令 `magpie` 在 Git Bash 与 PowerShell 下都能解析（安装目录有 `magpie.com` 与 `magpie.exe`）。
- 真实 omp 19.6.1 跑了两遍（临时项目只放 7 个生成的助手，主会话 `task` 派 `story-researcher`，思考档位 low）：子助手用的模型是 `GLM-5.3-Flash`，第二遍的会话记录里它的工具调用是 6 次 `bash` 加 1 次 `write`，bash 命令是 `magpie tool web_search` 与 `magpie tool web_fetch --url`，没有内置 `web_search`，没有 CDP。两遍都交回 `status: "success"`、`search_engine: "magpie"`、`cdp_used: false`、`confidence: "high"`，来源 7 个和 10 个，参考文件 11.0 KB 和 11.6 KB，整趟 136 秒和 122 秒。读不到的来源（知乎 403）在文件里标成「只有搜索摘要、未计入正文依据」。给 `magpie` 垫一层记日志的替身没被用到（omp 的 bash 工具没接上改过的 PATH），证据来自保存的会话记录。
- `python scripts/test-omp-agents.py`（含新增的锚点失配用例：模板句子变了 → 退出 1、不落盘）、`generate-omp-agents.py --check`、`generate-zcode-agents.py --check`、`test-zcode-agents.py`、`test-handoff-contracts.py`、`test-agent-permissions.py`、`test-current-skill-contracts.py`、`test-static-check.py`、`lint-repo.py`：通过。
- `node scripts/check-doc-budget.mjs`：把 `skills/` 复制成 LF 副本后整表通过，资料研究路径 5,722 / 5,800 不变（模板没改）；omp 产物不在预算表里。
- Git Bash 下 `check-omp-adapter.sh`（含 `OMP_REAL_CHECK=1`）：通过，真实 omp 加载了部署的 Hook、14 个 skill 和 7 个任务助手，说明重新生成的前言能被 omp 解析。
