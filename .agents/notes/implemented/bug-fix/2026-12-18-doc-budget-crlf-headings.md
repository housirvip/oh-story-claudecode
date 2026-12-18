# Agent Note: check-doc-budget 在 CRLF 检出下找不到任何小节

Status: implemented
Date: 2026-12-18
Related: [预算叠加登记与 solo 读取](../architecture/2026-09-26-budget-stacking-and-solo-reads.md)（小节读数这套机制的设计）、[子代理派发按工作量分流](../architecture/2026-12-18-dispatch-by-workload.md)（在本机验证那篇改动时发现）

## Problem

`scripts/check-doc-budget.mjs` 的 `sectionOf` 用 `text.split("\n")` 分行，再用 `/^(#{1,6})\s+(.*)$/` 认标题。仓库没有 `.gitattributes`，Windows 上 `core.autocrlf` 默认打开，检出即 CRLF：每行末尾留一个 `\r`，而 JS 正则里 `.` 不匹配 `\r`，`$` 没开 `m` 标志只认串尾，标题行一律匹配失败，所有「文件#小节」的读数都返回「小节找不到」。

- 本机 `node scripts/check-doc-budget.mjs` 恒为 exit 1，报 9 条假失败（写手、角色设计、大修回炉等带小节的路径）。
- `scripts/test-doc-budget.py` 的小节用例同样恒失败（18 个里 1 个）：`_test_helpers.write_files` 用 `write_text` 走文本模式，fixture 落盘就是 CRLF。
- CI 看不见：checker 和这个测试都只在 ubuntu job 跑。

## Decision

- `check-doc-budget.mjs`：`sectionOf` 改按 `/\r?\n/` 分行，行上注释写明原因。读数不变——`strip` 的 `\s` 本来就吃 `\r`，坏的只是找小节这一步。
- `test-doc-budget.py`：新增 `test_checkout_line_endings_do_not_change_section_reads`，按字节分别写 LF 与 CRLF 两份 fixture，断言两者都 exit 0 且小节读数相同。按字节写是为了各平台确定性复现，不依赖 `write_text` 的换行翻译。
- `.github/workflows/cross-platform.yml`：`test-doc-budget.py` 加进「Python cross-platform runtime tests (Windows/macOS)」步骤，让 Windows 检出下的 CRLF 路径在 CI 上有人跑。

## Alternatives considered

- **不修，Windows 维护者自己看输出、忽略假报错。** 最强理由：CI 是绿的，守卫的门没破。不用：AGENTS.md 要求提交前本地跑这个 checker，它在 Windows 上恒 exit 1，等于守卫在这个平台失效，还会训练人忽略真实的超预算；checker 自己已经带 Windows 适配（python3→python→py 探测），CRLF 在它既有的平台范围内。
- **加 `.gitattributes`（`* text=auto eol=lf`）从源头强制 LF 检出。** 最强理由：消灭 CRLF，其他脚本一并受益。不用：改的是全仓库的检出行为，影响所有 Windows 贡献者的编辑器与 diff 体验，范围远大于这个 bug；读文件的守卫自己应当对换行鲁棒。
- **只改正则（`(.*?)\r?$`），不动分行方式。** 最强理由：改动面最小。不用：只治标题这一处，`sectionOf` 里以后任何按行的逻辑还得各自防 `\r`；在分行处归一一次更干净。

## Consequences

- 收益：Windows 本机的 checker 与测试恢复可用，带小节路径的读数与 CI 一致；CI 的 Windows/macOS 矩阵开始跑这个测试，同类回归以后会被拦住。
- 代价：Windows/macOS 矩阵每轮多跑一个约 1.5 秒的测试；`/\r?\n/` 不认孤立的 `\r`（旧 Mac 换行），仓库里没有这种文件。
