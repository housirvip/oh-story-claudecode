#!/usr/bin/env node
// test-omp-cli-e2e.mjs — 用真实 omp 加本地假模型验证「主会话派分工助手」这条链路，不花模型额度。
//
// omp 用 --profile 隔离配置：临时 profile 里只注册一个指向本进程假服务的 keyless provider。
// 假服务按系统提示认出主会话和写手会话，按剧本发工具调用，并记下 omp 实际发出的每个请求。验证：
//   1. 主会话拿到 task 工具和项目说明文件；
//   2. 写手会话只拿到白名单里的工具（没有 task，不能再派下级），系统提示带角色正文，不带项目说明文件；
//   3. 写作守卫在写手会话里同样生效：缺细纲的正文写入被拦下，补齐后放行，写后检查把发现交回写手；
//   4. 角色是阻塞的：写手的报告随本次 task 调用交回主会话。
//
// 用法：node scripts/test-omp-cli-e2e.mjs        （需已安装 omp；OMP_BIN 可指定可执行文件）
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import fs from "node:fs"
import http from "node:http"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const OMP_SRC = path.join(REPO_ROOT, "skills/story-setup/references/omp")
const CORE_SRC = path.join(REPO_ROOT, "skills/story-setup/references/templates/hooks/story_hook_core.js")
const PROFILE = `ohstory-e2e-${process.pid}`
const MARKER = "OH-STORY-E2E-PROJECT-INSTRUCTIONS"
const WRITER_HEAD = "# Narrative Writer -- 叙事写手"
const WRITER_TOOLS = ["read", "grep", "glob", "write", "edit", "bash"]

function scaffoldProject(project) {
  const book = path.join(project, "探针书")
  const put = (relative, content) => {
    const file = path.join(project, relative)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, content)
  }
  fs.cpSync(path.join(OMP_SRC, "agents"), path.join(project, ".omp/agents"), { recursive: true })
  put(".omp/hooks/pre/story_omp_hook.js", fs.readFileSync(path.join(OMP_SRC, "hooks/pre/story_omp_hook.js")))
  put(".omp/hooks/story_hook_core.js", fs.readFileSync(CORE_SRC))
  put("AGENTS.md", `# 探针项目\n\n${MARKER}\n`)
  put(".active-book", "探针书\n")
  put(".story-deployed", "agents_version: 47\nsetup_skill_version: 1.3.15\ntarget_cli: omp\n")
  put("探针书/大纲/细纲_第005章.md", "# 细纲\n江晨在雨夜推开旧书店的门，发现柜台后坐着失踪三年的师父，两人对视良久。\n")
  put("探针书/追踪/_tracking-state.json", JSON.stringify({ schema_version: 4, state_revision: 0, last_committed_chapter: 0 }) + "\n")
  put("探针书/追踪/上下文.md", "> 状态修订：0\n")
  return path.join(book, "正文")
}

// 与 opencode-mock-llm.mjs 同一种 OpenAI 兼容 SSE 应答；这里按会话身份分剧本。
function chunk(model, delta, finishReason) {
  return { id: "chatcmpl-mock", object: "chat.completion.chunk", created: 1, model, choices: [{ index: 0, delta, finish_reason: finishReason }] }
}
function reply(res, body, answer) {
  const usage = { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 }
  if (body.stream === false) {
    const message = answer.tool
      ? { role: "assistant", content: null, tool_calls: [{ id: answer.id, type: "function", function: { name: answer.tool.name, arguments: JSON.stringify(answer.tool.arguments) } }] }
      : { role: "assistant", content: answer.text }
    res.writeHead(200, { "content-type": "application/json" })
    res.end(JSON.stringify({ id: "chatcmpl-mock", object: "chat.completion", model: body.model, usage, choices: [{ index: 0, message, finish_reason: answer.tool ? "tool_calls" : "stop" }] }))
    return
  }
  const chunks = [chunk(body.model, { role: "assistant", content: answer.text ?? "" })]
  if (answer.tool) chunks.push(chunk(body.model, { tool_calls: [{ index: 0, id: answer.id, type: "function", function: { name: answer.tool.name, arguments: JSON.stringify(answer.tool.arguments) } }] }))
  chunks.push({ ...chunk(body.model, {}, answer.tool ? "tool_calls" : "stop"), usage })
  res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" })
  for (const item of chunks) res.write(`data: ${JSON.stringify(item)}\n\n`)
  res.end("data: [DONE]\n\n")
}

function startMock(proseDir) {
  const requests = []
  let mainTurns = 0
  let writerTurns = 0
  const server = http.createServer((req, res) => {
    let raw = ""
    req.on("data", (data) => (raw += data))
    req.on("end", () => {
      let body
      try {
        body = JSON.parse(raw)
      } catch {
        body = null
      }
      if (!body || !Array.isArray(body.messages) || !req.url.includes("/chat/completions")) {
        res.writeHead(404, { "content-type": "application/json" })
        res.end("{}")
        return
      }
      const system = body.messages
        .filter((message) => message.role === "system")
        .map((message) => (typeof message.content === "string" ? message.content : (message.content || []).map((part) => part.text || "").join("")))
        .join("\n")
      const text = (message) => (typeof message.content === "string" ? message.content : JSON.stringify(message.content ?? ""))
      const tools = (body.tools || []).map((tool) => tool.function?.name || tool.name)
      const isWriter = system.includes(WRITER_HEAD)
      const isMain = !isWriter && tools.includes("task")
      if (isWriter || isMain) {
        requests.push({
          session: isWriter ? "writer" : "main",
          tools,
          hasProjectInstructions: system.includes(MARKER),
          hasWriterPrompt: isWriter,
          // omp 把工具结果和守卫附言都作为非 assistant 消息发给模型（附言角色随传输层变，这里不分角色）。
          messages: body.messages.filter((message) => message.role !== "assistant" && message.role !== "system").map((message) => ({ role: message.role, text: text(message) })),
          all: body.messages.filter((message) => message.role !== "assistant").map((message) => `${message.role}(${text(message).length}): ${text(message).replace(/\s+/g, " ").slice(0, 150)}`),
        })
        if (process.env.OMP_E2E_DEBUG) for (const message of requests.at(-1).all) console.error(`  [${isWriter ? "writer" : "main"}] ${message}`)
      }
      let answer = { text: "Mock title" }
      if (isMain) {
        mainTurns += 1
        answer = mainTurns === 1
          ? { id: "call_task", tool: { name: "task", arguments: {
              context: "# Goal\n一次性探针。",
              tasks: [{ name: "ProbeWriter", agent: "narrative-writer", solutionSpace: "fixed writes to named paths; no design choices", task: "# Target: 探针书/正文/第099章_探针.md 与 探针书/正文/第005章_探针.md。\n# Change: 先用 write 把一句话写进第099章，再用 write 写第005章。\n# Acceptance: 两次写入的结果如实回报。" }],
            } } }
          : { text: "MAIN_DONE" }
      } else if (isWriter) {
        writerTurns += 1
        if (writerTurns === 1) answer = { id: "call_write_1", tool: { name: "write", arguments: { path: path.join(proseDir, "第099章_探针.md"), content: "李青山把拖拉机开进了院子。" } } }
        else if (writerTurns === 2) answer = { id: "call_write_2", tool: { name: "write", arguments: { path: path.join(proseDir, "第005章_探针.md"), content: "###第5章 探针\n\n\n李青山把拖拉机开进了院子。\n\n\n天黑了。\n" } } }
        else answer = { text: "CHILD_DONE" }
      }
      reply(res, body, answer)
    })
  })
  return { server, requests }
}

async function main() {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "ohstory-omp-e2e-"))
  const profileHome = path.join(os.homedir(), ".omp", "profiles", PROFILE)
  const project = path.join(work, "project")
  const mock = startMock(scaffoldProject(project))
  let child
  try {
    await new Promise((resolve) => mock.server.listen(0, "127.0.0.1", resolve))
    const agentDir = path.join(profileHome, "agent")
    fs.mkdirSync(agentDir, { recursive: true })
    fs.writeFileSync(path.join(agentDir, "models.yml"), `providers:\n  fake:\n    baseUrl: http://127.0.0.1:${mock.server.address().port}/v1\n    api: openai-completions\n    auth: none\n    models:\n      - id: fake-model\n        name: Fake Model\n        contextWindow: 128000\n        maxTokens: 8192\n`)

    // omp 的提示词从管道读：不是终端时它等 stdin 关闭，所以把提示词写进 stdin。
    child = spawn(process.env.OMP_BIN || "omp", ["--profile", PROFILE, "--model", "fake/fake-model", "--thinking", "medium", "-p", "--no-session", "--no-title", "--auto-approve"], { cwd: project })
    let stderr = ""
    child.stderr.on("data", (data) => (stderr += data))
    child.stdin.end("probe\n")
    const timer = setTimeout(() => child.kill(), 120_000)
    const code = await new Promise((resolve, reject) => {
      child.on("error", reject)
      child.on("exit", resolve)
    })
    clearTimeout(timer)
    assert.equal(code, 0, `omp 退出码 ${code}：${stderr.replace(/\s+/g, " ").slice(0, 400)}`)

    const mainRequests = mock.requests.filter((request) => request.session === "main")
    const writerRequests = mock.requests.filter((request) => request.session === "writer")
    assert.equal(mainRequests.length, 2, "主会话：一次派发，一次收结果")
    assert.ok(mainRequests[0].tools.includes("task") && mainRequests[0].hasProjectInstructions, "主会话拿到 task 工具和项目说明")

    assert.equal(writerRequests.length, 3, "写手会话：两次写入，一次交报告")
    for (const request of writerRequests) {
      assert.ok(request.hasWriterPrompt, "写手会话的系统提示带角色正文")
      assert.ok(!request.hasProjectInstructions, "写手会话不带项目说明文件")
      assert.deepEqual([...request.tools].sort(), [...WRITER_TOOLS, "wait"].sort(), "写手只有白名单工具，不能再派下级")
    }
    const toolResults = (request) => request.messages.filter((message) => message.role === "tool").map((message) => message.text).join("\n")
    assert.match(toolResults(writerRequests[1]), /⛔ 写正文被拦截：第 99 章缺少细纲/, "写作守卫在写手会话里拦下缺细纲的写入")
    assert.ok(!fs.existsSync(path.join(project, "探针书/正文/第099章_探针.md")), "被拦下的写入不落盘")
    assert.match(toolResults(writerRequests[2]), /Successfully wrote/, "补齐细纲后放行")
    assert.match(writerRequests[2].messages.map((message) => message.text).join("\n"), /=== 正文兜底检测（探针书[\\/]正文[\\/]第005章_探针\.md）===/, "写后检查把发现交回写手")

    const handback = toolResults(mainRequests[1])
    assert.match(handback, /<task-result[^>]*agent="narrative-writer"[^>]*status="completed"/)
    assert.match(handback, /CHILD_DONE/, "写手的报告随本次 task 调用交回主会话（阻塞）")
    console.log("PASS: real omp dispatches a project task agent with bounded tools, the writing guard active inside it, and a blocking hand-back")
  } finally {
    if (child && child.exitCode === null) child.kill()
    mock.server.close()
    fs.rmSync(work, { recursive: true, force: true })
    fs.rmSync(profileHome, { recursive: true, force: true })
  }
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
