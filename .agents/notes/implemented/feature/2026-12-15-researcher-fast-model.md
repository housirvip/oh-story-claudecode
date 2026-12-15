# Agent Note: 资料研究员默认改用快模型，关键查证才升级

Status: implemented
Date: 2026-12-15
Related: [omp 部署 7 个分工助手](2026-12-12-omp-agents.md)（`model: haiku` 映射到 `@smol` 的出处）、[资料研究助手改为 MCP 联网工具优先，CDP 降为最后兜底](2026-12-15-researcher-mcp-first.md)、[部署按宿主拆分](../architecture/2026-09-26-setup-by-host.md)（OpenCode 逐级选模型的白话角色名）

## Problem

`story-researcher` 模板钉的是 `model: sonnet`，和角色设计同一档。查资料是 7 个助手里最吃 token 的一类调用：每次搜 2-3 组搜索词、至少打开两个独立来源的正文，网页正文动辄几千字，全部进子会话上下文。档位排在中端意味着：

- Claude Code 上按 haiku 以外的模型计费；omp 不写 `model` 即继承主会话，ZCode 一律 `inherit`，Codex 的角色 TOML 不写模型——每次例行查证都按主会话同级的模型读几千字网页，而多数查证只是写章前核对一个习俗、一件器物、一条路线，最后只有几百字进参考资料。
- OpenCode 部署时把资料研究员和人物设计师放在同一级让作者选模型，作者的直觉是给两者配同一个中端模型。
- 仓库里已有的快模型档位（`haiku`）只给三个只读/机械角色用，最烧 token 的查资料路径反而没用上。

## Decision

- 模板 `skills/story-setup/references/templates/agents/story-researcher.md` 的 `model` 由 `sonnet` 改为 `haiku`，`maxTurns: 20` 不动；前沿注释写明理由（检索读大量网页，例行查证用快模型；很关键且要求准确的查证由调用方换强模型或自己查）。正文不变：来源分级、至少两个独立来源交叉、置信度口径本来就是独立于模型档位的流程约束。
- 路由 `skills/story/SKILL.md`「查资料」的派发说明加一句档位规则：例行查证直接派；资料很关键且必须准确时才用强模型——派发时能选模型就给这次调用选强模型，不能选就由主会话自己查（做法同助手不可用时的兜底）。
- 各宿主按既有映射落地：
  - omp：`scripts/generate-omp-agents.py` 的 `FAST_ROLES` 加入 `story-researcher`，产物前言多一行 `model: "@smol"`；`web_search` 与 `read` 不变，前言不写 `mcp`。同日稍后 omp 的联网途径改成 `magpie` 命令行优先，见 [omp 的资料研究员改用 magpie 命令行联网](2026-12-15-researcher-magpie-cli.md)。
  - Antigravity：`generate-antigravity-agents.mjs` 按 `haiku → flash` 落成 `model: flash`，生成器不改。
  - OpenCode：`deploy-opencode.md` 的分级表把 `story-researcher` 从中端移到低端，逐级提问与「部署明细」的模型配置摘要同步。
  - ZCode、Codex：生成器本来就不按模板档位选模型（ZCode 一律 `inherit`，Codex 的 TOML 不写模型），维持不变。
- `docs/architecture.md`、`docs/architecture_EN.md` 的角色表，`deploy-omp.md` 的 `model` 边界说明同步；`UPGRADING.md` 加一节白话说明。
- `agents_version` 不动，按发版节奏统一抬（同 MCP 优先那篇）。

## Alternatives considered

- **保持 `sonnet`，只靠流程约束保证准确。** 最强理由：不动任何宿主映射，零风险。不采用：例行查证占绝大多数，每次都按中端模型读几千字网页，正是查资料 token 账单的大头；维护者明确要求把这部分省下来。
- **加一个「深度研究」角色（强模型）与快模型研究员并存。** 最强理由：关键查证也能留在子会话里，不占主会话上下文。不采用：八个宿主的生成器、部署文档、「7 个角色」的测试断言、指令模板都要跟着改；关键查证少见，而 omp 的 `task` 工具没有按次选模型的参数（19.6.1 的 `tasks[]` 只有 `task`、`solutionSpace`、`name`、`agent`，且 `additionalProperties: false`），加角色也只解决其中一种情形。
- **关键查证也派快模型，拿回结果后由主会话复核低置信度条目。** 最强理由：token 全省在搜索与抓取这一侧，主会话只读结论。不采用：快模型报 high 的错误主会话看不到；关键资料要的是强模型从头读原文，这点 token 花得值。
- **让快模型研究员自己判断「这次很重要」再申请升级。** 最强理由：判断离信息最近。不采用：子会话换不了自己的模型，升级只能由调用方发起；资料重要与否取决于它在书里的位置，只有主会话知道。
- **在 ZCode、Codex 上也落快模型。** 最强理由：各宿主口径一致。不采用：ZCode 插件角色不认 Claude 的档位别名，生成器一律写 `inherit`；Codex 的角色 TOML 不写模型。写死具体模型名会把作者自己的模型配置带进仓库。
- **抬 `agents_version`。** 最强理由：已部署项目立刻收到重跑提示。不采用：[agents_version 笔记](../process/2026-05-08-agents-version-sole-staleness-authority.md)定的是发版 PR 统一抬版，开发期 PR 不抬。

## Consequences

- **收益**：例行查证在 Claude Code（haiku）、omp（`@smol`）、Antigravity（flash）上走快模型，更快也更省；OpenCode 重新部署时资料研究员归到便宜的一档。关键查证有明确的升级路径，不会被快模型悄悄做掉。
- **代价与已知上限**：
  - 快模型选来源、读正文弱于中端模型，例行查证的准确率靠流程约束（至少两个独立来源、冲突记录、置信度口径）兜底，没有实测数据。
  - ZCode、Codex 上查资料仍跟主会话同一个模型，快模型默认在这两端不生效。
  - 「很关键且必须准确」由主会话判断：判轻了关键资料由快模型做，判重了主会话多花上下文。
  - omp 没有按次选模型的参数，关键查证在 omp 上走「主会话自己查」，搜索结果进主会话上下文。
  - `story/SKILL.md` 4,526 → 4,600 字，预算 4,600 → 4,700（原因写进 `why`）；模板 5,659 → 5,722（预算 5,800，未调）。
  - 已部署项目要重跑 story-setup 才换上新前言（omp）或新模板（Claude Code）；只改了前言，ZCode 产物逐字不变。
  - 没有在任何宿主上跑真实查资料会话对比快模型与中端模型的结果。

## Verification

- `python scripts/lint-repo.py`：static、contracts、shared、numbering 全过。
- `node scripts/check-doc-budget.mjs`：本机是 `core.autocrlf=true` 的 CRLF 检出，检查器的 `文件#小节` 正则不认 CRLF 标题，基线就报「找不到」；与改动前逐行对比，只有这几行变了且都是 ok：`skills/story/SKILL.md` 4,600 / 4,700、主入口常规路由 4,600 / 4,700、资料研究路径 5,722 / 5,800、omp 部署分支 17,675 / 17,700、最坏叠加 50,094 / 50,500。
- `generate-omp-agents.py --check`、`generate-zcode-agents.py --check`（产物逐字未变）、`test-omp-agents.py`、`test-zcode-agents.py`、`test-handoff-contracts.py`、`test-agent-permissions.py`、`test-current-skill-contracts.py`、`test-static-check.py`：通过。
- Git Bash 下跑适配检查（脚本先转成 LF 副本，`python3` 转到本机 python）：`check-omp-adapter.sh` 静态与 `OMP_REAL_CHECK=1` 两遍、`check-zcode-adapter.sh`、`check-claude-adapter.sh` 通过；`check-opencode-adapter.sh` 在临时目录联接顶替 `.agents/skills`（本机检出没有符号链接）后通过，其中含「问作者的话里不出现内部 agent 名」对改过的两句提问的检查。
- `check-antigravity-adapter.sh`：生成（含向已有目录替换）、角色断言、漂移变异测试都过，随后停在 `test-antigravity-hook-merge.py` 的 `st_mode == 0o640`（Windows 没有 POSIX 文件模式，与本次无关）；单独生成后资料研究员落 `model: flash`，`test-antigravity-skills-deploy.py` 与 `test-antigravity-hooks.mjs` 单独跑通过。`check-codex-adapter.sh` 停在「`.agents/skills` 必须是相对路径符号链接」（同一环境原因）；`generate-codex-agents.mjs` 单独生成 7 份 TOML，资料研究员不带模型键。
- 真实 omp 19.6.1 在临时项目里解析新前言：助手名单里 `story-researcher` 带「configured models: `@smol` = `magpie/fnos/zcode/GLM-5.3-Flash`」，换回改动前的文件则没有模型标注（继承主会话）。没有调用模型。
