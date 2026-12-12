#!/usr/bin/env node
"use strict"

// omp（oh-my-pi）写作守卫适配器回归：适配器是 ESM 默认导出的工厂，在 omp 进程内被绑定，
// 这里用同一个形状的假 pi / ctx 直接驱动它注册的事件处理器。

import test from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { execFileSync } from "node:child_process"
import { createRequire } from "node:module"
import { fileURLToPath, pathToFileURL } from "node:url"

const require = createRequire(import.meta.url)
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const OMP_SRC = path.join(REPO_ROOT, "skills/story-setup/references/omp")
const HOOK_SRC = path.join(OMP_SRC, "hooks/pre/story_omp_hook.js")
const CORE_SRC = path.join(REPO_ROOT, "skills/story-setup/references/templates/hooks/story_hook_core.js")
const CONTRACT = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, "scripts/current-contract.json"), "utf8"))
const CURRENT_AGENTS_VERSION = CONTRACT.agents_version
const OMP_EVENTS = [
  "context",
  "tool_call",
  "tool_result",
  "session.compacting",
  "session_compact",
  "auto_compaction_end",
  "session_shutdown",
]

function mkTmp(prefix) {
  return fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)))
}

function write(file, content) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, content, "utf8")
}

// 细纲须写了内容（不计 # 号和空白 ≥30 字）写正文守卫才放行；空文件会被当成空细纲拦下。
function writeOutline(file) {
  write(file, "# 细纲\n江晨在雨夜推开旧书店的门，发现柜台后坐着失踪三年的师父，两人对视良久。\n")
}

function writeCleanState(book, lastCommitted = 0, revision = 0) {
  write(
    path.join(book, "追踪/_tracking-state.json"),
    JSON.stringify({ schema_version: 4, state_revision: revision, last_committed_chapter: lastCommitted }) + "\n"
  )
  write(path.join(book, "追踪/上下文.md"), `> 状态修订：${revision}\n`)
}

function scaffoldBook(root, name = "book") {
  for (const dir of ["正文", "大纲", "设定", "追踪"]) fs.mkdirSync(path.join(root, name, dir), { recursive: true })
  return path.join(root, name)
}

// 按部署清单落盘：<项目>/.omp/hooks/pre/story_omp_hook.js + <项目>/.omp/hooks/story_hook_core.js
function deployOmpHooks(root, { withCore = true } = {}) {
  const pre = path.join(root, ".omp/hooks/pre")
  fs.mkdirSync(pre, { recursive: true })
  const hook = path.join(pre, "story_omp_hook.js")
  fs.copyFileSync(HOOK_SRC, hook)
  if (withCore) fs.copyFileSync(CORE_SRC, path.join(root, ".omp/hooks/story_hook_core.js"))
  return hook
}

// 假的 omp 扩展 API：记下注册的事件，处理器按 omp 的 (event, ctx) 形状调用。
async function bind(hook, cwd) {
  const mod = await import(pathToFileURL(hook).href)
  assert.equal(typeof mod.default, "function", "omp 要求入口默认导出工厂函数")
  const handlers = new Map()
  const warnings = []
  mod.default({
    logger: { warn: (message, context) => warnings.push({ message, context }) },
    on: (name, handler) => handlers.set(name, [...(handlers.get(name) || []), handler]),
  })
  const call = (name, event = {}, ctx = {}) => {
    const registered = handlers.get(name)
    assert.ok(registered && registered.length > 0, `未注册事件：${name}`)
    return registered[0](event, { cwd, agent: { kind: "main", name: "main", id: "Main", depth: 0 }, ...ctx })
  }
  return { handlers, warnings, call }
}

test("omp hook registers the omp event surface and nothing else", async () => {
  const root = mkTmp("omp-hook-events-")
  try {
    const hook = deployOmpHooks(root)
    const { handlers } = await bind(hook, root)
    assert.deepEqual([...handlers.keys()].sort(), [...OMP_EVENTS].sort())
    for (const list of handlers.values()) {
      assert.equal(list.length, 1, "同一事件只注册一个处理器")
      for (const handler of list) assert.equal(typeof handler, "function")
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test("omp tool_call blocks prose without an outline for write, @@:open edit, paths and bash redirects", async () => {
  const root = mkTmp("omp-guard-")
  try {
    const hook = deployOmpHooks(root)
    const { call, warnings } = await bind(hook, root)
    scaffoldBook(root)

    // write：缺细纲、缺追踪、细纲空壳逐级硬阻断；补齐后放行且不带提醒
    let result = await call("tool_call", { toolName: "write", input: { path: "book/正文/第001章_开端.md", content: "x" } })
    assert.equal(result.block, true, "缺细纲必须阻断")
    assert.match(result.reason, /book\/大纲/)
    assert.ok(!result.additionalContext)

    writeOutline(path.join(root, "book/大纲/细纲_第1章.md"))
    result = await call("tool_call", { toolName: "write", input: { path: "book/正文/第001章_开端.md" } })
    assert.equal(result.block, true, "缺追踪元数据必须阻断")
    assert.match(result.reason, /_tracking-state\.json 缺失/)

    writeCleanState(path.join(root, "book"))
    write(path.join(root, "book/大纲/细纲_第1章.md"), "# 第1章 细纲\n## 目标情绪\n")
    result = await call("tool_call", { toolName: "write", input: { path: "book/正文/第001章_开端.md" } })
    assert.match(result.reason, /细纲（book\/大纲\/细纲_第1章\.md）是空的/)

    writeOutline(path.join(root, "book/大纲/细纲_第1章.md"))
    assert.equal(
      await call("tool_call", { toolName: "write", input: { path: "book/正文/第001章_开端.md" } }),
      undefined,
      "细纲齐全时放行"
    )

    // 非正文路径与无关工具不介入
    assert.equal(await call("tool_call", { toolName: "write", input: { path: "book/设定/角色/主角.md" } }), undefined)
    assert.equal(await call("tool_call", { toolName: "read", input: { path: "book/正文/第001章_开端.md" } }), undefined)
    assert.equal(await call("tool_call", { toolName: "write", input: {} }), undefined, "没有 path 的调用无从判断")

    // edit：omp 一次补丁可以用多个 @@:open 改多个文件，任一正文目标缺细纲都阻断
    const patch = [
      "@@:open book/设定/角色/主角.md",
      "@@:find",
      "旧设定",
      "@@:rep",
      "新设定",
      "@@:open book/正文/第002章_新局.md",
      "@@:find",
      "旧正文",
      "@@:rep",
      "新正文",
    ].join("\n")
    result = await call("tool_call", { toolName: "edit", input: { input: patch } })
    assert.equal(result.block, true, "多文件补丁里的正文目标必须阻断")
    assert.match(result.reason, /第 2 章缺少细纲（book\/大纲\/细纲_第002章\.md）/)

    // 与表头同名的字面行要用 \ 转义，不是目标
    const literal = ["@@:open book/设定/角色/主角.md", "@@:find", "x", "@@:rep", "\\@@:open book/正文/第003章_字面.md"].join("\n")
    assert.equal(await call("tool_call", { toolName: "edit", input: { input: literal } }), undefined, "转义行不算编辑目标")

    // hashline 模式：omp 在事件 input 上给出 path / paths
    result = await call("tool_call", { toolName: "edit", input: { input: "x", path: "book/正文/第004章_哈希.md", paths: ["book/正文/第004章_哈希.md"] } })
    assert.equal(result.block, true)
    assert.match(result.reason, /第 4 章缺少细纲（book\/大纲\/细纲_第004章\.md）/)

    // bash：重定向写正文同样进写前守卫，原因里说明目标来自命令
    result = await call("tool_call", {
      toolName: "bash",
      input: { command: "cat <<'EOF' > book/正文/第005章_重定向.md\n正文\nEOF" },
    })
    assert.equal(result.block, true, "shell 重定向写正文必须阻断")
    assert.match(result.reason, /已从 Shell 命令识别到正文写入目标/)
    assert.equal(await call("tool_call", { toolName: "bash", input: { command: "echo hi > notes.txt" } }), undefined)
    assert.equal(await call("tool_call", { toolName: "bash", input: { command: 'grep "正文/" README.md' } }), undefined)

    // 相对路径从会话工作目录解析：工作目录是项目子目录时，细纲去子目录里找
    const nested = scaffoldBook(root, "cwd-book")
    const subagent = { agent: { kind: "sub", name: "narrative-writer", id: "0-writer", depth: 1 } }
    result = await call("tool_call", { toolName: "write", input: { path: "正文/第8章_相对.md" } }, { cwd: nested, ...subagent })
    assert.match(result.reason, /cwd-book\/大纲/, "子代理会话里守卫照常生效，相对路径按会话目录解析")
    writeOutline(path.join(nested, "大纲/细纲_第8章.md"))
    result = await call("tool_call", { toolName: "write", input: { path: "正文/第8章_相对.md" } }, { cwd: nested, ...subagent })
    assert.match(result.reason, /_tracking-state\.json 缺失/)
    writeCleanState(nested, 7)
    assert.equal(
      await call("tool_call", { toolName: "write", input: { path: "正文/第8章_相对.md" } }, { cwd: nested }),
      undefined,
      "子目录细纲齐全时放行"
    )

    // 上一章毒句式 / 跳章：非阻断提醒走 additionalContext
    write(path.join(root, "book/正文/第001章_旧.md"), "# 第1章\n声音不大，却带着一股狠劲。他声音不高，却压住了整间屋子。\n")
    writeOutline(path.join(root, "book/大纲/细纲_第2章.md"))
    result = await call("tool_call", { toolName: "write", input: { path: "book/正文/第002章_新局.md" } })
    assert.equal(result.block, undefined)
    assert.match(result.additionalContext, /写正文前软门禁提醒/)
    assert.match(result.additionalContext, /疑似 AI 毒句式/)

    // git commit：暂存区正文硬编码角色属性 → 提醒；非提交命令不提醒
    execFileSync("git", ["-C", root, "init", "-q"])
    execFileSync("git", ["-C", root, "config", "user.email", "omp-hook@example.invalid"])
    execFileSync("git", ["-C", root, "config", "user.name", "omp-hook-test"])
    write(path.join(root, "short/设定.md"), "")
    write(path.join(root, "short/小节大纲.md"), "")
    write(path.join(root, "short/正文.md"), "身高：181\n他推门进来。\n")
    execFileSync("git", ["-C", root, "add", "short/正文.md"])
    result = await call("tool_call", { toolName: "bash", input: { command: "git commit -m test" } })
    assert.match(result.additionalContext, /Story Commit Warnings/)
    assert.match(result.additionalContext, /正文硬编码角色属性/)
    assert.equal(await call("tool_call", { toolName: "bash", input: { command: "echo git commit docs" } }), undefined)
    assert.equal(await call("tool_call", { toolName: "bash", input: { command: "git status" } }), undefined)

    assert.equal(warnings.length, 0, "正常路径不应记 warning")
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test("omp tool_result reports post-write prose findings for write and edit, never on errors", async () => {
  const root = mkTmp("omp-postwrite-")
  try {
    const hook = deployOmpHooks(root)
    const { call } = await bind(hook, root)
    write(path.join(root, "short/设定.md"), "")
    write(path.join(root, "short/小节大纲.md"), "")
    scaffoldBook(root)

    write(path.join(root, "short/正文.md"), "这是正文里的 TODO，而且最后一句被截断")
    let result = await call("tool_result", {
      toolName: "write",
      input: { path: "short/正文.md" },
      content: [{ type: "text", text: "ok" }],
      isError: false,
    })
    assert.match(result.additionalContext, /正文兜底检测（short\/正文\.md）/)
    assert.match(result.additionalContext, /占位符/)
    assert.match(result.additionalContext, /疑似截断/)
    assert.equal(result.content, undefined, "不改写工具返回内容")

    // 写入失败时不检查（文件可能是旧内容）
    assert.equal(
      await call("tool_result", { toolName: "write", input: { path: "short/正文.md" }, isError: true }),
      undefined,
      "isError 不触发写后检查"
    )

    // 多文件补丁：只报有问题的那个文件（干净样本不带硬伤，也不触发轻量确定性网）
    const clean =
      "他推门进来，把图纸摊在桌上，又把窗关严。\n" +
      "「先看这一段。」他说。\n" +
      "屋外有人喊了一声，他没回头。\n" +
      "车间里的机器停了，只剩风从门缝里钻进来。\n" +
      "李青山把袖口卷上去，拿起卡尺量了量轴颈，又对着灯看了看刀口。\n" +
      "「差两丝。」他放下卡尺，「今晚加班，明早交。」\n" +
      "王师傅点头，转身去搬料。\n" +
      "他蹲下去，把地上的铁屑扫成一堆，又用抹布擦了擦手。\n"
    writeOutline(path.join(root, "book/大纲/细纲_第1章.md"))
    writeCleanState(path.join(root, "book"))
    write(path.join(root, "book/正文/第001章_干净.md"), clean)
    write(path.join(root, "book/正文/第002章_问题.md"), "TODO")
    const patch = ["@@:open book/正文/第001章_干净.md", "@@:find", "他", "@@:rep", "李青山", "@@:open book/正文/第002章_问题.md", "@@:find", "T", "@@:rep", "D"].join("\n")
    result = await call("tool_result", { toolName: "edit", input: { input: patch }, isError: false })
    assert.match(result.additionalContext, /正文兜底检测（book\/正文\/第002章_问题\.md）/)
    assert.ok(!result.additionalContext.includes("第001章_干净"), "干净文件不出现在提醒里")

    assert.equal(await call("tool_result", { toolName: "read", input: { path: "short/正文.md" }, isError: false }), undefined)
    assert.equal(await call("tool_result", { toolName: "write", input: { path: "notes.md" }, isError: false }), undefined)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test("omp context carries one session note in the main session and switches to the post-compact note once", async () => {
  const root = mkTmp("omp-context-")
  try {
    const hook = deployOmpHooks(root)
    const { call } = await bind(hook, root)
    const history = [{ role: "user", content: "继续写", timestamp: 1 }]

    // 没有部署标记也没有书目：只带 omp 宿主须知（CLAUDE.md 会遮住 AGENTS.md，omp 块靠它补）
    const bare = await call("context", { messages: history })
    assert.equal(bare.messages.length, history.length + 1, "只在尾部追加一条")
    assert.deepEqual(bare.messages.slice(0, -1), history, "原有消息原样保留")
    assert.match(bare.messages.at(-1).content, /^\[story omp\] 当前宿主是 omp/)
    assert.doesNotMatch(bare.messages.at(-1).content, /\[story context\]/)
    // 宿主须知按分工助手的部署现状写：旧版部署没有 .omp/agents/ 时不让主会话去派不存在的角色
    assert.match(bare.messages.at(-1).content, /没有部署分工助手/)
    write(path.join(root, ".omp/agents/narrative-writer.md"), "---\nname: narrative-writer\n---\n")
    const withAgents = await call("context", { messages: history })
    assert.match(withAgents.messages.at(-1).content, /分工助手在 `\.omp\/agents\/`/)
    assert.match(withAgents.messages.at(-1).content, /用 `task` 工具按名派发/)
    assert.match(withAgents.messages.at(-1).content, /只有角色缺失或派出失败时才由当前对话直接完成/)
    assert.doesNotMatch(withAgents.messages.at(-1).content, /没有部署分工助手/)
    // 每次请求现算：会话中途出现部署标记和书目，下一次请求就带上，不用等新开会话
    write(path.join(root, ".story-deployed"), `agents_version: ${CURRENT_AGENTS_VERSION}\ntarget_cli: omp\n`)
    let book = scaffoldBook(root)
    write(path.join(root, ".active-book"), "book\n")
    write(path.join(book, "追踪/上下文.md"), "# 上下文\n")
    const late = await call("context", { messages: history })
    assert.match(late.messages.at(-1).content, /\[story context\] 当前书目：book/)

    fs.rmSync(path.join(root, ".story-deployed"))
    fs.rmSync(book, { recursive: true, force: true })
    fs.rmSync(path.join(root, ".active-book"))
    book = scaffoldBook(root)
    write(path.join(root, ".active-book"), "book\n")
    write(path.join(book, "追踪/上下文.md"), "# 上下文\n")
    write(
      path.join(root, ".story-deployed"),
      [
        `agents_version: ${CURRENT_AGENTS_VERSION}`,
        "setup_skill_version: 1.3.15",
        "target_cli: omp",
        "resolver_strategy: project-local-skill-reference",
        "references_dir: .omp/skills/story-setup/references/agent-references",
        "",
      ].join("\n")
    )

    let result = await call("context", { messages: [...history] })
    assert.equal(result.messages.length, history.length + 1, "只在尾部追加一条")
    assert.deepEqual(result.messages.slice(0, -1), history, "原有消息原样保留")
    const note = result.messages.at(-1)
    assert.equal(note.role, "custom")
    assert.equal(note.display, false)
    assert.equal(typeof note.content, "string")
    assert.match(note.content, /\[story context\] 当前书目：book/)
    assert.match(note.content, /book\/追踪\/上下文\.md/)
    assert.ok(!note.content.includes("agents_version"), "版本一致时不提示")

    // 每次请求都带一份且只有一份
    result = await call("context", { messages: [...history, note] })
    assert.equal(result.messages.filter((message) => message.role === "custom").length, 2, "不改动传入消息，只追加一条")

    // 子代理会话不注入
    assert.equal(
      await call("context", { messages: history }, { agent: { kind: "sub", name: "narrative-writer", id: "0-writer", depth: 1 } }),
      undefined
    )
    // 没有 ctx.agent 的旧宿主按主会话处理
    result = await call("context", { messages: history }, { agent: undefined })
    assert.equal(result.messages.length, history.length + 1)

    // 部署标记过期、目标端不含 omp：提醒进同一份上下文
    write(path.join(root, ".story-deployed"), `agents_version: ${CURRENT_AGENTS_VERSION - 1}\ntarget_cli: zcode\n`)
    const { call: callStale } = await bind(hook, root)
    result = await callStale("context", { messages: history })
    assert.match(result.messages.at(-1).content, new RegExp(`低于 v${CURRENT_AGENTS_VERSION}`))
    assert.match(result.messages.at(-1).content, /当前部署标记未包含 omp/)
    assert.match(result.messages.at(-1).content, /\/skill:story-setup/)

    // 缺口检测并入会话上下文（这里造一个「已有正文目录却缺大纲目录」的缺口）
    write(path.join(root, ".story-deployed"), `agents_version: ${CURRENT_AGENTS_VERSION}\ntarget_cli: omp\n`)
    fs.rmSync(path.join(book, "大纲"), { recursive: true, force: true })
    const { call: callGaps } = await bind(hook, root)
    result = await callGaps("context", { messages: history })
    assert.match(result.messages.at(-1).content, /写作缺口检测/)
    assert.match(result.messages.at(-1).content, /已有 正文\/ 但缺少 大纲\//)

    // 压缩后：第一次请求换成恢复提醒，之后回到会话上下文
    write(path.join(book, "追踪/上下文.md"), "# 上下文\n第二行\n")
    await callGaps("session_compact", { compactionEntry: { id: "c1" } })
    result = await callGaps("context", { messages: history })
    assert.match(result.messages.at(-1).content, /Context was compacted\. Read book\/追踪\/上下文\.md \(3 lines\)/)
    assert.match(result.messages.at(-1).content, /\[story omp\] 当前宿主是 omp/, "压缩后的恢复提醒也带宿主须知")
    result = await callGaps("context", { messages: history })
    assert.match(result.messages.at(-1).content, /\[story context\] 当前书目：book/, "恢复提醒只发一次")

    // 自动压缩：只有真正产出压缩结果才算；中断、跳过、无结果不算
    for (const event of [{ aborted: true, result: {} }, { skipped: true }, { aborted: false, result: undefined }]) {
      await callGaps("auto_compaction_end", event)
      result = await callGaps("context", { messages: history })
      assert.match(result.messages.at(-1).content, /\[story context\] 当前书目：book/, `不应切换：${JSON.stringify(event)}`)
    }
    await callGaps("auto_compaction_end", { aborted: false, result: { summary: "s" } })
    result = await callGaps("context", { messages: history })
    assert.match(result.messages.at(-1).content, /Context was compacted/)
    // 子代理会话里的压缩不切换主会话上下文
    await callGaps("session_compact", {}, { agent: { kind: "sub", name: "x", id: "0-x", depth: 1 } })
    result = await callGaps("context", { messages: history })
    assert.match(result.messages.at(-1).content, /\[story context\] 当前书目：book/)

    // 没有书目上下文文件时的恢复提醒兜底文案
    fs.rmSync(book, { recursive: true, force: true })
    fs.rmSync(path.join(root, ".active-book"))
    await callGaps("session_compact", {})
    result = await callGaps("context", { messages: history })
    assert.match(result.messages.at(-1).content, /Context was compacted\. Check 追踪\/上下文\.md to restore context\./)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test("omp guard and post-write check also run inside a task-agent session", async () => {
  const root = mkTmp("omp-subagent-guard-")
  try {
    const hook = deployOmpHooks(root)
    const { call } = await bind(hook, root)
    const book = scaffoldBook(root)
    // omp 给分工助手各开一个会话，扩展在每个会话里各绑定一次；写手会话的 ctx.agent.kind 是 sub
    const writer = { agent: { kind: "sub", name: "narrative-writer", id: "0-writer", depth: 1 } }
    const chapter = path.join(book, "正文/第001章_开端.md")

    let result = await call("tool_call", { toolName: "write", input: { path: chapter, content: "x" } }, writer)
    assert.equal(result.block, true, "写手会话里缺细纲同样拦下")
    assert.match(result.reason, /缺少细纲/)

    writeOutline(path.join(book, "大纲/细纲_第1章.md"))
    writeCleanState(book)
    assert.equal(await call("tool_call", { toolName: "write", input: { path: chapter, content: "x" } }, writer), undefined)

    write(chapter, "###第1章 开端\n\n\n江晨推开门，柜台后坐着师父。\n\n\n雨还在下。\n")
    result = await call("tool_result", { toolName: "write", input: { path: chapter, content: "x" } }, writer)
    assert.match(result.additionalContext, /正文兜底检测/)
    assert.match(result.additionalContext, /空行/, "写手会话里的写后检查照常把发现交回写手")
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test("omp session.compacting feeds the progress snapshot location to the compaction summary", async () => {
  const root = mkTmp("omp-compact-")
  try {
    const hook = deployOmpHooks(root)
    const { call } = await bind(hook, root)
    scaffoldBook(root)
    write(path.join(root, ".active-book"), "book\n")
    write(path.join(root, "book/追踪/上下文.md"), "> 状态修订：0\n\n已完成：第1章\n\n下一章：第2章\n")

    let result = await call("session.compacting", { sessionId: "s1", messages: [] })
    assert.deepEqual(Object.keys(result), ["context"], "只返回 context 行，不改写摘要提示词")
    assert.match(result.context[0], /^=== Pre-Compact Summary ===$/)
    assert.match(result.context[1], /^Writing context: book\/追踪\/上下文\.md \(\d+ lines\)$/)
    assert.match(result.context.at(-1), /=== Pre-Compact Complete ===/)
    assert.ok(result.context.some((line) => /^Git: \d+ unstaged, \d+ staged$/.test(line)))

    assert.equal(
      await call("session.compacting", {}, { agent: { kind: "sub", name: "x", id: "0-x", depth: 1 } }),
      undefined,
      "子代理会话不注入"
    )

    fs.rmSync(path.join(root, "book/追踪/上下文.md"))
    result = await call("session.compacting", {})
    assert.equal(result.context[1], "Active state: not found")
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test("omp session_shutdown writes the session log only when STORY_SESSION_LOG=1", async () => {
  const root = mkTmp("omp-shutdown-")
  const previous = process.env.STORY_SESSION_LOG
  try {
    const hook = deployOmpHooks(root)
    const { call } = await bind(hook, root)
    const book = scaffoldBook(root)
    const log = path.join(book, "追踪/session-log.txt")

    delete process.env.STORY_SESSION_LOG
    await call("session_shutdown", {})
    assert.equal(fs.existsSync(log), false, "默认不写会话日志")

    process.env.STORY_SESSION_LOG = "1"
    await call("session_shutdown", {})
    assert.match(fs.readFileSync(log, "utf8"), /^\[\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}[+-]\d{4}\] session ended\n$/)
  } finally {
    if (previous === undefined) delete process.env.STORY_SESSION_LOG
    else process.env.STORY_SESSION_LOG = previous
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test("omp hook fails open: core errors never reach omp and are logged as warnings", async () => {
  const root = mkTmp("omp-fail-open-")
  try {
    const hook = deployOmpHooks(root)
    const core = require(path.join(root, ".omp/hooks/story_hook_core.js"))
    const book = scaffoldBook(root)
    write(path.join(root, ".active-book"), "book\n")
    write(path.join(book, "追踪/上下文.md"), "# 上下文\n")
    const boom = () => {
      throw new Error("boom")
    }
    const originals = {}
    for (const name of ["evaluatePreToolProse", "proseAfterWrite", "detectStoryGaps", "sessionStartMessages", "discoverActiveBook"]) {
      originals[name] = core[name]
      core[name] = boom
    }
    const { call, warnings } = await bind(hook, root)
    try {
      assert.equal(await call("tool_call", { toolName: "write", input: { path: "book/正文/第001章_开端.md" } }), undefined)
      assert.equal(await call("tool_result", { toolName: "write", input: { path: "book/正文/第001章_开端.md" }, isError: false }), undefined)
      assert.equal(await call("context", { messages: [] }), undefined)
      assert.equal(await call("session.compacting", {}), undefined)
    } finally {
      for (const [name, value] of Object.entries(originals)) core[name] = value
    }
    assert.equal(warnings.length, 4)
    for (const entry of warnings) {
      assert.match(entry.message, /^\[oh-story omp hook\] .+ 放行$/)
      assert.equal(entry.context.error, "boom")
    }

    // 共享核缺失：不注册任何事件，只记一条 warning，omp 照常启动
    const bare = mkTmp("omp-no-core-")
    try {
      const orphan = deployOmpHooks(bare, { withCore: false })
      const bound = await bind(orphan, bare)
      assert.equal(bound.handlers.size, 0)
      assert.equal(bound.warnings.length, 1)
      assert.match(bound.warnings[0].message, /找不到 story_hook_core\.js/)
    } finally {
      fs.rmSync(bare, { recursive: true, force: true })
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test("omp hook runs straight from the repo layout (no sibling core) and locates the project from the session cwd", async () => {
  const root = mkTmp("omp-source-layout-")
  try {
    // 源码树里适配器在 references/omp/hooks/pre/，共享核回退到 templates/hooks/story_hook_core.js
    const { call } = await bind(HOOK_SRC, root)
    const book = scaffoldBook(root, "cwd-book")
    writeOutline(path.join(book, "大纲/细纲_第8章.md"))
    // 目标相对路径按会话工作目录（项目子目录）解析，细纲就在子目录里
    assert.equal(await call("tool_call", { toolName: "write", input: { path: "大纲/细纲_第8章.md" } }, { cwd: book }), undefined)
    const result = await call("tool_call", { toolName: "write", input: { path: "正文/第9章_无纲.md" } }, { cwd: book })
    assert.equal(result.block, true)
    assert.match(result.reason, /缺少细纲（大纲\/细纲_第009章\.md）/)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})
