# Agent Note: omp 助手模型角色与思考档：创作 @task + high，四个 haiku 角色 @smol（high / xhigh）

Status: implemented
Date: 2026-12-18
Related: [omp 部署 7 个分工助手](2026-12-12-omp-agents.md)（本篇给创作角色写显式模型角色 @task，thinking-level 由不写改为逐角色钉档，其余不变）、[资料研究员默认改用快模型](2026-12-15-researcher-fast-model.md)（`@smol` 名单不变）

## Problem

omp 助手生成器只给快角色钉了 `model: "@smol"`，创作角色不写 `model`（继承主会话当前模型），所有角色都不写思考档位。推理型工作（正文创作、矛盾检测、抽取质量）跑在 omp 默认档上；omp 契约里的 `thinking-level` 前言字段（`task-agent-discovery.md`：取值 `off/minimal/low/medium/high/xhigh/max/auto`，模型没有可控档位时回退正常选择器）没有用上。

## Decision

`scripts/generate-omp-agents.py` 新增 `TASK_MODEL_ROLES` 与 `THINKING_LEVELS`，产物 `references/omp/agents/` 已重新生成：

- `narrative-writer`、`story-architect`、`character-designer`：`model: "@task"` + `thinking-level: high`。`task` 是 omp 内置 chat 模型角色（`model-roles.ts` MODEL_ROLES 里的 `TASK · Subtask`），可经 `modelRoles.task` 或 `/model` 角色视图单独配置；`resolveEffectiveAgentModelSelection` 对 `@task` 走角色解析并保留 source，不随主会话临时切模型漂移（区别于 `@default`——源码 `isSessionInheritedAgentPattern` 把 `@default` 归一为主会话继承，行为与不写 `model` 等价）。
- `chapter-extractor`、`story-explorer`、`story-researcher`：维持 `model: "@smol"`，`thinking-level: xhigh`（作者显式指定，先定 max 后改 xhigh）。
- `consistency-checker`：维持 `@smol`，`thinking-level: high`——按仓库映射约定（模板钉 haiku → `@smol`）留在快模型组，仍保持只读（`mcp: none`、无写工具）。
- `test-omp-agents.py` 改为按角色断言模型与档位（含 fixture 正反例）；`deploy-omp.md` 与 CONTRIBUTING.md 的差异清单同步。
- 在真实 omp 19.8.1 的临时项目里 `omp render-system --tool=task` 实测：7 个助手全部解析，工具白名单、只读标记、BLOCKING 全部正确。`@task` 在未配置 `modelRoles.task` 时落主会话模型、roster 不带标注（`task/index.ts` 的 `configuredAgentModels` 对角色展开为空的选择返回空）；配置角色后即按该角色解析并显示标注，无需重新部署。

## Alternatives considered

- **创作角色写 `@default` 或不写 `model`（主会话继承）。** 最强理由：零配置，模型跟会话走，用户切什么写手用什么。不用：作者指定 `task` 角色；继承语义把「会话临时模型」也继承进来，正文质量跟着会话状态漂移，`@task` 才能经 `modelRoles.task` 独立配置。
- **机械抽取/检索三角色维持 omp 默认档（初版选择）。** 最强理由：这三类是调用频率最高的角色，省 thinking token、降延迟，质量由流程约束（批次边界、来源分级、多源交叉）兜底。不用：作者复核后显式指定高档位、最终定 `xhigh`，按作者决定落地；档位在不支持可控档位的模型上自动失效，无破坏风险。
- **一致性检查员升 `@slow`（中途试过，已回退）。** 最强理由：检查员是七个角色里唯一的推理型审查，作者把 `modelRoles.slow` 配成 GLM-5.4 `:max` 后，slow 档正是为这类负载准备的。回退原因：作者复核指出仓库映射约定是「模板钉 haiku → `@smol`」（`2026-12-15-researcher-fast-model.md` 同一约定），且检查员每章写后都跑，GLM-5.4 max 按章计费成本高；按约定回退 `@smol` + high。以后要升档，入口是把它移出 `FAST_ROLES` 加 `SLOW_MODEL_ROLES`。

## Consequences

- 收益：思考档位逐角色显式固定；创作角色挂到可独立配置的 `task` 工作角色上，`modelRoles.task` 一处改即可给写手/架构/角色设计整体换模型；档位与模型有按角色的正反测试锁住。
- 代价：`xhigh` 档落在调用频率最高的抽取/查询/检索角色上，thinking token 与延迟上升（快模型按其支持的档位取最高档执行；无可控档位则空操作）；`@task` 未配置 `modelRoles.task` 时落到该角色缺省链（通常即主模型，行为不变但需要配置才能体现分工）；`deploy-omp.md` 差异清单两条的字数成本（预算内）。
- 后续调档或换角色别名，入口是生成器的 `TASK_MODEL_ROLES` / `THINKING_LEVELS` 加重新生成。
