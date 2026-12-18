#!/usr/bin/env python3
"""Generate omp project task-agent Markdown from canonical Claude agent templates."""

from __future__ import annotations

import argparse
import importlib.util
import re
import sys
from pathlib import Path


REPO_ROOT = Path(__file__).resolve().parents[1]
SOURCE_DIR = REPO_ROOT / "skills/story-setup/references/templates/agents"
DEST_DIR = REPO_ROOT / "skills/story-setup/references/omp/agents"

# 前言解析、能力白名单校验与原子发布和 ZCode 生成器共用同一份实现。
_SPEC = importlib.util.spec_from_file_location(
    "generate_zcode_agents", Path(__file__).with_name("generate-zcode-agents.py")
)
if _SPEC is None or _SPEC.loader is None:
    raise SystemExit("cannot load scripts/generate-zcode-agents.py")
zcode = importlib.util.module_from_spec(_SPEC)
_SPEC.loader.exec_module(zcode)

# Claude 工具名 → omp 内置工具名。omp 只认白名单，`disallowedTools` 的效果靠不列出对应工具实现。
TOOL_NAMES = {"Read": "read", "Glob": "glob", "Grep": "grep", "Write": "write", "Edit": "edit", "Bash": "bash"}
TOOL_ORDER = ("read", "grep", "glob", "write", "edit", "bash", "web_search")
# 模板里钉 haiku 的角色走 omp 的快模型角色（没配usable模型时 omp 回退主会话模型）：三个只读/机械角色，
# 加上资料研究员（检索读大量网页，例行查证用快模型）。
FAST_ROLES = frozenset({"consistency-checker", "story-explorer", "chapter-extractor", "story-researcher"})
# 创作角色写 omp 内置工作角色 @task（Subtask）：走角色解析、可经 modelRoles.task 单独配置，
# 不随主会话临时切模型漂移（区别于 @default/不写 model 的主会话继承）。
TASK_MODEL_ROLES = frozenset({"narrative-writer", "story-architect", "character-designer"})
# 各角色钉的思考档位（omp thinking-level；模型没有可控档位时 omp 回退正常选择器，字段自动失效）：
# 创作角色与一致性检查员 high（创作与推理型矛盾检测），章节抽取/查询/资料检索三角色 xhigh（作者显式指定）。
THINKING_LEVELS = {
    "narrative-writer": "high",
    "story-architect": "high",
    "character-designer": "high",
    "consistency-checker": "high",
    "chapter-extractor": "xhigh",
    "story-explorer": "xhigh",
    "story-researcher": "xhigh",
}
# 只读角色不接 MCP 服务器：omp 把 MCP 工具叠加在白名单之外，带联网或写入动作的 MCP 工具会绕开“只读”。
READ_ONLY_ROLES = frozenset({"consistency-checker", "story-explorer"})
# 模板里当宿主内置工具用的能力，omp 里要点名才给。
EXTRA_TOOLS = {"story-researcher": ("web_search",)}
TOOL_TOKEN_RE = re.compile(r"(?<![A-Za-z0-9_-])(Read|Glob|Grep|Write|Edit|Bash)(?![A-Za-z0-9_-])")
TOOL_CHAIN_RE = re.compile(r"(?:Read|Glob|Grep|Write|Edit|Bash)/$")
# story-researcher：omp 的子代理里调不到 MCP 联网工具（作者实测），联网改用 `bash` 调 `magpie tool`，走的是主会话同一套
# 网页搜索与抓取；其次才是宿主内置的 `web_search` 和能读网址的 `read`。锚点逐句取自模板，模板改了这些句子就在生成时报错。
RESEARCHER_DESCRIPTION_REPLACEMENTS = (
    ("优先使用 MCP 联网工具（搜索 + 抓取网页）", "优先用 `magpie` 命令行搜索与抓取网页"),
    ("WebSearch/webReader", "`web_search` 与 `read`（读网页）"),
)
RESEARCHER_MAGPIE_COMMANDS = "\n".join((
    "用 `bash` 调 magpie（经主会话同一套联网工具搜索与读网页，要 magpie 开着；参数清单看 `magpie tools <工具名>`）：",
    "",
    "```bash",
    "# 搜索：每条结果是「标题 — 链接」加页面节选；--count 是条数（1-20，默认 6）",
    'magpie tool web_search "{搜索词}" --count 5',
    "# 读网页：返回页面正文；--max_chars 是最多读多少字符（默认 20000），长页面按末尾提示用 --offset 接着读",
    'magpie tool web_fetch --url "{搜索结果里的链接}" --max_chars 20000',
    "```",
))
RESEARCHER_BODY_REPLACEMENTS = (
    ("MCP 联网工具优先，WebSearch/webReader 次之", "`magpie` 命令行优先，`web_search` 与 `read`（读网页）次之"),
    (
        "MCP 联网工具指工具列表里由 MCP 服务器提供的搜索与网页抓取工具（名字通常以 `mcp__` 开头，含 search / fetch / scrape / extract），只用其中这两类；",
        "`magpie` 命令行指用 `bash` 调 `magpie tool`：omp 的子代理里调不到 MCP 联网工具，这条命令走的是主会话同一套网页搜索与抓取；",
    ),
    (
        "1. MCP 搜索 + 抓取 → 搜关键词 → 选权威来源 → 抓取正文（首选）",
        "1. magpie 命令行 → `magpie tool web_search` 搜关键词 → 选权威来源 → `magpie tool web_fetch` 读正文（首选）",
    ),
    (
        "2. WebSearch / webReader → 宿主内置联网工具（MCP 不可用或调用失败时）",
        "2. web_search / read（读网页） → 宿主内置联网工具（没装 magpie 或命令报错时）",
    ),
    ("### 第二步：MCP 联网工具搜索并抓取", "### 第二步：`magpie` 命令行搜索并抓取"),
    ("工具列表里有 MCP 联网工具时首选：", RESEARCHER_MAGPIE_COMMANDS),
    ("1. MCP 搜索工具搜第一组搜索词", "1. `magpie tool web_search` 搜第一组搜索词"),
    ("3. MCP 抓取工具打开选定来源", "3. `magpie tool web_fetch` 打开选定来源"),
    ("4. 某页面抓取失败（反爬、要登录、靠脚本渲染）→", "4. 某页面抓取失败（403、反爬、要登录、靠脚本渲染、超时）→"),
    ("MCP 联网工具调用报错或被禁用 → 第三步。", "`magpie` 命令不存在、magpie 没开或命令报错 → 第三步。"),
    ("### 第三步：WebSearch/webReader", "### 第三步：`web_search` 与 `read`（读网页）"),
    ("没有 MCP 联网工具时使用；", "`magpie` 命令用不了时使用；"),
    ("1. WebSearch 搜索关键词", "1. `web_search` 搜索关键词"),
    ("3. webReader 读取完整页面内容", "3. `read` 读取完整页面内容"),
    (
        "MCP 联网工具、WebSearch/webReader 和 CDP 都不可用或都失败（如 MCP 配额耗尽、WebSearch 配额耗尽、webReader 返回错误、",
        "`magpie` 命令行、`web_search` 与 `read`（读网页）和 CDP 都不可用或都失败（如 magpie 没开或配额耗尽、`web_search` 配额耗尽、网页读取失败、",
    ),
    ('"search_engine": "mcp | websearch | google | bing"', '"search_engine": "magpie | websearch | google | bing"'),
)
FRONTMATTER_KEYS = frozenset({"name", "description", "model", "thinking-level", "tools", "blocking", "skills", "mcp"})


def replace_tool_tokens(segment: str, quote: bool) -> str:
    """按原文位置替换，`Read/Edit`、`Glob/Grep 搜索` 这类连写里的每个工具名都换到。"""
    out: list[str] = []
    pos = 0
    for match in TOOL_TOKEN_RE.finditer(segment):
        before = segment[: match.start()]
        # `foo/Read`、`x-Edit` 这类文件名或标识符不算工具名；前一个工具名后面的 `/Read` 算。
        if before.endswith((".", "-")) or (before.endswith("/") and not TOOL_CHAIN_RE.search(before)):
            continue
        name = TOOL_NAMES[match.group(1)]
        out.append(segment[pos : match.start()])
        out.append(f"`{name}`" if quote else name)
        pos = match.end()
    out.append(segment[pos:])
    return "".join(out)


def adapt_tool_names(text: str) -> str:
    """正文里的 Claude 工具名换成 omp 工具名：行内代码里只改大小写，代码外补反引号；围栏代码块不动。"""
    out: list[str] = []
    fenced = False
    for line in text.split("\n"):
        if line.lstrip().startswith(("```", "~~~")):
            fenced = not fenced
            out.append(line)
            continue
        if fenced:
            out.append(line)
            continue
        segments = line.split("`")
        for index in range(len(segments)):
            segments[index] = replace_tool_tokens(segments[index], quote=index % 2 == 0)
        out.append("`".join(segments))
    return "\n".join(out)


def adapt_researcher(text: str, replacements: tuple[tuple[str, str], ...]) -> str:
    for old, new in replacements:
        if old not in text:
            raise ValueError(f"story-researcher template anchor not found, update RESEARCHER_*_REPLACEMENTS: {old[:24]!r}")
        text = text.replace(old, new)
    return text


def adapt_body(body: str, name: str) -> str:
    adapted = body.replace(".claude/skills/", ".omp/skills/")
    adapted = adapted.replace("当前 Claude 部署", "当前 omp 部署")
    adapted = adapted.replace("Claude Code subagent", "omp 任务助手")
    adapted = re.sub(
        r'`Agent\(subagent_type: "([A-Za-z0-9_-]+)"\)`',
        lambda match: f"omp 任务助手 `{match.group(1)}`",
        adapted,
    )
    if name == "story-researcher":
        adapted = adapt_researcher(adapted, RESEARCHER_BODY_REPLACEMENTS)
    adapted = adapt_tool_names(adapted)
    if name == "chapter-extractor":
        adapted = (
            adapted.rstrip()
            + "\n\n> omp 权限边界：本宿主不提供 Claude inline hook 的 per-agent 写入强隔离。"
            + "你仍只能用 `write`/`edit` 写调用方指定的单个 `_analysis_cache/输入-{批次ID}.md`，"
            + "不得写改其他路径；调用方必须复核回执与产物路径。\n"
        )
    return adapted.rstrip() + "\n"


def ordered_tools(effective: set[str], name: str) -> list[str]:
    unknown = effective - set(TOOL_NAMES)
    if unknown:
        raise ValueError(f"unsupported omp capabilities: {sorted(unknown)}")
    selected = {TOOL_NAMES[tool] for tool in effective} | set(EXTRA_TOOLS.get(name, ()))
    return [tool for tool in TOOL_ORDER if tool in selected]


def render_file(source: Path) -> tuple[str, str]:
    meta, body = zcode.parse_frontmatter(source.read_text(encoding="utf-8"))
    name = meta.get("name", "").strip()
    if not name:
        raise ValueError(f"{source}: missing required name")
    if name != source.stem or zcode.SAFE_NAME_RE.fullmatch(name) is None:
        raise ValueError(f"{source}: agent name {name!r} must match its safe filename stem {source.stem!r}")
    description = meta.get("description", "").strip()
    if not description:
        raise ValueError(f"{source}: missing required description")
    if "tools" not in meta:
        raise ValueError(f"{source}: missing required tools whitelist")
    declared = zcode.parse_tool_list(meta["tools"], "tools")
    denied = zcode.parse_tool_list(meta["disallowedTools"], "disallowedTools") if "disallowedTools" in meta else set()
    tools = ordered_tools(declared - denied, name)
    if not tools:
        raise ValueError(f"{source}: tools whitelist has zero effective tools")
    if name == "story-researcher":
        description = adapt_researcher(description, RESEARCHER_DESCRIPTION_REPLACEMENTS)

    output = ["---", f"name: {name}", *zcode.block_scalar(description)]
    if name in FAST_ROLES:
        output.append('model: "@smol"')
    elif name in TASK_MODEL_ROLES:
        output.append('model: "@task"')
    level = THINKING_LEVELS.get(name)
    if level:
        output.append(f"thinking-level: {level}")
    limits = [f"tools: {', '.join(tools)}"]
    if name in READ_ONLY_ROLES:
        limits.append("mcp: none")
    output.extend((*limits, "blocking: true", "skills: []", "---", "", adapt_body(body, name)))
    return f"{name}.md", "\n".join(output).rstrip() + "\n"


def render_all(source_dir: Path) -> dict[str, str]:
    if not source_dir.is_dir():
        raise ValueError(f"source directory does not exist: {source_dir}")
    sources = sorted(source_dir.glob("*.md"))
    if not sources:
        raise ValueError(f"source directory contains no agent markdown files: {source_dir}")
    rendered: dict[str, str] = {}
    for source in sources:
        filename, output = render_file(source)
        if filename in rendered:
            raise ValueError(f"duplicate generated agent filename: {filename}")
        rendered[filename] = output
    return rendered


def check_rendered(rendered: dict[str, str], destination: Path) -> None:
    actual = {path.name for path in destination.glob("*.md")} if destination.is_dir() else set()
    expected = set(rendered)
    problems = [*(f"missing: {name}" for name in sorted(expected - actual))]
    problems.extend(f"stale: {name}" for name in sorted(actual - expected))
    for name in sorted(expected & actual):
        if (destination / name).read_text(encoding="utf-8") != rendered[name]:
            problems.append(f"drifted: {name}")
    if problems:
        raise ValueError("generated omp agents are stale: " + ", ".join(problems))


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source", type=Path, default=SOURCE_DIR, help="canonical Claude agent templates")
    parser.add_argument("--dest", type=Path, default=DEST_DIR, help="generated omp agent directory")
    parser.add_argument("--check", action="store_true", help="verify the committed output matches the templates")
    args = parser.parse_args()
    try:
        rendered = render_all(args.source)
        if args.check:
            check_rendered(rendered, args.dest)
        else:
            for path in zcode.publish_rendered(rendered, args.dest):
                print(path)
    except ValueError as error:
        print(f"error: {error}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
