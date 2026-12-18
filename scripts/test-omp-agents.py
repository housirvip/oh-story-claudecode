#!/usr/bin/env python3
"""Behavior regression for generated omp project task agents."""

from __future__ import annotations

import importlib.util
import subprocess
import tempfile
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from _test_helpers import REPO_ROOT, SCRIPTS_DIR, run_python, write_text

GENERATOR = SCRIPTS_DIR / "generate-omp-agents.py"
AGENTS_DIR = REPO_ROOT / "skills/story-setup/references/omp/agents"
ROLE_NAMES = {
    "chapter-extractor",
    "character-designer",
    "consistency-checker",
    "narrative-writer",
    "story-architect",
    "story-explorer",
    "story-researcher",
}
# 只读角色：omp 只认白名单，没有列出的工具子会话里根本不存在，比 `disallowedTools` 更硬；
# MCP 工具是叠加的、白名单管不到，所以这两个角色连 MCP 服务器也不接。
READ_ONLY_TOOLS = {"consistency-checker": "read, grep, glob", "story-explorer": "read, grep, glob"}
EXPECTED_TOOLS = {
    "chapter-extractor": "read, grep, glob, write, edit",
    "character-designer": "read, grep, glob, write, edit",
    "consistency-checker": "read, grep, glob",
    "narrative-writer": "read, grep, glob, write, edit, bash",
    "story-architect": "read, grep, glob, write, edit",
    "story-explorer": "read, grep, glob",
    "story-researcher": "read, grep, glob, write, bash, web_search",
}
FAST_ROLES = {"chapter-extractor", "consistency-checker", "story-explorer", "story-researcher"}
# 写 @task 工作角色（modelRoles.task 可单独配置，不随主会话临时切模型走）的创作角色；
# 思考档位：创作角色与一致性检查员 high，抽取/检索三角色 xhigh（与生成器同步）。
TASK_MODEL_ROLES = {"narrative-writer", "story-architect", "character-designer"}
THINKING_LEVELS = {
    "chapter-extractor": "xhigh",
    "character-designer": "high",
    "consistency-checker": "high",
    "narrative-writer": "high",
    "story-architect": "high",
    "story-explorer": "xhigh",
    "story-researcher": "xhigh",
}
ALLOWED_KEYS = {"name", "description", "model", "thinking-level", "tools", "blocking", "skills", "mcp"}


def run(*args: str) -> subprocess.CompletedProcess[str]:
    return run_python(GENERATOR, *args)


def frontmatter(path: Path) -> tuple[dict[str, str], str]:
    text = path.read_text(encoding="utf-8")
    assert text.startswith("---\n"), path
    raw, body = text[4:].split("\n---\n", 1)
    data: dict[str, str] = {}
    lines = raw.splitlines()
    index = 0
    while index < len(lines):
        line = lines[index]
        assert line == line.lstrip() and not line.startswith("#"), (path, line)
        key, marker, value = line.partition(":")
        assert marker, (path, line)
        if value.strip() == "|":
            block: list[str] = []
            index += 1
            while index < len(lines) and lines[index].startswith("  "):
                block.append(lines[index][2:])
                index += 1
            data[key] = "\n".join(block)
            continue
        data[key] = value.strip()
        index += 1
    return data, body


def write_source(directory: Path, front: str, body: str = "Fixture body.\n") -> None:
    directory.mkdir(parents=True)
    write_text(directory / "fixture.md", f"---\n{front.rstrip()}\n---\n{body}")


def load_generator():
    spec = importlib.util.spec_from_file_location("omp_agent_generator_under_test", GENERATOR)
    assert spec and spec.loader
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def test_permissions_and_adaptation() -> None:
    with tempfile.TemporaryDirectory(prefix="omp-agent-generate-") as raw:
        root = Path(raw)
        source = root / "source"
        destination = root / "destination"
        destination.mkdir()
        (destination / "retired.md").write_text("retired\n", encoding="utf-8")
        (destination / "user.txt").write_text("keep\n", encoding="utf-8")
        write_source(
            source,
            """name: fixture
description: |
  fixture description
  with: "quotes"
tools: [Read, Glob, Grep, Write, Edit, Bash]
disallowedTools: [Write, Bash]
model: haiku
maxTurns: 9
hooks:
  PreToolUse:
    - matcher: "Write|Edit"
      hooks:
        - type: command
          command: node hook.js""",
            """读取当前 Claude 部署的 `.claude/skills/story/SKILL.md`，禁止先用 Glob/Grep 搜索，用 Write/Edit 落盘，
不使用 Write/Edit/Bash 改文件；围栏里不动：

```text
Read Glob/Grep
```

重新运行 `/story-setup`（omp 里同名命令可用），然后通过 `Agent(subagent_type: "fixture")` 调用。
""",
        )
        result = run("--source", str(source), "--dest", str(destination))
        assert result.returncode == 0, result.stdout + result.stderr
        assert not (destination / "retired.md").exists()
        assert (destination / "user.txt").read_text(encoding="utf-8") == "keep\n"
        data, body = frontmatter(destination / "fixture.md")
        assert data == {
            "name": "fixture",
            "description": 'fixture description\nwith: "quotes"',
            "tools": "read, grep, glob, edit",
            "blocking": "true",
            "skills": "[]",
        }, data
        assert "`.omp/skills/story/SKILL.md`" in body and ".claude/skills/" not in body
        assert "当前 omp 部署" in body and "Claude 部署" not in body
        assert "禁止先用 `glob`/`grep` 搜索，用 `write`/`edit` 落盘" in body
        assert "不使用 `write`/`edit`/`bash` 改文件" in body
        assert "```text\nRead Glob/Grep\n```" in body
        assert "`/story-setup`（omp 里同名命令可用）" in body
        assert "omp 任务助手 `fixture` 调用" in body and "subagent_type" not in body


def test_role_specific_adaptation() -> None:
    with tempfile.TemporaryDirectory(prefix="omp-agent-roles-") as raw:
        root = Path(raw)
        source = root / "source"
        destination = root / "destination"
        source.mkdir()
        base = "tools: [Read, Glob, Grep, Write, Edit]\nmaxTurns: 3\n"
        write_text(
            source / "consistency-checker.md",
            f"---\nname: consistency-checker\ndescription: x\n{base}---\nBody.\n",
        )
        write_text(
            source / "story-researcher.md",
            "---\nname: story-researcher\ndescription: |\n  优先使用 MCP 联网工具（搜索 + 抓取网页），其次 WebSearch/webReader，最后才用 CDP (agent-browser)\n"
            "tools: [Read, Glob, Grep, Bash, Write]\ndisallowedTools: [Edit]\nmaxTurns: 3\n---\n"
            "**核心原则：MCP 联网工具优先，WebSearch/webReader 次之，CDP 最后。**\n\n"
            "MCP 联网工具指工具列表里由 MCP 服务器提供的搜索与网页抓取工具（名字通常以 `mcp__` 开头，含 search / fetch / scrape / extract），只用其中这两类；\n\n"
            "```\n1. MCP 搜索 + 抓取 → 搜关键词 → 选权威来源 → 抓取正文（首选）\n"
            "2. WebSearch / webReader → 宿主内置联网工具（MCP 不可用或调用失败时）\n```\n\n"
            "### 第二步：MCP 联网工具搜索并抓取\n\n工具列表里有 MCP 联网工具时首选：\n\n"
            "```\n1. MCP 搜索工具搜第一组搜索词，结果不够再换其余搜索词\n3. MCP 抓取工具打开选定来源，读取正文\n"
            "4. 某页面抓取失败（反爬、要登录、靠脚本渲染）→ 换下一个来源\n```\n\n"
            "MCP 联网工具调用报错或被禁用 → 第三步。\n\n"
            "### 第三步：WebSearch/webReader\n\n没有 MCP 联网工具时使用；当前工具权限未授予它们时不直接调用，进第四步：\n\n"
            "```\n1. WebSearch 搜索关键词\n3. webReader 读取完整页面内容\n```\n\n"
            "如果 MCP 联网工具、WebSearch/webReader 和 CDP 都不可用或都失败（如 MCP 配额耗尽、WebSearch 配额耗尽、webReader 返回错误、CDP 页面打不开）：\n\n"
            '"search_engine": "mcp | websearch | google | bing"\n',
        )
        write_text(source / "chapter-extractor.md", f"---\nname: chapter-extractor\ndescription: x\n{base}---\nBody.\n")
        write_text(source / "narrative-writer.md", f"---\nname: narrative-writer\ndescription: x\n{base}---\nBody.\n")
        result = run("--source", str(source), "--dest", str(destination))
        assert result.returncode == 0, result.stdout + result.stderr

        checker, _ = frontmatter(destination / "consistency-checker.md")
        assert checker["model"] == '"@smol"' and checker["tools"] == "read, grep, glob, write, edit"
        assert checker["mcp"] == "none" and checker["thinking-level"] == "high"

        architect_like, extractor_body = frontmatter(destination / "chapter-extractor.md")
        assert architect_like["model"] == '"@smol"'
        assert "mcp" not in architect_like and architect_like["thinking-level"] == "xhigh"

        writer, _ = frontmatter(destination / "narrative-writer.md")
        assert writer["model"] == '"@task"' and writer["thinking-level"] == "high"
        assert "不提供 Claude inline hook 的 per-agent 写入强隔离" in extractor_body
        assert "只能用 `write`/`edit` 写调用方指定的单个 `_analysis_cache/输入-{批次ID}.md`" in extractor_body

        researcher, researcher_body = frontmatter(destination / "story-researcher.md")
        assert researcher["tools"] == "read, grep, glob, write, bash, web_search"
        # 资料研究员读大量网页，按模板的 haiku 走快模型；思考档位按作者指定钉 xhigh。
        assert researcher["model"] == '"@smol"' and "mcp" not in researcher, researcher
        assert researcher["thinking-level"] == "xhigh", researcher
        assert "WebSearch/webReader" not in researcher_body and "webReader" not in researcher_body
        assert "WebSearch" not in researcher_body
        assert "```text" not in researcher_body
        # omp 的子代理里调不到 MCP 联网工具：第二步换成 `bash` 调 `magpie tool`，两条命令原样进正文。
        assert "**核心原则：`magpie` 命令行优先，`web_search` 与 `read`（读网页）次之，CDP 最后。**" in researcher_body
        assert 'magpie tool web_search "{搜索词}" --count 5' in researcher_body
        assert 'magpie tool web_fetch --url "{搜索结果里的链接}" --max_chars 20000' in researcher_body
        assert "MCP 搜索工具" not in researcher_body and "MCP 抓取工具" not in researcher_body
        assert "1. `web_search` 搜索关键词\n3. `read` 读取完整页面内容" in researcher_body
        assert "2. web_search / read（读网页） → 宿主内置联网工具（没装 magpie 或命令报错时）" in researcher_body
        assert '"search_engine": "magpie | websearch | google | bing"' in researcher_body
        rendered = (destination / "story-researcher.md").read_text(encoding="utf-8")
        assert "优先用 `magpie` 命令行搜索与抓取网页" in rendered
        assert "其次 `web_search` 与 `read`（读网页），最后才用 CDP (agent-browser)" in rendered


def test_researcher_anchor_drift_fails_before_publish() -> None:
    # 模板改了被锚定的句子时生成器报错、不落盘，不会静默保留 Claude Code 的联网写法。
    with tempfile.TemporaryDirectory(prefix="omp-agent-drift-") as raw:
        root = Path(raw)
        source = root / "source"
        source.mkdir()
        write_text(
            source / "story-researcher.md",
            "---\nname: story-researcher\ndescription: |\n  优先使用 MCP 联网工具（搜索 + 抓取网页），其次 WebSearch/webReader\n"
            "tools: [Read]\n---\n**核心原则：换了一种写法。**\n",
        )
        result = run("--source", str(source), "--dest", str(root / "destination"))
        assert result.returncode == 1, result.stdout + result.stderr
        assert "story-researcher template anchor not found" in result.stderr
        assert not (root / "destination").exists()

def test_invalid_sources_fail_before_publish() -> None:
    base = "maxTurns: 3\n"
    cases = {
        "missing-name": f"description: x\ntools: [Read]\n{base}",
        "missing-description": f"name: fixture\ntools: [Read]\n{base}",
        "missing-tools": f"name: fixture\ndescription: x\n{base}",
        "bad-tools": f"name: fixture\ndescription: x\ntools: [Read, Unknown]\n{base}",
        "empty-effective-tools": f"name: fixture\ndescription: x\ntools: [Read]\ndisallowedTools: [Read]\n{base}",
    }
    for label, front in cases.items():
        with tempfile.TemporaryDirectory(prefix=f"omp-agent-{label}-") as raw:
            root = Path(raw)
            source = root / "source"
            destination = root / "destination"
            write_source(source, front)
            destination.mkdir()
            sentinel = destination / "keep.md"
            sentinel.write_text("keep\n", encoding="utf-8")
            result = run("--source", str(source), "--dest", str(destination))
            assert result.returncode != 0, (label, result.stdout, result.stderr)
            assert sentinel.read_text(encoding="utf-8") == "keep\n", label
            assert not (destination / "fixture.md").exists(), label


def test_check_detects_drift() -> None:
    with tempfile.TemporaryDirectory(prefix="omp-agent-check-") as raw:
        root = Path(raw)
        source = root / "source"
        destination = root / "destination"
        write_source(source, "name: fixture\ndescription: fixture\ntools: [Read]\nmaxTurns: 3")
        generated = run("--source", str(source), "--dest", str(destination))
        assert generated.returncode == 0, generated.stdout + generated.stderr
        checked = run("--source", str(source), "--dest", str(destination), "--check")
        assert checked.returncode == 0, checked.stdout + checked.stderr
        (destination / "fixture.md").write_text("drift\n", encoding="utf-8")
        drifted = run("--source", str(source), "--dest", str(destination), "--check")
        assert drifted.returncode != 0, (drifted.stdout, drifted.stderr)
        assert "drifted: fixture.md" in drifted.stderr


def test_committed_agents_follow_omp_contract() -> None:
    files = sorted(AGENTS_DIR.glob("*.md"))
    assert {path.stem for path in files} == ROLE_NAMES
    for path in files:
        meta, body = frontmatter(path)
        assert set(meta) <= ALLOWED_KEYS, (path, set(meta) - ALLOWED_KEYS)
        assert {"name", "description", "tools", "blocking", "skills"} <= set(meta), path
        assert meta["name"] == path.stem and meta["description"].strip()
        assert meta["tools"] == EXPECTED_TOOLS[path.stem], path
        assert meta["blocking"] == "true", (path, "omp 默认异步，不阻塞主会话会在写手交稿前继续往下走")
        assert meta["skills"] == "[]", (path, "子会话不需要 14 个 skill 的清单")
        assert meta.get("model") == ('"@smol"' if path.stem in FAST_ROLES else '"@task"'), (path, meta.get("model"))
        assert meta.get("thinking-level") == THINKING_LEVELS[path.stem], (path, meta.get("thinking-level"))
        assert ".claude/skills/" not in body and "当前 Claude 部署" not in body
        template = (REPO_ROOT / "skills/story-setup/references/templates/agents" / path.name).read_text(encoding="utf-8")
        has_reference_path = ".claude/skills/story-setup/references/agent-references/" in template
        assert (".omp/skills/story-setup/references/agent-references/" in body) == has_reference_path, path
        assert "subagent_type" not in body and "Agent(" not in body
        # omp 部署后有同名 `/story-*` 命令，斜杠写法照留；ZCode 的 `$story-setup` 写法不能带进来。
        assert ("/story-setup" in body) == ("/story-setup" in template), path
        assert "$story-setup" not in body
        assert "WebSearch" not in body and "webReader" not in body
        for line in body.split("\n"):
            for token in ("Read", "Glob", "Grep", "Write", "Edit", "Bash"):
                assert f" {token} " not in line and f"{token}/" not in line, (path, line, token)
    for name, tools in READ_ONLY_TOOLS.items():
        meta, _ = frontmatter(AGENTS_DIR / f"{name}.md")
        assert meta["tools"] == tools and meta["mcp"] == "none", name
    for name in ROLE_NAMES - set(READ_ONLY_TOOLS):
        assert "mcp" not in frontmatter(AGENTS_DIR / f"{name}.md")[0], name
    writer, writer_body = frontmatter(AGENTS_DIR / "narrative-writer.md")
    assert writer["model"] == '"@task"' and writer["thinking-level"] == "high"
    assert "omp 任务助手 `narrative-writer`" not in writer_body


def test_generator_parsers_are_shared_with_zcode() -> None:
    module = load_generator()
    shared = module.zcode
    assert shared.parse_tool_list("[Read, Glob]", "tools") == {"Read", "Glob"}
    assert module.replace_tool_tokens("Read/Edit 直接落盘，Glob/Grep 搜索，foo/Read.md，x-Edit", quote=True) == (
        "`read`/`edit` 直接落盘，`glob`/`grep` 搜索，foo/Read.md，x-Edit"
    )
    assert module.replace_tool_tokens("`Read a.md` 后 Grep", quote=False) == "`read a.md` 后 grep"


def main() -> int:
    test_permissions_and_adaptation()
    test_role_specific_adaptation()
    test_invalid_sources_fail_before_publish()
    test_check_detects_drift()
    test_committed_agents_follow_omp_contract()
    test_generator_parsers_are_shared_with_zcode()
    print("PASS: omp agents keep bounded tools, block the caller and generate deterministically")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
