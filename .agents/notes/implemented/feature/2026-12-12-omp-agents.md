# Agent Note: omp 部署 7 个分工助手：Claude 模板生成 omp 任务助手，接回分工写作流程

Status: implemented
Date: 2026-12-12
Related: [新增 omp（oh-my-pi）宿主适配](2026-12-12-omp-adapter.md)（那篇的 Phase 1 决定不部署助手，本篇翻转其中助手这一条，规则仍不部署）、[五端 Hook 引擎统一收口到单一 Node.js 共享核](../architecture/2026-11-21-unify-hooks-single-node-core.md)、[资料研究 MCP 联网工具优先](2026-12-15-researcher-mcp-first.md)、[资料研究员改用快模型](2026-12-15-researcher-fast-model.md)（本篇落地后资料研究员也钉 haiku）、[omp 助手钉模型角色与思考档](2026-12-18-omp-model-effort-pinning.md)（创作角色改写 @task 工作角色；thinking-level：创作与检查员 high、抽取/检索 xhigh）

## Problem

Phase 1 的 omp 适配不部署 7 个角色，涉及助手的技能在 omp 里只能由当前对话直接完成。在一个真实项目的第一章 omp 日更里看到的代价：

- 写手和检查员是同一个上下文。这一章补了细纲外的新设定，按流程该由 `consistency-checker` 独立核对，实际是写的人自己查的。
- 同一个上下文同时装着排纲、读材料、写作和追踪事务，会话记录 2 MB、61 次工具调用；书写到后面，上下文只会更满。
- 作者在 Claude Code 里试过分工写作，写手子代理在上游线路上反复 499，最后三章都是主会话直接写的。所以问题不只是「omp 没有助手」，而是「助手这条路在这位作者的环境里不可靠」。

omp 本身支持任务助手：项目 `.omp/agents/*.md`，模型用 `task` 工具按名派发。缺的只是把 Claude 模板转成 omp 契约，并落进部署。读 omp 19.5.1 源码并在临时项目里实测，它与 Claude 模板的差异是：

| 方面 | Claude Code 模板 | omp 任务助手 |
|---|---|---|
| 工具限制 | `tools` + `disallowedTools` | 只有 `tools` 白名单，没列的工具子会话里不存在 |
| 回合上限 | `maxTurns: 15–30` | 没有；子助手默认 200 次请求的软预算 |
| 同步 | `Task` 默认同步 | 默认放后台（`detached = asyncJobManager && !blocking`），主会话拿到「已派出」就继续 |
| 模型 | `opus` / `sonnet` / `haiku` | 选择器或角色别名；不写则继承主会话 |
| skill | 子代理不自动带 | 默认带全部父 skill 清单 |
| MCP 工具 | 工具表里照常列出，子代理里调不通（作者 2026-12-15 实测） | 叠加在 `tools` 白名单之外；前言不写 `mcp` 就全带；要联网的资料研究员改走 `magpie` 命令行，见 [omp 的资料研究员改用 magpie 命令行联网](2026-12-15-researcher-magpie-cli.md) |
| 单角色 hook | `chapter-extractor` 的 inline `PreToolUse` | 没有对应挂载点 |
| 发现 | 读 `.claude/agents/` | `fs.readdir` 直接列目录，不看 `.gitignore` |

## Decision

### 生成

`scripts/generate-omp-agents.py` 从 `references/templates/agents/` 生成 `references/omp/agents/`，7 份产物提交进仓库；`--check` 只读验同步，CI 的 `check-omp-adapter.sh` 会跑。前言解析、能力白名单校验和原子发布直接复用 ZCode 生成器（`importlib` 加载 `generate-zcode-agents.py`），不复制第二份实现。

前言映射：

| 模板 | omp 产物 |
|---|---|
| `tools` 减去 `disallowedTools` | `tools:`，按固定顺序写成逗号列表；`story-researcher` 另加 `web_search`（模板里排在 MCP 联网工具之后的 WebSearch/webReader 是宿主内置工具；omp 里 MCP 联网工具那一步换成 `magpie` 命令行） |
| `model: haiku`（三个只读/机械角色；资料研究员自 2026-12-15 起也是 haiku） | `model: "@smol"`；没有可用模型时 omp 回退主会话模型 |
| `model: opus` / `sonnet`（创作角色） | 不写 `model`，继承主会话，同 ZCode |
| — | `blocking: true`：结果随本次 `task` 调用交回 |
| — | `skills: []`：子会话不带 14 个 skill 的清单 |
| — | `mcp: none`（只读的 `consistency-checker`、`story-explorer`）：子会话不接 MCP 服务器 |
| `maxTurns`、`hooks`、注释行 | 丢弃 |

正文改写：`.claude/skills/` 换成 `.omp/skills/`，「当前 Claude 部署」换成「当前 omp 部署」，`Agent(subagent_type: "x")` 换成「omp 任务助手 `x`」，正文里的 `Read` / `Glob` / `Grep` / `Write` / `Edit` / `Bash` 换成 omp 的小写工具名（行内代码里只改大小写，围栏代码块不动，`Read/Edit` 这类连写逐个换到），`story-researcher` 的 WebSearch / webReader 换成 `web_search` 和能读网址的 `read`，MCP 联网工具那一步换成 `bash` 调 `magpie tool`（替换表逐句锚定模板，锚点失配时报错，见 [omp 的资料研究员改用 magpie 命令行联网](2026-12-15-researcher-magpie-cli.md)）。`/story-setup` 的斜杠写法照留：omp 部署后有同名命令。`chapter-extractor` 末尾加一段权限边界说明，同 ZCode。

### 部署与派发

- `deploy-omp.md` 加第 8 步：把 `references/omp/agents/*.md` 复制到 `.omp/agents/`，只替换这 7 个同名文件。omp 直接列目录发现助手，这个目录入库或忽略都可以。
- omp 的说明模板和 7 个技能的宿主映射各加 omp 一项：查 `.omp/agents`，用 `task` 派发（`agent` 填角色名）。`agent-calls.md` 写清 `tasks[]` 项的填法。omp 19.5.1 里 `tasks[]` 形式的调用必带顶层 `context`（一句话共同背景），缺了整次调用被拒，所以派发手册、omp 说明模板和宿主须知都写明它必填。
- Phase 1 写死的「omp 不部署角色、直接走串行」（`story-import`、`story-short-write`）撤掉，omp 回到和其他宿主一样的规则：只有角色缺失或派发失败才降级。
- Hook 的宿主须知按项目里有没有 `.omp/agents/narrative-writer.md` 现写：有就说明用 `task` 派发，没有（旧版部署）保留原来的「没有分工助手」。守卫在助手会话里照常生效，这一点 Phase 1 的适配器已经做到，这里补了测试。
- omp 规则（`.omp/rules/`）仍不部署。

### 测试

- `scripts/test-omp-agents.py`：工具白名单、阻塞、快模型角色、正文改写、无效输入零写入、生成漂移，以及提交产物的契约。
- `scripts/test-omp-hooks.mjs`：宿主须知随助手部署现状切换；助手会话里写前守卫和写后检查照常。
- `scripts/check-omp-adapter.sh`：`OMP_REAL_CHECK=1` 时让真实 omp 解析 7 个助手，按 `task` 工具提示里的名单核对名字、阻塞和工具列表。
- `scripts/test-omp-cli-e2e.mjs`（手动，需已安装 omp）：隔离 profile 加本地假模型，驱动真实 omp 走一遍「主会话派写手 → 写手写正文」。断言主会话拿到 `task` 和项目说明；写手会话只有白名单工具、系统提示带角色正文、不带项目说明；缺细纲的写入在写手会话里被拦下且不落盘；写后检查把发现交回写手；写手的报告随 `task` 调用交回主会话。

## Alternatives considered

- **全部角色继承主会话模型（同 ZCode）。** 最强理由：谁在写一目了然，不依赖用户的角色映射。不用：模板给只读/机械角色钉的是 haiku，omp 自带 `@smol` 角色别名，没有可用模型时会回退主会话模型，按模板意图分。
- **创作角色用 `@slow`（对标 opus）。** 最强理由：完全复刻 Claude 的模型分工。不用：`@slow` 映射到哪家模型由用户配置决定，正文由谁写会跟着配置变。
- **不写 `blocking: true`，让主会话等结果自动送达。** 最强理由：与 omp 自带助手一致，主会话可以并行做别的。不用：写作流程是串行的，主会话拿到「已派出」就会继续跑检测和提交；实测用户环境默认异步。
- **把 `analysis-input-guard` 也移植进 omp 适配器。** 最强理由：拆文助手的写入范围由守卫强制，和 Claude Code 一致。不用：那段逻辑在 Claude 的 CLI 适配器里而不在共享核，移植等于复制一份；ZCode、OpenCode 也没这么做，按 ZCode 的做法由角色正文约束、调用方复核回执与产物路径。
- **部署时现生成（同 OpenCode / Codex / Antigravity）。** 最强理由：仓库里少 7 份提交产物。不用：omp 的命令、Hook、说明模板都是提交后在部署时复制的，助手跟着同一套走；生成器带 `--check`，CI 能挡漂移。
- **7 个角色一律 `mcp: none`。** 最强理由：一条规则管全部，子会话的工具面最窄、最可预期。不用：只读保证只需要两个只读角色做到；其余角色在其他宿主上本来就能用 MCP 工具，没有理由在 omp 里更严。
- **子会话保留全部父 skill 清单。** 最强理由：助手需要时能读 `skill://`。不用：角色按路径读参考资料；实测 `skills: []` 后子会话的提示短了一大截。
- **另写一个独立的 omp 生成器，不碰 ZCode 的。** 最强理由：两端契约不同，互不牵连。不用：前言解析、白名单校验和原子发布与宿主无关，复制一份必然漂移。
- **给子会话也发项目说明文件。** 最强理由：助手知道项目的约定。不用：这是 omp 的行为，适配器改不了；实测子会话的系统提示不带 `AGENTS.md`，角色正文里已经写了自己需要的规则。

## Consequences

收益：

- omp 下 7 个角色可用，写作、排纲、审稿、拆文、导入恢复分工流程。
- 只读角色在 omp 里根本没有 `write` / `edit` / `bash`，也不接 MCP 服务器，比 `disallowedTools` 更硬。
- 写作守卫在助手会话里生效，写手不能绕过「写正文前先有细纲」。

代价与边界：

- 多一份生成产物要同步；改模板后要重新生成，漏了 CI 会红。
- omp 没有 `maxTurns`，跑偏的助手要到 200 次请求的软预算才被收住。
- `@smol` 映射到什么模型由用户配置决定，三个只读/机械角色与资料研究员的质量跟着变。
- MCP 工具在 `tools` 之外叠加，带写入的角色（写手、拆文助手等）的工具表看起来比白名单宽；作者 2026-12-15 实测子代理里调不通 MCP 工具，见 [omp 的资料研究员改用 magpie 命令行联网](2026-12-15-researcher-magpie-cli.md)。扩展工具（如 `report_issue`）任何角色都关不掉。
- 拆文助手没有 Claude Code 那样的单文件写入强隔离。
- `doc-budget.json` 调高了四处：`deploy-omp.md` 分支 16,500 → 17,700，`story-long-write/SKILL.md` 4,800 → 4,850，`agent-calls.md` 2,350 → 2,400，`story-short-write/SKILL.md` 7,000 → 7,050。三份路径的原因写进了各自的 `why`；分支条目没有 `why` 字段，多出的是第 8 步和 `mcp`、`thinking-level`、调用形状三条边界说明。
- 子助手走的是和主会话一样的上游线路。作者在 Claude Code 里遇到的 499 如果来自线路对长请求的限制，omp 的写手也可能遇到；这一点只能靠真实使用观察。

## Verification

- `OMP_REAL_CHECK=1 bash scripts/check-omp-adapter.sh`：通过。真实 omp 19.5.1 在临时项目里加载 Hook、发现 14 个 skill，`task` 工具提示的名单里有 7 个角色且都带 `BLOCKING`，工具列表与产物前言逐项一致。
- `node scripts/test-omp-cli-e2e.mjs`：通过。主会话 2 次请求（派发、收结果），写手会话 3 次请求（被拦、放行、交报告）；写手会话的工具是 `read, grep, glob, write, edit, bash, wait`。
- `python3 scripts/test-omp-agents.py`、`node --test scripts/test-omp-hooks.mjs`（9 项）：通过。
- 真实模型实测（omp 19.5.1，作者自己的模型线路，思考档位 max）。已部署项目里：主会话按派发手册把 `consistency-checker`（查第 5 章）和 `story-explorer`（查待回收伏笔）放在同一次 `task` 调用里并行派出，两个报告都交回（5 分 36 秒、49 秒），各自只用了 `read` / `grep` / `glob`；加 `mcp: none` 后查询员的工具表里不再有 MCP 工具。项目副本里走完第 6 章日更：主会话组装任务书后派 `narrative-writer`（13 分 23 秒），写手写出 2555 字正文并交回变更摘要、新增物申报表和读取清单；主会话跑章末检查、派检查员（5 分 36 秒，报出 1 条 S3）、改正文、同步设定、提交追踪底账，最后用白话向作者汇报。全程 40 分钟；其中一次 `task` 调用因缺 `context` 被拒，主会话补上后重派成功。
