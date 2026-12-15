# omp 部署

`target_cli` 含 `omp` 时，由 SKILL.md Phase 2 完整读取并依次执行本文件。路径检查、幂等重跑、残留清理、部署标记、模板占位符、项目指令合并和报告遵循 SKILL.md 的公共规则。`references/omp/` 提供 AGENTS、14 Commands、7 个分工助手与 omp 进程内 Hook 适配器。

## 部署清单（机械可检查）

| Source path | Target path | Owner class | Merge mode | Validation check |
|-------------|-------------|-------------|------------|------------------|
| `skills/story-setup/references/omp/AGENTS.md.tmpl` | `.omp/AGENTS.md`（项目里已有它时），否则根 `AGENTS.md`（项目没有 Claude 说明文件时） | user+managed | managed block merge | contains omp `skill://` routing and solo/direct fallback |
| repository `skills/{browser-cdp,story*}/` | `.omp/skills/{browser-cdp,story*}/` | story-setup managed for known skill names | replace known skill dirs only | 14 `SKILL.md` files exist |
| repository `skills/{browser-cdp,story*}/` | `.claude/skills/{browser-cdp,story*}/`（仅当项目里已有这 14 个 oh-story 目录） | story-setup managed for known skill names | replace known skill dirs only | 与 `.omp/skills/` 里的是同一份 |
| `skills/story-setup/references/omp/commands/` | `.omp/commands/` | story-setup managed for known command names | replace known command files only | 14 commands carry `description` and `$ARGUMENTS` |
| `skills/story-setup/references/omp/hooks/pre/story_omp_hook.js` | `.omp/hooks/pre/story_omp_hook.js` | story-setup managed | replace | ESM syntax valid; hook contract tests pass |
| `skills/story-setup/references/templates/hooks/story_hook_core.js` | `.omp/hooks/story_hook_core.js` | story-setup managed | replace | Node syntax valid; hook contract tests pass |
| `skills/story-setup/references/omp/agents/` | `.omp/agents/` | story-setup managed for the 7 known role names | replace known role files only | 7 role files, each `name:` matches its filename; read-only roles list no `write`/`edit`/`bash` |
| generated sentinel | `.story-deployed` | story-setup managed | replace | contains `agents_version`, `setup_skill_version`, `target_cli`, `resolver_strategy`, `references_dir` |

`references/omp/hooks/pre/story_omp_hook.js` 是 omp 的进程内扩展（ESM 默认导出工厂），把 omp 的 `tool_call`、`tool_result`、`context`、`session.compacting`、`session_compact`、`auto_compaction_end`、`session_shutdown` 事件接到共享核 `story_hook_core.js`（与 Claude / Codex / OpenCode / ZCode / Antigravity 同一份）：

- 写前守卫覆盖 `write`、`edit`（含一次改多个文件的 `@@:open` 补丁）与 `bash` 命令里识别出的正文写入目标；写后检查覆盖 `write`、`edit`；commit 提醒挂在 `bash` 的 git commit 上。主会话与子代理会话都生效。
- 会话写作信息（部署自检、当前书目、连续性与拆文缺口）只进主会话：每次模型请求尾部带一份，每次现算，不落盘；压缩后的第一次请求换成恢复提醒。
- 开头固定带一条 omp 宿主须知（直接读 `skill://`、`/story-*` 命令），分工助手怎么用按项目里有没有 `.omp/agents/narrative-writer.md` 现写，`AGENTS.md` 里的 omp 块读不到时靠它补上。
- 适配器异常一律放行：omp 的 `tool_call` 处理器抛错会按 fail-closed 拦下工具调用，所以适配器不向外抛。

## Agent 边界

**omp 部署 7 个项目助手，不部署规则**：不创建 `.omp/rules/`，也不修改用户主目录。助手是 omp 的任务助手（`.omp/agents/*.md`，`name`、`description` 加正文即系统提示），由 `scripts/generate-omp-agents.py` 从 Claude 模板生成并提交到 `references/omp/agents/`；改模板后重新生成。与 Claude 模板的差异：

- `tools` 是白名单：`disallowedTools` 的限制靠不列出对应工具实现，只读角色在 omp 里根本没有 `write`/`edit`/`bash`。
- 只读角色另加 `mcp: none`：omp 把 MCP 工具叠加在白名单之外，不关掉的话检查员和查询员也能看到会联网或写入的 MCP 工具。
- 不写 `thinking-level`：档位由 omp 决定；要给某个角色钉档位，在生成器里加。
- 调用形状是 `task({context, tasks})`：`tasks[]` 每项带 `agent`，`context` 必填（写项目目录与本次目标），缺了整次调用被拒。
- 全部 `blocking: true`：omp 默认把子助手放后台，主会话会在写手交稿前继续往下走；阻塞后结果随本次 `task` 调用返回。
- `skills: []`：子会话不带 14 个 skill 的清单，参考资料按路径读；omp 也不把项目说明文件发给子会话。
- `model`：模板钉 haiku 的四个角色（三个只读/机械角色加资料研究员）用 omp 快模型角色 `@smol`（没有可用模型时 omp 回退主会话模型），创作角色不写 `model`、继承主会话，同 ZCode。
- omp 没有 `maxTurns`，子助手默认有 200 次请求的软预算。
- 不移植 Claude 的单角色 inline hook：拆文助手的单文件写入范围由角色正文约束，调用方复核回执与产物路径，同 ZCode。

## omp 部署算法

项目部署 Skills、Commands、Hooks 与指令块；没有 omp 插件清单，也不合并任何 omp 配置文件。

1. 确认 PATH 中存在 `node`（部署用的路径安全检查与指令合并脚本需要；Hook 本身不需要）。不可用时停止，不手工复制绕过检查。
2. 复制仓库当前 `skills/` 下 14 个包含 `SKILL.md` 的目录到 `.omp/skills/{skill-name}/`；仅替换这些已知目录（替换前按 SKILL.md 清理各已知 skill 目录内源端已删除的旧文件），保留用户其他 Skills。项目副本是整份 skill 拷贝，agent references 只使用当前规范前缀 `.omp/skills/`。项目 `.claude/skills/` 下已经有这 14 个 oh-story 目录时（之前给 Claude Code 装过），用同一份源刷新它们：omp 也会读 `.claude/skills/`，两份内容不同时，同一个 Skill 会在 omp 的列表里出现两次（`story` 和 `claude/story`）；没有这些目录就不创建。
3. 复制 `references/omp/commands/*.md` 到 `.omp/commands/`；仅替换 14 个同名命令，保留用户其他 Commands。
4. 复制 `references/omp/hooks/pre/story_omp_hook.js` 到 `.omp/hooks/pre/`、`references/templates/hooks/story_hook_core.js` 到 `.omp/hooks/`。共享核必须留在 `.omp/hooks/` 这一层：放进 `pre/` 或 `post/` 会被 omp 当成第二个扩展加载。
5. omp 每个目录深度只发一份说明文件，实测优先级是 `.omp/AGENTS.md` > `.claude/CLAUDE.md` > 根 `CLAUDE.md` = 根 `AGENTS.md`（并列时发 `CLAUDE.md`）。指令块按 SKILL.md「项目指令合并」（`--host omp`，管理块标记 `oh-story:omp`）写进 omp 会读的那一份：
   - 项目有 `.omp/AGENTS.md` → 合并进它。不要新建这个文件，它会整份遮住项目根的说明。
   - 没有它，但项目根有 `CLAUDE.md` 或 `.claude/CLAUDE.md` → 跳过：omp 读的是 Claude 的说明文件，omp 专属约定由 Hook 每次请求带上。
   - 都没有 → 合并进根 `AGENTS.md`。
6. 检查 `.gitignore`：项目是 git 仓库时执行 `git -C "{项目}" check-ignore -q .omp/commands/story.md`，退出码为 0 说明有规则忽略到命令文件，`/story-*` 命令可能不出现。此时不要改作者的 `.gitignore`，按下方「安装报告必须提示」说明。非 git 项目跳过本步。
7. `.story-deployed` 的 `target_cli` 写入 `omp` 或多端组合，`references_dir` 写 `.omp/skills/story-setup/references/agent-references`。不创建 Claude 的 `.claude/.agents-pending-restart`。
8. 复制 `references/omp/agents/*.md` 到 `.omp/agents/`；仅替换这 7 个同名角色文件，保留用户自己的助手。omp 直接列目录发现助手，不看 `.gitignore`，这个目录入库或忽略都可以。

升级后重跑须从**更新后的安装副本**运行 story-setup：项目 `.omp/skills/story-setup/` 是上次部署的快照，在 omp 里优先级高于全局安装，拿它当执行目录只是用旧版覆盖自己。旧副本遮蔽新包时，先把项目 `.omp/skills/story-setup/` 移出备份再部署。

## 验证

- 检查 `.omp/skills/` 下 14 个 Skills 与 `.omp/commands/` 下 14 个 Commands，验证 frontmatter、命名与 `$ARGUMENTS`
- 项目里另有 `.claude/skills/` 的 oh-story 副本时，确认这 14 个目录与 `.omp/skills/` 里的内容一致
- 检查 `.omp/hooks/pre/story_omp_hook.js` 与 `.omp/hooks/story_hook_core.js` 存在：`node --check .omp/hooks/story_hook_core.js` 通过；`node --input-type=module --check < .omp/hooks/pre/story_omp_hook.js` 通过（适配器是 ESM，不能直接 `node --check`）
- 写了指令块时，检查目标文件（`.omp/AGENTS.md` 或根 `AGENTS.md`）含 omp 管理块、`skill://` 路由与「由当前对话直接完成」的降级说明
- 检查 `.omp/agents/` 下 7 个角色文件，文件名与 `name:` 一致；`consistency-checker`、`story-explorer` 的 `tools` 只有 `read, grep, glob`；没有创建 `.omp/rules/`
- 检查 `.omp/skills/story-setup/references/agent-references/` 完整且所有 reference 路径可解析
- 当前环境能运行 `omp` 时，在项目根执行 `omp render-system --no-skills --no-rules > /dev/null`、`omp skill list --json` 与 `omp render-system --tool=task`：14 个 story skill 的来源为 `native:project`，助手名单里有这 7 个角色且都带 `BLOCKING`，`~/.omp/logs` 里没有新增提到 `story_omp_hook.js` 加载失败或 `Failed to read agent file` 的日志。跑不了就记为「未验证」，不写通过。`omp render-system` 只用来确认 Hook、助手和 Skill 列表；它显示的说明文件和真实请求不一致，不要拿它判断 omp 读哪份

## 安装报告必须提示

- **新开一个 omp 会话**：写作守卫和分工助手都在会话启动时加载，当前会话不会补加载。生效判断：新会话里输入 `/extensions`，列表里有 `story_omp_hook`；输入 `/agents` 能看到 `narrative-writer` 等 7 个角色。
- 7 个分工助手已装好，写作流程会在该用的步骤派出它们；写手交稿可能要等几分钟。只有角色缺失或派出失败时，才会改由当前对话直接完成并告诉你。
- 项目根有 `CLAUDE.md` 时，omp 读的是 `CLAUDE.md`（Claude Code 的说明块），不是 `AGENTS.md`；omp 专属的几条约定由写作守卫在每次对话里带上，不用另外处理。
- 有 `.omp/AGENTS.md` 时 omp 只读这一份，项目根的 `AGENTS.md`、`CLAUDE.md` 不会发给 omp（omp 自己的规则）；需要 omp 知道的内容写进它。
- 用法：`/story-long-write 写第5章`，或 `/skill:story-long-write 写第5章`。
- `.gitignore` 规则直接匹配到命令文件时（如 `*.md`），omp 不加载这些命令，只剩 `/skill:` 一种写法；只忽略目录（`.omp/`）时仍能加载，但这是 omp 对 gitignore 支持不全，别依赖。建议 `.omp/commands/` 不被忽略。
- 写作流程的其他脚本仍需要 Node.js 18+；守卫本身在 omp 里运行，不额外依赖。
- Hook 事件面按 omp 19.5 的官方文档与源码核对，并在 omp 19.5.1 上实测；更早的 omp 版本未验证，守卫缺失或命令不出现时先升级 omp。
