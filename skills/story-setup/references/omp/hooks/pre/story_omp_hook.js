// story_omp_hook.js — omp（oh-my-pi）写作守卫适配器
//
// omp 把 <项目>/.omp/hooks/pre|post/ 下的 JS/TS 模块当扩展加载：入口必须是 ESM 默认导出的工厂
// 函数，在 omp 进程内运行，不是走 stdin/stdout 的命令进程，也不要求 PATH 里有 node。
// 写前守卫、写后兜底、缺口与连续性、commit 校验全部来自上一层目录的 story_hook_core.js
// （与 Claude / Codex / OpenCode / Antigravity / ZCode 共享同一份真源，部署时复制到 .omp/hooks/）。
// 本文件只做两件事：把 omp 事件翻译成共享核的调用，把发现交回模型。
//
// 失效语义：守卫是写作流程的护栏，不是安全边界。omp 的 tool_call 处理器一旦抛错或超时，会按
// fail-CLOSED 拦下这次工具调用，所以这里绝不向外抛：任何异常都放行并记一条 warning。
//
// 事件对应（左为 Claude Code 的挂载）：
//   SessionStart（session-start + detect-story-gaps）→ context（主会话每次请求尾部带一份，不落盘）
//   PreToolUse pre-tool-prose-guard / pre-tool-commit-advisory → tool_call
//   PostToolUse post-tool-prose-check                      → tool_result
//   PreCompact                                             → session.compacting
//   PostCompact                                            → context（压缩后第一次请求换成恢复提醒）
//   SessionEnd                                             → session_shutdown

import fs from "node:fs"
import path from "node:path"
import { createRequire } from "node:module"
import { fileURLToPath } from "node:url"

const require = createRequire(import.meta.url)

// 部署后是 <项目>/.omp/hooks/pre；在仓库源码树里是 references/omp/hooks/pre。
const HOOK_DIR = path.dirname(fileURLToPath(import.meta.url))
const HOST = "omp"
const CONTEXT_MESSAGE_TYPE = "oh-story-context"
const PROSE_TOOLS = new Set(["write", "edit"])

function loadStoryHookCore() {
  const sibling = path.join(HOOK_DIR, "..", "story_hook_core.js")
  if (fs.existsSync(sibling)) return require(sibling)
  return require(path.join(HOOK_DIR, "..", "..", "..", "templates", "hooks", "story_hook_core.js"))
}

let core = null
try {
  core = loadStoryHookCore()
} catch {
  core = null
}

// omp 只从 <cwd>/.omp/ 发现项目 hook，所以这个文件所在的 .omp 目录就是项目根。
function deployedRoot() {
  const hooksDir = path.resolve(HOOK_DIR, "..")
  if (path.basename(hooksDir) !== "hooks") return ""
  if (path.basename(path.dirname(hooksDir)) !== ".omp") return ""
  return path.dirname(path.dirname(hooksDir))
}

function projectRoot(ctx) {
  const deployed = deployedRoot()
  if (deployed) return deployed
  const cwd = ctx && typeof ctx.cwd === "string" ? ctx.cwd : ""
  return core.resolveProjectRoot({ inputCwd: cwd })
}

// 相对路径按会话工作目录解析；工作目录在项目外（或读不出来）时退回项目根。
function targetBase(root, ctx) {
  const cwd = ctx && typeof ctx.cwd === "string" ? core.existingDir(ctx.cwd) : null
  return cwd && core.isPathInside(root, cwd) ? cwd : root
}

function isSubagent(ctx) {
  return Boolean(ctx && ctx.agent && ctx.agent.kind === "sub")
}

function text(value) {
  return typeof value === "string" ? value : ""
}

// omp 的 edit 一次可以改多个文件：补丁正文用 `@@:open <path>` 行声明目标；hashline 模式下
// omp 会在事件 input 上额外给出 path / paths。正文里与表头同名的行要用 `\` 转义，不算目标。
function editPaths(input) {
  const found = []
  const direct = text(input.path)
  if (direct) found.push(direct)
  if (Array.isArray(input.paths)) {
    for (const item of input.paths) {
      const value = text(item)
      if (value) found.push(value)
    }
  }
  const patch = text(input.input) || text(input._input)
  if (patch) found.push(...openHeaderPaths(patch))
  return found
}

function openHeaderPaths(patch) {
  const paths = []
  for (const rawLine of patch.split("\n")) {
    if (!rawLine.startsWith("@@:open")) continue
    const rest = rawLine.slice("@@:open".length)
    if (rest && !/\s/.test(rest.charAt(0))) continue
    let target = rest.trim()
    // 文件头可带 `#1a2b` 形式的 hashline 标签，不属于路径。
    target = target.replace(/#[0-9a-fA-F]{4}$/u, "").trim()
    if (target.length >= 2) {
      const first = target.charAt(0)
      const last = target.charAt(target.length - 1)
      if ((first === '"' || first === "'") && first === last) target = target.slice(1, -1)
    }
    if (target) paths.push(target)
  }
  return paths
}

function countLines(file) {
  try {
    return fs.readFileSync(file, "utf8").split(/\r?\n/).length
  } catch {
    return 0
  }
}

function contextMessage(body) {
  return {
    role: "custom",
    customType: CONTEXT_MESSAGE_TYPE,
    content: body,
    display: false,
    timestamp: Date.now(),
  }
}

// omp 每个目录深度只发一份说明文件：项目根有 CLAUDE.md 时，omp 发给模型的是 CLAUDE.md，
// AGENTS.md 里的 omp 块读不到。omp 与 Claude Code 不一样的几条因此在这里每次请求带一份。
const HOST_NOTE =
  "[story omp] 当前宿主是 omp，不是 Claude Code：要用某个 Skill，直接读 `skill://名字`；部署后 `/story-*` 命令可用。"
const AGENTS_NOTE =
  "分工助手在 `.omp/agents/`：需要 story-architect、narrative-writer、consistency-checker 等角色的步骤，用 `task` 工具按名派发（`tasks[]` 项的 `agent` 字段，另带必填的 `context`）；只有角色缺失或派出失败时才由当前对话直接完成，并用一句白话告诉作者。"
const NO_AGENTS_NOTE =
  "omp 下没有部署分工助手，需要 story-architect、narrative-writer、consistency-checker 等角色的步骤由当前对话直接完成，并用一句白话告诉作者。"

// 旧版部署没有 `.omp/agents/`；按文件现状写，不让主会话去派不存在的角色。
function hostNote(root) {
  return HOST_NOTE + (fs.existsSync(path.join(root, ".omp", "agents", "narrative-writer.md")) ? AGENTS_NOTE : NO_AGENTS_NOTE)
}

// 写作信息：部署自检、当前书目、连续性缺口与拆文缺口。
function sessionNote(root) {
  const messages = core.sessionStartMessages(root, {
    host: HOST,
    setupCommand: "/skill:story-setup",
    missingTargetMsg: "[story-setup] .story-deployed 缺少 target_cli；建议重新运行 /skill:story-setup。",
    wrongTargetMsg: `[story-setup] 当前部署标记未包含 ${HOST}；如需 omp 适配，请重新运行 /skill:story-setup 并选择 omp。`,
    bookContextMsg: (bookRel, ctxRel) => `[story context] 当前书目：${bookRel}。继续长篇写作前先读取 ${ctxRel}。`,
    bookProjectMsg: (bookRel) => `[story context] 检测到写作项目：${bookRel}。`,
  })
  // 缺口检测末尾也会带连续性缺口，和上面那批逐行去重。
  const gaps = core.detectStoryGaps(root)
  const lines = gaps ? [...messages.filter((line) => !gaps.split("\n").includes(line)), gaps] : messages
  return [hostNote(root), ...lines].join("\n")
}

function postCompactNote(root) {
  const book = core.discoverActiveBook(root)
  const contextFile = book ? path.join(book, "追踪", "上下文.md") : ""
  if (book && fs.existsSync(contextFile)) {
    return `Context was compacted. Read ${core.safeRelative(root, contextFile)} (${countLines(contextFile)} lines) to restore writing context.`
  }
  return "Context was compacted. Check 追踪/上下文.md to restore context."
}

function preCompactLines(root) {
  const lines = ["=== Pre-Compact Summary ==="]
  const book = core.discoverActiveBook(root)
  const contextFile = book ? path.join(book, "追踪", "上下文.md") : ""
  if (book && fs.existsSync(contextFile)) {
    lines.push(`Writing context: ${core.safeRelative(root, contextFile)} (${countLines(contextFile)} lines)`)
  } else {
    lines.push("Active state: not found")
  }
  const changed = core.gitNullList(root, ["diff", "--name-only", "-z"])
  const staged = core.gitNullList(root, ["diff", "--name-only", "--cached", "-z"])
  lines.push(`Git: ${changed ? changed.length : 0} unstaged, ${staged ? staged.length : 0} staged`)
  lines.push("=== Pre-Compact Complete ===")
  return lines
}

function formatLocalTimestamp(date) {
  const pad = (n) => String(n).padStart(2, "0")
  const offsetMin = -date.getTimezoneOffset()
  const sign = offsetMin >= 0 ? "+" : "-"
  const abs = Math.abs(offsetMin)
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}${sign}${pad(Math.floor(abs / 60))}${pad(abs % 60)}`
}

function appendSessionLog(root) {
  const book = core.discoverActiveBook(root)
  if (!book) return
  const trackingDir = path.join(book, "追踪")
  if (!fs.existsSync(trackingDir) || !fs.statSync(trackingDir).isDirectory()) return
  fs.appendFileSync(path.join(trackingDir, "session-log.txt"), `[${formatLocalTimestamp(new Date())}] session ended\n`, "utf8")
}

function resolveTargets(root, base, targets) {
  const resolved = []
  for (const target of targets) {
    const absolute = core.resolveTarget(root, target, base)
    if (!resolved.includes(absolute)) resolved.push(absolute)
  }
  return resolved
}

export default function storyOmpHook(pi) {
  // 工厂每绑定一个会话执行一次（子代理会话各有一份），会话状态只放在这个闭包里。
  let postCompactDue = false

  function warn(where, error) {
    try {
      const detail = error && error.message ? error.message : String(error)
      pi.logger.warn(`[oh-story omp hook] ${where} 放行`, { error: detail })
    } catch {}
  }

  // 统一包一层：共享核或文件系统出问题时放行，不把异常交给 omp。
  function handler(where, run) {
    return async (event, ctx) => {
      if (!core) return undefined
      try {
        return await run(event, ctx)
      } catch (error) {
        warn(where, error)
        return undefined
      }
    }
  }

  const logger = pi.logger
  if (!core) {
    try {
      logger.warn("[oh-story omp hook] 找不到 story_hook_core.js，写作守卫未启用；重新运行 /skill:story-setup 恢复", {})
    } catch {}
    return
  }

  pi.on(
    "context",
    handler("context", async (event, ctx) => {
      if (isSubagent(ctx) || !Array.isArray(event.messages)) return undefined
      const root = projectRoot(ctx)
      // 每次请求现算，不缓存：真实项目上只要几毫秒，换来回合中途新建的书目和缺口下一回合就能带到。
      const body = postCompactDue ? `${hostNote(root)}\n${postCompactNote(root)}` : sessionNote(root)
      postCompactDue = false
      return { messages: [...event.messages, contextMessage(body)] }
    }),
  )

  pi.on(
    "tool_call",
    handler("tool_call", async (event, ctx) => {
      const toolName = text(event.toolName)
      const input = event.input && typeof event.input === "object" && !Array.isArray(event.input) ? event.input : {}
      let targets
      if (toolName === "bash") {
        const command = text(input.command)
        if (!command) return undefined
        targets = core.extractProseTargets(command)
      } else if (PROSE_TOOLS.has(toolName)) {
        targets = toolName === "edit" ? editPaths(input) : [text(input.path)].filter(Boolean)
      } else {
        return undefined
      }
      if (!targets.length && toolName !== "bash") return undefined

      const root = projectRoot(ctx)
      const verdict = core.evaluatePreToolProse(root, resolveTargets(root, targetBase(root, ctx), targets))
      if (verdict.blocked) {
        const reason = toolName === "bash" ? `${verdict.blocked}（已从 Shell 命令识别到正文写入目标。）` : verdict.blocked
        return { block: true, reason }
      }
      const notes = []
      if (verdict.advisory) notes.push(verdict.advisory)
      if (toolName === "bash" && core.isGitCommitCommand(text(input.command))) {
        const commitWarnings = core.stagedMarkdownWarnings(root)
        if (commitWarnings) notes.push(commitWarnings)
      }
      return notes.length ? { additionalContext: notes.join("\n\n") } : undefined
    }),
  )

  pi.on(
    "tool_result",
    handler("tool_result", async (event, ctx) => {
      if (event.isError || !PROSE_TOOLS.has(text(event.toolName))) return undefined
      const input = event.input && typeof event.input === "object" && !Array.isArray(event.input) ? event.input : {}
      const targets = event.toolName === "edit" ? editPaths(input) : [text(input.path)].filter(Boolean)
      if (!targets.length) return undefined
      const root = projectRoot(ctx)
      const notes = []
      for (const absolute of resolveTargets(root, targetBase(root, ctx), targets)) {
        const note = core.proseAfterWrite(root, absolute)
        if (note) notes.push(note)
      }
      return notes.length ? { additionalContext: notes.join("\n\n") } : undefined
    }),
  )

  // omp 把这里返回的行作为附加上下文交给压缩摘要，进度快照的位置因此能留在摘要里。
  pi.on(
    "session.compacting",
    handler("session.compacting", async (_event, ctx) => {
      if (isSubagent(ctx)) return undefined
      return { context: preCompactLines(projectRoot(ctx)) }
    }),
  )

  const markCompacted = handler("compaction", async (_event, ctx) => {
    if (isSubagent(ctx)) return undefined
    postCompactDue = true
    return undefined
  })
  pi.on("session_compact", markCompacted)
  pi.on("auto_compaction_end", async (event, ctx) => {
    if (event && (event.aborted || event.skipped || !event.result)) return undefined
    return markCompacted(event, ctx)
  })

  pi.on(
    "session_shutdown",
    handler("session_shutdown", async (_event, ctx) => {
      if (process.env.STORY_SESSION_LOG !== "1") return undefined
      appendSessionLog(projectRoot(ctx))
      return undefined
    }),
  )
}
