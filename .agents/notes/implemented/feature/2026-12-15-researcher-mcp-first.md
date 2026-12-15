# Agent Note: 资料研究助手改为 MCP 联网工具优先，CDP 降为最后兜底

Status: implemented
Date: 2026-12-15
Related: [导入、审稿、去味、部署与路由按作者时刻重组](../architecture/2026-10-17-other-skills-by-moment.md)（资料研究改用 node 探测浏览器端口的出处）、[omp 部署 7 个分工助手](2026-12-12-omp-agents.md)（omp 生成器把 WebSearch/webReader 改写成 `web_search` 与 `read` 的对照表）、[omp 的资料研究员改用 magpie 命令行联网](2026-12-15-researcher-magpie-cli.md)（修正本篇对 omp 子代理能用 MCP 工具的推断）

## Problem

`story-researcher` 模板的工具优先级是「CDP 优先，WebSearch 兜底」：每次查资料第一步先用 node 探测浏览器调试端口，端口开着就用 `agent-browser --cdp` 在 Google/Bing 搜、从 DOM 抠链接、导航、`wait 5000`，再截正文前 8000 字符。宿主已经接了 MCP 搜索与网页抓取工具时，这条最重的路线仍排在最前：

- 每次搜索都要在作者正在用的 Chrome 里导航，Google 不可达再换 Bing，每跳一次等 5 秒；端口没开还得作者同意才能启动浏览器。
- omp 把全部 MCP 工具叠加在角色白名单之外（前言不写 `mcp` 就全带），工具表里资料研究员每次调用都带着 MCP 搜索/抓取工具，却按模板先去开浏览器。（2026-12-15 更正：工具表里列着不等于调得通，作者实测 omp 子代理里调不到 MCP 工具，omp 的资料研究员后来改走 `magpie` 命令行，见 [omp 的资料研究员改用 magpie 命令行联网](2026-12-15-researcher-magpie-cli.md)。）
- 抓取工具打不开某一页时没有「换真实浏览器打开这一页」的路径，降级方向只有「CDP 不可用 → 内置工具」一种。

## Decision

- 模板 `skills/story-setup/references/templates/agents/story-researcher.md` 的优先级是 **MCP 联网工具 → WebSearch/webReader → CDP**。MCP 联网工具按名字特征识别：工具列表里名字通常以 `mcp__` 开头、含 search（搜索）或 fetch / scrape / extract（抓取网页）的那两类，其余 MCP 工具不碰；搜索结果只用来定位来源，正文要打开页面读到。
- 工作流五步：第一步接收查询并构造搜索词（原先在 CDP 步骤里，三条途径共用）；第二步 MCP 搜索并抓取，某页抓取失败先换下一个来源，非它不可才留到第四步用 CDP 打开；第三步宿主内置 WebSearch/webReader，工具权限没授予时直接进第四步；第四步 CDP，node 探测端口的命令从第一步搬到这里，Google 失败换 Bing，Bing 也失败换其余搜索词再搜；第五步多源交叉并整理输出，多源交叉从 CDP 子步骤提为三条途径通用。
- 置信度口径从「走内置兜底就封顶 medium」改为按证据：只读到搜索摘要、没打开原文的信息才封顶 medium；MCP 抓取读到正文不封顶。返回 JSON 的 `search_engine` 取值增加 `mcp`。
- 全部途径都失败时照旧返回 `status: "failed"`，端口没开写 `cdp_unavailable`，由主会话征得作者同意后启动浏览器再派，或主会话自己检索；不编造。
- 各宿主：
  - omp：`generate-omp-agents.py` 跟着模板改写，次选是 `web_search` 加能读网址的 `read`；产物 `references/omp/agents/story-researcher.md` 重新生成，前言不变。omp 子代理里 MCP 联网工具调不通，同日改为 `magpie` 命令行优先，见 [omp 的资料研究员改用 magpie 命令行联网](2026-12-15-researcher-magpie-cli.md)。
  - ZCode：正文逐字跟随模板，产物重新生成。
  - Codex、OpenCode：部署期生成的正文逐字跟随模板，不改生成器。
  - Antigravity：自定义子代理不假定有 MCP 与内置联网工具，生成器删掉第二、三步，只留「CDP 可用时研究，否则交回父会话」，步骤重新编号为三步；适配锚点换成新模板的句子（核心原则、MCP 说明句、优先级代码块、失败协议小节、两处步骤标题、`search_engine` 取值），漂移时生成器退出 2，`check-antigravity-adapter.sh` 的变异测试改钉 MCP 说明句。
- 路由 `skills/story/SKILL.md`：`story-researcher` 不可用时主会话自己搜，同样 MCP 搜索与抓取工具优先。
- `agents_version` 不动，按发版节奏统一抬；`UPGRADING.md` 加一节说明新查法与重跑部署的办法，`docs/architecture.md` 与 `docs/architecture_EN.md` 的角色表同步。

## Alternatives considered

- **只在最前面加一级 MCP，其余保持「CDP → 内置工具」**——最强理由：改动最小，原有相对顺序不变。不采用：CDP 是三条途径里最重的（要作者开着调试端口、每跳等 5 秒、在作者正在用的 Chrome 里导航），宿主内置工具拿不到时再开浏览器才合理；内置工具打不开某一页时也需要「换浏览器打开这一页」的出口。
- **删掉 CDP，只留 MCP 与内置工具**——最强理由：模板短一大截，不用维护三套流程。不采用：反爬、要登录、靠脚本渲染的页面只有真实浏览器打得开；Antigravity 子代理只有 CDP 一条路，删了它就没法查。
- **在模板里写死具体 MCP 工具名（如 `mcp__…__web_search_exa`）**——最强理由：指令最明确，模型不用自己挑。不采用：MCP 工具名随服务器配置和宿主变化（Claude Code 是 `mcp__服务器__工具`，omp 是 `mcp__路由_服务器_工具`），写死一个只对一种配置成立；改成按名字特征识别。
- **保留「走内置工具就封顶 medium」**——最强理由：不改原有口径。不采用：MCP 抓取拿到的正文和 CDP 读到的是同一份页面，按工具品牌封顶会让首选途径永远报 medium；改成按证据封顶。
- **Antigravity 也改成 MCP 优先**——最强理由：各宿主口径一致。不采用：Antigravity 自定义子代理只有 frontmatter `tools` 列出的工具，仓库无法验证它是否把 MCP 工具暴露给子代理；维持只用 CDP，缺工具时交回父会话。
- **抬 `agents_version`**——最强理由：已部署项目立刻收到重跑提示。不采用：[agents_version 笔记](../process/2026-05-08-agents-version-sole-staleness-authority.md)定的是发版 PR 统一抬版，开发期 PR 不抬。

## Consequences

- **收益**：接了 MCP 联网工具的宿主每次查资料先走最轻的一条路，不再默认在作者的 Chrome 里导航；抓取打不开的页面有明确的浏览器出口；多源交叉与置信度口径对三条途径一视同仁。
- **代价与已知上限**：
  - 模板 5,338 → 5,659 字（预算 5,800，未调预算）；`story/SKILL.md` 4,522 → 4,526（预算 4,700）。
  - 置信度不再因「走了内置工具」封顶，走第三步读到全文也可以报 high；下游没有脚本读 `confidence` 与 `search_engine`，只是给主会话和作者看的字段。
  - MCP 工具靠名字特征识别，名字不带 search / fetch / scrape / extract 的联网 MCP 工具不会被当成首选。
  - Antigravity 生成器仍是逐句锚点匹配，模板再改这些句子时会漂移报错；`check-antigravity-adapter.sh` 的变异测试只钉了 MCP 说明句一处。
  - 已部署项目要等发版抬 `agents_version` 后重跑 story-setup 才换新助手，或者在当前版本上手动重跑一次。
  - 没有在任何宿主上跑真实查资料会话，新顺序只过了生成器、适配检查与预算守卫。

## Verification

- `python scripts/lint-repo.py`：static、contracts、shared、numbering 全过。
- `node scripts/check-doc-budget.mjs`：本机是 `core.autocrlf=true` 的 CRLF 检出，检查器的 `文件#小节` 正则不认 CRLF 标题，`flow-drafting.md#正文笔法与竖屏网感` 等小节报「找不到」，与本次改动无关；把 `skills/` 复制成 LF 副本后整表通过，资料研究路径 5,659 / 5,800，路由常规分支 4,526 / 4,700。
- `generate-omp-agents.py --check`、`generate-zcode-agents.py --check`、`test-omp-agents.py`、`test-zcode-agents.py`、`test-handoff-contracts.py`、`test-agent-permissions.py`、`test-current-skill-contracts.py`、`test-static-check.py`：通过。
- Git Bash 下 `check-omp-adapter.sh`、`check-zcode-adapter.sh`、`check-claude-adapter.sh`：通过。`check-antigravity-adapter.sh`：生成、角色断言、变异测试（改动 MCP 说明句 → 退出 2；干净模板 → 退出 0）都过，随后在 `test-antigravity-hook-merge.py` 的 `st_mode == 0o640` 断言上失败（Windows 没有 POSIX 文件模式），其后的 `test-antigravity-skills-deploy.py` 与 `test-antigravity-hooks.mjs` 单独跑通过。
- `check-codex-adapter.sh` 卡在 `.agents/skills` 必须是 symlink（Windows 检出没有），`check-opencode-adapter.sh` 卡在 Git Bash 到 node 的路径解析；两份部署期生成器单独跑，Codex TOML 与 OpenCode agent 都生成成功并带上 MCP 文本。
