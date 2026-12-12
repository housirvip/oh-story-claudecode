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
# 模板里钉 haiku 的只读/机械角色走 omp 的快模型角色（没配usable模型时 omp 回退主会话模型）；
# 创作角色不写 model，继承主会话模型，和 ZCode 插件角色一致。
FAST_ROLES = frozenset({"consistency-checker", "story-explorer", "chapter-extractor"})
# 只读角色不接 MCP 服务器：omp 把 MCP 工具叠加在白名单之外，带联网或写入动作的 MCP 工具会绕开“只读”。
READ_ONLY_ROLES = frozenset({"consistency-checker", "story-explorer"})
# 模板里当宿主内置工具用的能力，omp 里要点名才给。
EXTRA_TOOLS = {"story-researcher": ("web_search",)}
TOOL_TOKEN_RE = re.compile(r"(?<![A-Za-z0-9_-])(Read|Glob|Grep|Write|Edit|Bash)(?![A-Za-z0-9_-])")
TOOL_CHAIN_RE = re.compile(r"(?:Read|Glob|Grep|Write|Edit|Bash)/$")
# story-researcher 把 Claude Code 的 WebSearch/webReader 当兜底；omp 里换成 `web_search` 和能读网址的 `read`。
RESEARCHER_REPLACEMENTS = (
    ("3. WebSearch / webReader → 兜底", "3. web_search / read（读网页） → 兜底"),
    ("1. WebSearch 搜索关键词", "1. web_search 搜索关键词"),
    ("3. webReader 读取完整页面内容", "3. read 读取完整页面内容"),
    ("WebSearch/webReader 作为兜底", "`web_search` 与 `read`（读网页）作为兜底"),
    ("WebSearch/webReader", "`web_search` 与 `read`（读网页）"),
    ("CDP 优先，WebSearch 兜底", "CDP 优先，`web_search` 兜底"),
    ("WebSearch 搜索关键词", "`web_search` 搜索关键词"),
    ("WebSearch 配额耗尽、webReader 返回错误", "`web_search` 配额耗尽、网页读取失败"),
    ("CDP 和 WebSearch 均不可用", "CDP 和 `web_search` 均不可用"),
)
FRONTMATTER_KEYS = frozenset({"name", "description", "model", "tools", "blocking", "skills", "mcp"})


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


def adapt_researcher(text: str) -> str:
    for old, new in RESEARCHER_REPLACEMENTS:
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
        adapted = adapt_researcher(adapted)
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
        description = adapt_researcher(description)

    output = ["---", f"name: {name}", *zcode.block_scalar(description)]
    if name in FAST_ROLES:
        output.append('model: "@smol"')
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
