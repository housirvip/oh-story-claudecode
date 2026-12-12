#!/usr/bin/env bash
# Deterministic checks for the omp (oh-my-pi) adapter: project hook, slash commands, AGENTS template
# and the story-setup deployment anchors.
# Static by default; set OMP_REAL_CHECK=1 to also let the installed omp CLI load the deployed hook
# and discover the deployed skills in a temporary project (no model call, nothing persisted).
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
cd "$REPO_ROOT"

fail() { echo "FAIL: $*" >&2; exit 1; }
assert_file() { [ -f "$1" ] || fail "required file missing: $1"; }
assert_dir() { [ -d "$1" ] || fail "required directory missing: $1"; }
assert_grep() { grep -Eq "$1" "$2" || fail "$3 ($2)"; }

ROOT="skills/story-setup/references/omp"
HOOK="$ROOT/hooks/pre/story_omp_hook.js"
HOOK_CORE="skills/story-setup/references/templates/hooks/story_hook_core.js"
DEPLOY="skills/story-setup/references/deploy-omp.md"
TMP_DIR="$(mktemp -d "${TMPDIR:-/tmp}/ohstory-omp-check.XXXXXX")"
trap 'rm -rf "$TMP_DIR"' EXIT

echo "omp adapter check"
echo "================="
echo "Repo: $REPO_ROOT"

for file in "$ROOT/AGENTS.md.tmpl" "$HOOK" "$HOOK_CORE" "$DEPLOY"; do
  assert_file "$file"
done
assert_dir "$ROOT/commands"

# 适配器是 ESM（omp 的扩展加载器只认默认导出），按模块语法检查；共享核是 CommonJS。
# 仓库里只留 templates/hooks/ 这一份核，部署时才复制到 .omp/hooks/。
node --input-type=module --check < "$HOOK"
node --check "$HOOK_CORE"
[ ! -e "$ROOT/hooks/story_hook_core.js" ] || fail "omp adapter must deploy the shared core from templates/hooks/, not ship a second copy"
echo "  OK hook syntax (ESM adapter + shared CommonJS core)"

python3 - <<'PY'
import re
from pathlib import Path

root = Path("skills/story-setup/references/omp")
skills = sorted(skill.parent.name for skill in Path("skills").glob("*/SKILL.md"))
assert len(skills) == 14, f"expected 14 skills, got {len(skills)}"
commands = sorted(file.stem for file in (root / "commands").glob("*.md"))
assert commands == skills, f"commands must mirror the 14 skills one-to-one: {commands}"

for file in sorted((root / "commands").glob("*.md")):
    text = file.read_text(encoding="utf-8")
    match = re.match(r"^---\n(.*?)\n---\n(.*)$", text, re.S)
    assert match, f"{file}: missing frontmatter"
    frontmatter, body = match.group(1), match.group(2)
    assert re.search(r"^description: \S", frontmatter, re.M), f"{file}: missing description"
    # `skills:` 是 ZCode 的预加载键；omp 会把正文里的花括号当模板表达式，都不能带。
    assert not re.search(r"^skills:", frontmatter, re.M), f"{file}: ZCode-only `skills:` key"
    assert "$ARGUMENTS" in body, f"{file}: body must pass $ARGUMENTS"
    # 裸 `skill://<name>` 在 omp 里读到的就是 SKILL.md；写成 `<name>/SKILL.md` 会被仓库的跨 skill 引用守卫拦下。
    assert f"skill://{file.stem}" in body, f"{file}: body must read the skill through skill://"
    assert not re.search(r"[{}]", body), f"{file}: omp renders `{...}` in a command body as a template expression"

template = (root / "AGENTS.md.tmpl").read_text(encoding="utf-8")
assert "# {项目名} — 网文写作工具集（omp）" in template, "AGENTS template must carry the marker story-setup detects"
for name in skills:
    assert f"`/{name}`" in template and name in template, f"AGENTS template must route {name}"
for anchor in ["skill://", "由当前对话直接完成", "Compact 后恢复上下文", ".omp/hooks/pre/", ".omp/agents/", "`task`"]:
    assert anchor in template, f"AGENTS template missing: {anchor}"
print("  OK 14 commands (frontmatter, $ARGUMENTS, skill:// routing) + AGENTS template")
PY

# 部署入口与清单锚点：漏一条，那个宿主的作者就装不上守卫或命令。
assert_grep 'target_cli = omp' skills/story-setup/SKILL.md "story-setup must detect omp projects"
assert_grep 'references/deploy-omp\.md' skills/story-setup/SKILL.md "story-setup entry must route omp to its deploy file"
assert_grep 'references/omp/AGENTS\.md\.tmpl' "$DEPLOY" "story-setup manifest missing omp AGENTS template"
assert_grep 'references/omp/commands/' "$DEPLOY" "story-setup manifest missing omp commands"
assert_grep '\.omp/hooks/pre/story_omp_hook\.js' "$DEPLOY" "story-setup manifest missing the omp hook target"
assert_grep 'templates/hooks/story_hook_core\.js' "$DEPLOY" "deployment manifest missing omp shared prose-guard core"
assert_grep '\.omp/hooks/story_hook_core\.js' "$DEPLOY" "deployment manifest missing the shared core target"
assert_grep '\.omp/skills/story-setup/references/agent-references' "$DEPLOY" "story-setup missing omp reference path"
assert_grep '`\.claude/skills/\{browser-cdp,story\*\}/`' "$DEPLOY" "omp deploy must refresh pre-existing Claude Code skill copies"
assert_grep 'check-ignore' "$DEPLOY" "omp deploy must check that .omp/commands is not git-ignored"
assert_grep '项目有 `\.omp/AGENTS\.md`' "$DEPLOY" "omp deploy must merge instructions into the native file omp actually reads"
assert_grep '项目根有 `CLAUDE\.md` 或 `\.claude/CLAUDE\.md` → 跳过' "$DEPLOY" "omp deploy must not write AGENTS.md when a Claude instruction file shadows it"
assert_grep '不要新建这个文件' "$DEPLOY" "omp deploy must not create .omp/AGENTS.md (it shadows the project root's instruction files)"
assert_grep 'references/omp/agents/' "$DEPLOY" "story-setup manifest missing the 7 omp task agents"
assert_grep 'omp 部署 7 个项目助手' "$DEPLOY" "story-setup must document that omp deploys the 7 roles"
assert_grep '不创建 `\.omp/rules/`' "$DEPLOY" "story-setup must document that omp deploys no rules"
assert_grep 'fail-closed' "$DEPLOY" "omp deploy must document why the adapter never throws"
for other in claude-code codex opencode antigravity zcode openclaw reasonix generic; do
  if grep -Eq "references/$other/AGENTS\\.md\\.tmpl" "$DEPLOY"; then
    fail "deploy-omp.md must not deploy the $other AGENTS template"
  fi
done
echo "  OK deployment instructions + explicit capability boundaries"

# 项目指令合并器认 omp 这个宿主：新文件只写这一块，占位符按项目名替换。
node skills/story-setup/scripts/merge-project-instructions.js --host omp \
  --template "$ROOT/AGENTS.md.tmpl" --existing "$TMP_DIR/AGENTS.md" --output "$TMP_DIR/AGENTS.md" --project-name 我的书 >/dev/null
grep -q '^<!-- oh-story:omp 开始' "$TMP_DIR/AGENTS.md" || fail "merge-project-instructions.js must manage the omp block"
grep -q '^<!-- oh-story:omp 结束 -->' "$TMP_DIR/AGENTS.md" || fail "omp block end marker missing"
grep -q '{项目名}' "$TMP_DIR/AGENTS.md" && fail "omp block must replace {项目名}" || true
grep -q '我的书' "$TMP_DIR/AGENTS.md" || fail "omp block must carry the project name"
echo "  OK project instructions merge (host omp)"

# 项目已有 omp 原生说明文件时 omp 只读它：指令块合并进去，作者自己写的内容留在块外。
mkdir -p "$TMP_DIR/native/.omp"
printf '# 我的 omp 规则\n\n自己写的说明。\n' > "$TMP_DIR/native/.omp/AGENTS.md"
node skills/story-setup/scripts/merge-project-instructions.js --host omp \
  --template "$ROOT/AGENTS.md.tmpl" --existing "$TMP_DIR/native/.omp/AGENTS.md" \
  --output "$TMP_DIR/native/.omp/AGENTS.md" --project-name 我的书 >/dev/null
grep -q '^<!-- oh-story:omp 开始' "$TMP_DIR/native/.omp/AGENTS.md" || fail "omp block must merge into an existing .omp/AGENTS.md"
grep -q '自己写的说明' "$TMP_DIR/native/.omp/AGENTS.md" || fail "merging into .omp/AGENTS.md must keep the author's own text"
echo "  OK project instructions merge into an existing .omp/AGENTS.md"

node --test scripts/test-omp-hooks.mjs
echo "  OK hook behavior regressions"

# 7 个分工助手是从 Claude 模板生成的 omp 任务助手：提交的产物必须与模板同步，前言与正文按 omp 契约改写过。
python3 scripts/generate-omp-agents.py --check
python3 scripts/test-omp-agents.py
echo "  OK 7 omp task agents (generated from templates, bounded tools, blocking)"

if [ "${OMP_REAL_CHECK:-0}" = "1" ]; then
  command -v omp >/dev/null 2>&1 || fail "OMP_REAL_CHECK=1 but omp is not on PATH"
  PROJECT="$TMP_DIR/project"
  mkdir -p "$PROJECT/.omp/hooks/pre" "$PROJECT/.omp/commands" "$PROJECT/.omp/skills" "$PROJECT/.omp/agents"
  cp "$ROOT"/agents/*.md "$PROJECT/.omp/agents/"
  for skill in skills/*/; do
    name="$(basename "$skill")"
    [ -f "$skill/SKILL.md" ] || continue
    cp -R "$skill" "$PROJECT/.omp/skills/$name"
  done
  cp "$ROOT"/commands/*.md "$PROJECT/.omp/commands/"
  cp "$HOOK" "$PROJECT/.omp/hooks/pre/story_omp_hook.js"
  cp "$HOOK_CORE" "$PROJECT/.omp/hooks/story_hook_core.js"
  echo "  omp: $(omp --version)"

  # omp 启动时按自己的加载器导入 .omp/hooks/pre/ 下的模块。放一个探针借同一条路径导入适配器，
  # 记下它注册的事件：证明 ESM 入口与 CJS 共享核在真实运行时里都能加载（不需要模型）。
  # 探针自己也要有默认导出工厂，否则 omp 会把加载失败记进 ~/.omp/logs。
  cat > "$PROJECT/.omp/hooks/pre/zz-omp-probe.js" <<'JS'
import fs from "node:fs"
import hook from "./story_omp_hook.js"
const events = []
hook({ logger: { warn() {} }, on(name) { events.push(name) } })
fs.writeFileSync(new URL("./probe.json", import.meta.url), JSON.stringify(events))
export default function ompProbe() {}
JS
  (cd "$PROJECT" && omp render-system --no-skills --no-rules >/dev/null)
  (cd "$PROJECT" && omp skill list --json > "$TMP_DIR/skills.json")
  # omp 把发现的助手列在 task 工具的提示里；这一步不调用模型。
  (cd "$PROJECT" && omp render-system --tool=task > "$TMP_DIR/task.txt")
  python3 - "$PROJECT/.omp/hooks/pre/probe.json" "$TMP_DIR/skills.json" "$TMP_DIR/task.txt" <<'PY'
import json
import sys
from pathlib import Path

events = json.loads(Path(sys.argv[1]).read_text(encoding="utf-8"))
expected = {"context", "tool_call", "tool_result", "session.compacting", "session_compact", "auto_compaction_end", "session_shutdown"}
assert set(events) == expected, f"omp did not load the hook as expected: {events}"

listed = json.loads(Path(sys.argv[2]).read_text(encoding="utf-8"))["skills"]
skills = sorted(skill.parent.name for skill in Path("skills").glob("*/SKILL.md"))
by_name = {}
for item in listed:
    by_name.setdefault(item["name"], []).append(item)
for name in skills:
    sources = [item.get("source") for item in by_name.get(name, [])]
    assert "native:project" in sources, f"{name} not discovered from .omp/skills: {sources}"

# 真实 omp 解析 7 个助手：名字、阻塞、只读角色没有写工具，都按 task 工具提示里的名单核对。
roster = {}
for line in Path(sys.argv[3]).read_text(encoding="utf-8").splitlines():
    if line.startswith("- `"):
        roster[line.split("`")[1]] = line
agents_dir = Path("skills/story-setup/references/omp/agents")
names = sorted(path.stem for path in agents_dir.glob("*.md"))
assert len(names) == 7, names
for name in names:
    entry = roster.get(name)
    assert entry, f"omp did not discover {name}: {sorted(roster)}"
    assert "BLOCKING" in entry, f"{name} must block the caller: {entry}"
    tools = entry.split("(tools: ", 1)[1].split(")", 1)[0] if "(tools: " in entry else ""
    declared = next(line for line in (agents_dir / f"{name}.md").read_text(encoding="utf-8").splitlines() if line.startswith("tools: "))
    assert tools == declared.removeprefix("tools: "), (name, tools, declared)
for name in ("consistency-checker", "story-explorer"):
    assert "(read-only, no edits)" in roster[name], roster[name]
    assert "(tools: read, grep, glob)" in roster[name], roster[name]
assert "(tools: read, grep, glob, write, edit, bash)" in roster["narrative-writer"], roster["narrative-writer"]
PY
  echo "  OK omp CLI loaded the deployed hook, discovered 14 project skills and 7 task agents"
fi

echo ""
echo "OK: omp adapter checks passed"
