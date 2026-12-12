# Agent Note: 新增 omp（oh-my-pi）宿主适配：进程内 Hook、项目命令、守卫带宿主须知

Status: implemented
Date: 2026-12-12
Related: [五端 Hook 引擎统一收口到单一 Node.js 共享核](../architecture/2026-11-21-unify-hooks-single-node-core.md)、[story-setup 按宿主拆分](../architecture/2026-09-26-setup-by-host.md)、[omp 部署 7 个分工助手](2026-12-12-omp-agents.md)（翻转本篇「不部署助手」的决定）

## Problem

omp（oh-my-pi，pi-coding-agent 的分支）本就能发现本套件的 14 个 skill：它自带 Claude Code 提供方，读项目 `.claude/skills/*/SKILL.md`，在已部署 Claude Code 的写作项目里 `omp skill list` 能列出全部 14 个。但 hook 一个都不跑：

- omp 不读 `.claude/settings*.json`，也不读 `.zcode/`；它的 hook 是放在 `<项目>/.omp/hooks/pre|post/*.{ts,js}` 的**进程内模块**（`export default function (pi) { pi.on(...) }`），不是走 stdin/stdout 的命令进程。
- 仓库原有 7 个宿主里没有 omp：`story-setup` 认不出它（在已部署 Claude Code / ZCode 的项目里会按别的宿主重部署），没有 omp 版部署文件、指令块和命令。
- 结果是在 omp 里写书，写正文前硬阻断、写后兜底检查、commit 提醒、会话与压缩提醒全部缺席，`/story-long-write` 这类斜杠命令也不存在（只认 `.omp/commands/`）。

## Decision

### 入口与宿主识别

- `story-setup` 新增第 9 个 `target_cli`：`omp`。SKILL.md Phase 1 的识别信号加两条：安装位置带 `.omp/`；`.omp/hooks/pre/story_omp_hook.js` 或 `AGENTS.md` / `.omp/AGENTS.md` 里的 omp 段（标题行含 `网文写作工具集（omp）`）。提问选项与多端组合都含 omp，omp 里重跑部署写作 `/skill:story-setup`。
- `references/deploy-omp.md` 是 omp 的部署文件；`references_dir` 写 `.omp/skills/story-setup/references/agent-references`；`merge-project-instructions.js` 认 `--host omp`（管理块标记 `oh-story:omp`）。
- `check-story-setup-deployment.sh` 的宿主部署文件清单从 8 份加到 9 份，`doc-budget.json` 登记 `deploy-omp.md` 分支（单端 16,482 / 16,500；9 端全选 48,901 / 50,500，沿用 `path_ceiling.exempt`）。

### 部署产物

| 产物 | 位置 | 说明 |
|---|---|---|
| 14 个 skill | `.omp/skills/<name>/` | omp 原生位置，整份拷贝，优先级最高 |
| 同一批 skill | `.claude/skills/<name>/`（仅当项目里已有这 14 个 oh-story 目录） | omp 也读 `.claude/skills/`；两份内容不同时同一个 skill 会列成 `story` 和 `claude/story` 两条，所以用同一份源刷新 |
| 14 条命令 | `.omp/commands/<name>.md` | `description` + `argument-hint`，正文写「读取 `skill://<name>`」和 `$ARGUMENTS` |
| Hook 入口 | `.omp/hooks/pre/story_omp_hook.js` | ESM 默认导出工厂 |
| 共享核 | `.omp/hooks/story_hook_core.js` | 部署时从 `references/templates/hooks/` 复制；仓库里不留第二份 |
| 指令块 | `.omp/AGENTS.md`（项目里已有它时），否则根 `AGENTS.md` | 写进 omp 实际会读的那一份；项目只有 Claude 的说明文件时不写 |

### Hook 适配器

`references/omp/hooks/pre/story_omp_hook.js` 只做事件翻译，判定全部来自共享核：

| Claude Code 的挂载 | omp 事件 | 返回 |
|---|---|---|
| SessionStart + detect-story-gaps | `context` | 主会话每次请求尾部追加一条不落盘的 custom 消息，每次现算 |
| PreToolUse pre-tool-prose-guard / pre-tool-commit-advisory | `tool_call` | `{ block, reason }` 阻断；`{ additionalContext }` 非阻断提醒 |
| PostToolUse post-tool-prose-check | `tool_result` | `{ additionalContext }`；`isError` 时不查 |
| PreCompact | `session.compacting` | `{ context }` 进压缩摘要 |
| PostCompact | `session_compact` / `auto_compaction_end` 置位，下一次 `context` 发恢复提醒 | |
| SessionEnd | `session_shutdown` | `STORY_SESSION_LOG=1` 时写 `追踪/session-log.txt` |

- 子代理会话靠 `ctx.agent.kind === "sub"` 识别：不注入会话上下文，写前/写后守卫照常生效。
- omp 的 `edit` 一次补丁可改多个文件，目标由 `@@:open <path>` 行声明；适配器自己解析这些行（`\` 开头的转义行不算，`#1a2b` hashline 标签剔除），并兼容事件上的 `path` / `paths`。
- **适配器绝不向外抛**：omp 的 `tool_call` 处理器抛错或超时按 fail-CLOSED 拦下工具调用。所有处理器包一层 try/catch，异常放行并 `pi.logger.warn`。

### 说明文件与宿主须知

omp 每个目录深度只发一份说明文件。omp 19.5.1 上截获 8 组真实请求（本地假服务端，`-p` 会话）量出的优先级：`.omp/AGENTS.md` > `.claude/CLAUDE.md` > 根 `CLAUDE.md` = 根 `AGENTS.md`，后两者并列时发的是 `CLAUDE.md`（`claude-md` 与 `agents-md` 同为优先级 10）；只有 `.claude/`、`.omp/` 目录而没有这些文件时不影响。`omp render-system` 显示的却是 `AGENTS.md`，不能拿它判断。

因此分两层：

1. 指令块写进 omp 实际会读的那一份。项目里已有 `.omp/AGENTS.md` 就合并进它，不新建（新建会整份遮住项目根的说明）；没有它、但项目根有 `CLAUDE.md` 或 `.claude/CLAUDE.md` 时不写，因为那是 Claude 的说明文件；都没有（omp-only 项目、只部署过 ZCode 等读 `AGENTS.md` 的项目）才合并进根 `AGENTS.md`，内容与其他宿主的管理块对齐（路由表、文件结构、协作约定、Compact 后恢复）。
2. 每次 `context` 消息开头固定带一条 omp 宿主须知：当前宿主是 omp、Skill 直接读 `skill://名字`、`/story-*` 命令可用。它不依赖任何说明文件，指令块没写或读不到时靠它补上 omp 与 Claude Code 的差异。（分工助手那一句后来改成按部署现状写，见 [omp 部署 7 个分工助手](2026-12-12-omp-agents.md)。）

### 守卫与测试

- `scripts/check-omp-adapter.sh`（CI 静态）：ESM 入口与 CJS 共享核语法、14 条命令与 skill 一一对应、部署清单锚点、指令合并；`OMP_REAL_CHECK=1` 时用本机 omp 在临时项目里经 omp 自己的加载器加载 Hook，并确认 14 个 skill 以 `native:project` 被发现。
- `scripts/test-omp-hooks.mjs`（`node:test`，CI 三平台）：事件面注册、写前阻断（`write` / `@@:open` 多文件 `edit` / `paths` / bash 重定向）、写后检查、会话上下文与压缩后恢复提醒、压缩摘要、会话日志、异常放行、从仓库源码树直接运行。
- `lint-repo.py` 的 `DEPLOYED_RUNTIME_PREFIXES` 加 `.omp/`。

### 边界

Phase 1 不部署 omp 规则与 7 个专业助手：不创建 `.omp/agents/`、`.omp/rules/`，不修改用户主目录。涉及助手的 skill 按既有 solo/direct 降级，`story`、`story-import`、`story-review`、`story-short-write` 的 SKILL.md 写明 omp 下直接串行。

助手这一条已翻转：7 个角色部署为 omp 任务助手，见 [omp 部署 7 个分工助手](2026-12-12-omp-agents.md)。规则仍不部署。

## Alternatives considered

- **做成 omp 插件（像 Claude Code、ZCode 那样出插件清单）。** 最强理由：一条安装命令，升级跟着插件走。不用：omp 的 hook 是按 `<cwd>/.omp/` 发现的项目级扩展，装了插件也得往项目里放 Hook；本仓库所有宿主的 Hook 与参考资料都由 `story-setup` 落到项目里，omp 没有理由走第二条路。
- **Hook 复用 `story_hook_cli.js`，当 stdin/stdout 命令进程跑。** 最强理由：不写新适配器，与 Claude Code 端同一条代码路径。不用：omp 没有命令式 hook，只认进程内的 JS/TS 工厂；适配器只能做事件翻译。
- **CommonJS 工厂（`module.exports = fn`），与 ZCode 适配器同形。** 最强理由：仓库里其他 `.js` 都是 CommonJS，不引入第二种模块形态。不用：omp 的扩展加载器把入口固定按 ESM 求值，实测报 `Extension does not export a valid factory function`，工厂根本不执行。折中是入口用 ESM、共享核仍是 CommonJS，用 `createRequire(import.meta.url)` 加载。
- **在 `references/omp/` 放一份 `story_hook_core.js`。** 最强理由：源码树与部署布局同形，测试不用回退路径。不用：同一份核出现两处必然漂移；`check-omp-adapter.sh` 明确禁止仓库里出现第二份。
- **指令块始终合并进根 `AGENTS.md`（最初方案）。** 最强理由：与其他读 `AGENTS.md` 的宿主完全一致，只有一条规则。不用：抓包证明有 `CLAUDE.md` 时 omp 根本读不到它，写了只是给读 `AGENTS.md` 的其他工具添一段与它们无关的说明。
- **每次部署都新建 `.omp/AGENTS.md` 来放 omp 块（omp 原生说明文件，优先级 100）。** 最强理由：omp 一定读得到，永远不被别的文件遮住。不用：omp 每个目录深度只发一份说明文件，它会整份遮住项目根的 `AGENTS.md` / `CLAUDE.md`，作者自己写在根说明里的内容（如版本管理与书目说明）在 omp 里就没了。项目本来就有 `.omp/AGENTS.md` 时另当别论：那时 omp 只读它，omp 块合并进去。
- **把 omp 块也写进 `CLAUDE.md`。** 最强理由：有 `CLAUDE.md` 的项目里 omp 读的就是它。不用：Claude Code 也读 `CLAUDE.md`，会在自己的说明里看到「本项目已接入 omp」。
- **会话上下文每个会话算一次并缓存（对齐 Claude Code 的 SessionStart）。** 最强理由：与 SessionStart 语义一致，每会话只付一次成本。不用：实测一个真实长篇项目一次约 4–9 毫秒，每次请求现算的代价可以忽略，而缓存会漏掉会话中途新建的书目与缺口（测试里就出现过空结果被缓存、之后永远不注入的缺陷）。
- **不复制 skill 到 `.omp/skills/`，只靠 omp 读 `.claude/skills/`。** 最强理由：已部署 Claude Code 的项目里什么都不用装，14 个 skill 已经可见。不用：omp-only 项目没有 `.claude/skills/`；而且从项目副本重跑部署时，执行目录必须是含 omp 适配器的 `.omp/skills/story-setup/`。
- **命令正文写 `skill://<name>/SKILL.md`。** 最强理由：与 omp 系统提示里列出的地址一模一样。不用：仓库守卫把 `<skill>/SKILL.md` 判为跨 skill 引用；裸 `skill://<name>` 在 omp 里读到的就是 SKILL.md（`omp read skill://story` 实测），改用裸地址。
- **部署 7 个专业助手与规则。** 最强理由：omp 下也能恢复分工写作。不用：omp 的任务助手定义契约、`skills` 白名单与 `task` 的 `agent` 派发和 Claude 模板差异大，需要单独设计；先按 solo/direct 降级，新增时另开笔记。→ 已另开并落地：[omp 部署 7 个分工助手](2026-12-12-omp-agents.md)。

## Consequences

收益：

- omp 里写书有了与其他五端同一份核的写前阻断、写后兜底、commit 提醒、会话与压缩提醒；Hook 在 omp 进程内运行，不依赖 PATH 中的 `node`。
- omp 里有了 `/story-*` 命令；`story-setup` 认得 omp，不会再按别的宿主重部署。
- 宿主须知由 Hook 带进每次请求，不依赖 omp 的说明文件优先级；以后 omp 调整优先级也不会丢。

代价与边界：

- 多一个宿主要维护：新增 skill 或改 `edit` 补丁格式、改 omp 事件面时都要同步 `references/omp/` 与适配器。
- 事件面只按 omp 19.5 的文档与源码核对、在 19.5.1 上实测，更早版本未验证。
- omp 下没有分工助手与规则，审稿、排纲、写正文由当前对话单独完成，长篇效率低于 Claude Code / ZCode。（助手后来由 [omp 部署 7 个分工助手](2026-12-12-omp-agents.md) 补上；规则仍不部署。）
- `.omp/commands/` 里被 `.gitignore` 规则直接匹配到的命令会静默消失；部署算法用 `git check-ignore` 检查并写进报告，不改作者的 `.gitignore`。
- 项目 `.omp/skills/` 是部署快照，会遮蔽全局安装的新包；升级后要从更新后的安装副本重跑。

## Verification

在 Windows 10.0.26300、Node 24.18.0、omp 19.5.1 上，改动全部完成后执行：

- `python3 scripts/lint-repo.py`：PASS（static, contracts, shared, numbering）。
- `node scripts/check-doc-budget.mjs`：本机工作区是 CRLF（`core.autocrlf=true`），检查器的小节正则不匹配行尾 `\r`，HEAD 与改动后同样报 9 条「登记的小节找不到」；把同一份改动放到 LF 副本里跑，退出码 0，omp 分支与 9 端叠加都在预算内。
- `OMP_REAL_CHECK=1 bash scripts/check-omp-adapter.sh`：通过，omp 自己的加载器加载了 Hook，14 个 skill 以 `native:project` 被发现。
- `bash scripts/check-story-setup-deployment.sh`、`check-claude-adapter.sh`、`check-zcode-adapter.sh`、`check-openclaw-skills.sh`、`check-reasonix-adapter.sh`：通过。`check-codex-adapter.sh` 与 `check-opencode-adapter.sh` 在把 `.agents/skills` 还原成符号链接的副本里通过；本机检出里它是一份普通文件，直接跑会失败，与本次改动无关。
- `test-static-check.py`、`test-current-skill-contracts.py`、`test-handoff-contracts.py`、`test-shared-references.py`、`test-agent-permissions.py`、`test-antigravity-skills-deploy.py`、`check-plugin-packaging.py`、`test-plugin-packaging.py`：通过。`test-doc-budget.py::test_section_anchor_counts_only_that_section` 与 `test-shared-assets.py` 在 HEAD 的干净副本上同样失败（Windows 下的 CRLF 与文件权限位），与本次改动无关。
- `node --test scripts/test-story-hook-core.mjs scripts/test-claude-hooks.mjs scripts/test-codex-hooks.mjs scripts/test-antigravity-hooks.mjs scripts/test-zcode-hooks.mjs scripts/test-omp-hooks.mjs`：33 项全过。
- 按 `deploy-omp.md` 的步骤在一个已部署 Claude Code + ZCode 的真实项目的配置镜像里部署两遍：第二遍文件树不变（部署标记时间戳除外），`AGENTS.md`、`CLAUDE.md` 未改动；`omp skill list` 列出 14 个 story skill 且无 `claude/*` 重名；真实 omp 会话（`--mode rpc`）的 `get_available_commands` 返回 14 条 `/story-*` 与 `/browser-cdp`。
- 在临时 git 项目里逐条改 `.gitignore`，看 omp 19.5.1 还加载不加载 `.omp/` 下的内容：规则直接匹配到命令文件时（`.omp/commands/zz.md`、`.omp/commands/*`、`.omp/commands/*.md`、`*.md`、`**/.omp/commands/**`）命令不可见；只忽略目录本身时（`.omp/`、`.omp/commands`、`.omp/commands/`、`.omp/*`、`.omp/**`）命令仍可见。skill、hook 与 `.omp/AGENTS.md` 在这些规则下都照常加载。所以「整个 `.omp/` 被 git 忽略」当天还能用，但靠的是 omp 没把目录规则套到目录内的文件上，部署方案不依赖它。
- 截获 8 组真实请求量出说明文件优先级（omp 19.5.1）：只有 `AGENTS.md` 发 `AGENTS.md`；根 `AGENTS.md` 与 `CLAUDE.md` 并存发 `CLAUDE.md`，加 `.claude/`、`.omp/` 目录（里面没有说明文件）不变；有 `.omp/AGENTS.md` 时只发它；没有它而有 `.claude/CLAUDE.md` 时只发 `.claude/CLAUDE.md`。`check-omp-adapter.sh` 另验证指令块能合并进已有的 `.omp/AGENTS.md` 且保留块外内容。
- 用本地假服务端截获真实 omp 会话的请求体（`-p` 与 `--mode rpc`，未产生外部调用）：系统提示带的是 `CLAUDE.md` 的 Claude 块，请求末尾多出一条 Hook 注入的消息，内容为 `[story omp]` 宿主须知；把部署标记改成过期版本后，同一条消息里出现 `[WARN] story-setup agents_version=46 低于 v47`。
- 在已部署 Claude Code + ZCode 的真实写作项目（Windows，同时有根 `CLAUDE.md` 与 `AGENTS.md`）里按同一套步骤部署：`AGENTS.md`、`CLAUDE.md` 未改动；`omp skill list` 14 个 story skill 各一条、来源 `native:project`；真实会话里 14 条命令可见；经部署后的适配器调用，有细纲的章放行、无细纲的章被拦、`echo >` 写正文被拦，请求体里带宿主须知与当前书目。
