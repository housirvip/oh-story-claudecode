#!/usr/bin/env node
"use strict"

// Generate Antigravity 2.0 Markdown agents from the Claude Markdown source of
// truth. Antigravity and Claude both use Markdown bodies, but their frontmatter,
// tool names, model tiers, and deployed reference roots differ.

import fs from "node:fs"
import path from "node:path"
import process from "node:process"
import { fileURLToPath } from "node:url"
import { parseCapabilityList as parseSharedCapabilityList } from "./agent-gen-utils.mjs"

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url))
const DEFAULT_SOURCE = path.resolve(SCRIPT_DIR, "../references/templates/agents")
const DEFAULT_DEST = path.resolve(SCRIPT_DIR, "../references/antigravity/agents")

const TOOL_MAP = new Map([
  ["Read", ["view_file"]],
  ["Glob", ["find_by_name"]],
  ["Grep", ["grep_search"]],
  ["Write", ["write_to_file"]],
  ["Edit", ["replace_file_content", "multi_replace_file_content"]],
  ["Bash", ["run_command"]],
])
const CAPABILITY_FIELDS = new Set(["tools", "disallowedTools"])

function fail(message) {
  process.stderr.write(`generate-antigravity-agents: ${message}\n`)
  process.exit(2)
}

const USAGE = "Usage: node generate-antigravity-agents.mjs [--source DIR] [--dest DIR] [-h|--help]\n"

function parseArgs(argv) {
  const result = { source: DEFAULT_SOURCE, dest: DEFAULT_DEST }
  for (let index = 0; index < argv.length; index++) {
    const token = argv[index]
    if (token === "-h" || token === "--help") {
      process.stdout.write(USAGE)
      process.exit(0)
    } else if (token === "--source" || token === "--dest") {
      const value = argv[++index]
      if (!value) fail(`${token} requires a path`)
      result[token.slice(2)] = path.resolve(value)
    } else {
      fail(`unknown argument: ${token}`)
    }
  }
  return result
}

function parseFrontmatter(text, source) {
  const normalized = text.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n")
  if (!normalized.startsWith("---\n")) fail(`${source}: missing frontmatter`)
  const end = normalized.indexOf("\n---\n", 4)
  if (end < 0) fail(`${source}: unterminated frontmatter`)
  const raw = normalized.slice(4, end)
  const body = normalized.slice(end + 5).replace(/^\s+/, "")
  const data = {}
  const lines = raw.split(/\r?\n/)
  for (let index = 0; index < lines.length; index++) {
    const match = lines[index].match(/^([A-Za-z_][A-Za-z0-9_-]*):(?:\s*(.*))?$/)
    if (!match) continue
    const [, key, rawValue = ""] = match
    if (rawValue.trim() === "|") {
      const block = []
      while (index + 1 < lines.length && /^(?:\s|$)/.test(lines[index + 1])) {
        const line = lines[++index]
        block.push(line.startsWith("  ") ? line.slice(2) : line.trimStart())
      }
      data[key] = block.join("\n").trim()
    } else {
      const value = rawValue.trim()
      data[key] = CAPABILITY_FIELDS.has(key)
        ? value
        : value.replace(/^['"]|['"]$/g, "")
    }
  }
  return { data, body }
}

function parseCapabilityList(value, field, source) {
  if (value === undefined) return []
  try {
    return parseSharedCapabilityList(value, field, TOOL_MAP, "Antigravity")
  } catch (error) {
    fail(`${source}: ${error instanceof Error ? error.message : String(error)}`)
  }
}

function parseInlineList(value) {
  const match = String(value || "").match(/^\[(.*)\]$/)
  if (!match) return []
  return match[1].split(",").map((item) => item.trim().replace(/^['"]|['"]$/g, "")).filter(Boolean)
}

function replaceRequired(text, pattern, replacement, label) {
  const next = typeof pattern === "string"
    ? text.replaceAll(pattern, replacement)
    : text.replace(pattern, replacement)
  if (next === text) {
    fail(`story-researcher adaptation drift: expected ${label} to match`)
  }
  return next
}

function adaptBody(body, name, tools) {
  let adapted = body
    .replaceAll(".claude/skills/story-setup/references/agent-references/", ".agents/skills/story-setup/references/agent-references/")
    .replaceAll("当前 Claude 部署", "当前 Antigravity 部署")
    .replaceAll("Claude Code subagent", "Antigravity custom subagent")
    .replaceAll("subagent_type", "TypeName")

  for (const [source, targets] of TOOL_MAP) {
    adapted = adapted.replace(new RegExp(`\\b${source}\\b`, "g"), targets.join("/"))
  }

  if (name === "story-researcher" && /WebSearch|websearch|webReader|MCP|工具优先级/.test(adapted)) {
    adapted = replaceRequired(
      adapted,
      "**核心原则：MCP 联网工具优先，WebSearch/webReader 次之，CDP 最后。**",
      "**核心原则：只在 CDP 可用时研究；否则交回父会话。**",
      "core principle line",
    )
    adapted = replaceRequired(
      adapted,
      "MCP 联网工具指工具列表里由 MCP 服务器提供的搜索与网页抓取工具（名字通常以 `mcp__` 开头，含 search / fetch / scrape / extract），只用其中这两类；搜索结果只用来定位来源，正文要打开页面读到。",
      "Antigravity custom subagent 只通过 `run_command` 使用 CDP；不假定存在额外联网工具。",
      "MCP explainer line",
    )
    adapted = replaceRequired(
      adapted,
      /```\n1\. MCP 搜索 \+ 抓取[\s\S]*?```/,
      "```\n1. CDP (agent-browser) → Google 搜索 → 从 DOM 提取链接 → 导航到目标页 → 提取正文\n2. CDP 换引擎 → Bing 搜索（Google 不可达时，方法相同）\n```",
      "tool priority block",
    )
    adapted = replaceRequired(
      adapted,
      /### 第二步：MCP 联网工具搜索并抓取\n[\s\S]*?(?=### 第四步：CDP（兜底）)/,
      "",
      "MCP and WebSearch steps",
    )
    adapted = replaceRequired(
      adapted,
      /#### 全部途径都拿不到资料时\n[\s\S]*?(?=\n### 第五步：多源交叉与整理输出)/,
      "#### CDP 不可用时交回父会话\n\n返回 `status: \"failed\"`，在 `gaps` 中说明 CDP 不可用或页面提取失败，并给出建议检索词与候选来源类型。不要自行声称已调用联网兜底，也不要编造内容。\n",
      "failure protocol section",
    )
    adapted = replaceRequired(
      adapted,
      "### 第四步：CDP（兜底）",
      "### 第二步：CDP 搜索",
      "CDP step heading",
    )
    adapted = replaceRequired(
      adapted,
      "### 第五步：多源交叉与整理输出",
      "### 第三步：多源交叉与整理输出",
      "output step heading",
    )
    adapted = replaceRequired(
      adapted,
      '"search_engine": "mcp | websearch | google | bing"',
      '"search_engine": "google | bing"',
      "JSON search_engine enum",
    )
    if (/websearch|webreader|mcp/i.test(adapted)) {
      fail("story-researcher adaptation drift: leftover MCP/WebSearch/webReader reference in adapted body")
    }
  }

  const researchNote = name === "story-researcher"
    ? "- This custom agent must not assume MCP / WebSearch / webReader tools exist. Prefer CDP through `run_command`; if CDP is unavailable, return a structured research gap to the parent agent and never claim that web fallback ran.\n"
    : ""

  return `${adapted.trimEnd()}\n\n---\n\nAntigravity adaptation notes:\n` +
    `- Call this agent through \`invoke_subagent\` with \`TypeName: "${name}"\`, a concise \`Role\`, and \`Prompt\`; \`invoke_subagent\` runs asynchronously in the background, so deliver the final structured result or receipt back to the parent conversation via \`send_message\` (or final reply) when done.\n` +
    "- In Antigravity CLI (`agy` / `oneharness`), frontmatter tools `view_file`, `write_to_file`, and `replace_file_content` alias to runtime tool declarations `read_file`, `write_file`, and `edit_file` (with file path argument `Path`). If `find_by_name` or `grep_search` is not exposed in CLI mode, read concrete file paths passed by the parent agent via `read_file` (`view_file`) or use `run_command` only when declared in frontmatter `tools`.\n" +
    "- If the Antigravity runtime does not expose custom subagents, fall back to solo/direct execution and report the fallback.\n" +
    "- Stay within this agent's role boundary; return adjacent work to the parent agent.\n" +
    "- Use only `.agents/skills/story-setup/references/agent-references/`; if it is missing, report an incomplete deployment instead of probing other CLI roots.\n" +
    "- Antigravity tool names and frontmatter are authoritative; do not assume Claude-only fields exist.\n" +
    researchNote
}

function renderAgent(sourceFile) {
  const text = fs.readFileSync(sourceFile, "utf8")
  const { data, body } = parseFrontmatter(text, sourceFile)
  const name = data.name || path.basename(sourceFile, ".md")
  if (name !== path.basename(sourceFile, ".md") || !/^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(name)) {
    fail(`${sourceFile}: unsafe or mismatched agent name ${JSON.stringify(name)}`)
  }
  if (!data.description) fail(`${sourceFile}: missing description`)
  if (data.tools === undefined) fail(`${sourceFile}: tools: Antigravity requires an explicit tool list`)
  const sourceTools = parseCapabilityList(data.tools, "tools", sourceFile)
  const deniedTools = new Set(parseCapabilityList(data.disallowedTools, "disallowedTools", sourceFile))
  const effectiveSourceTools = sourceTools.filter((tool) => !deniedTools.has(tool))
  const tools = [...new Set(effectiveSourceTools.flatMap((tool) => TOOL_MAP.get(tool)))]
  if (!tools.length) fail(`${sourceFile}: no supported Antigravity tools mapped`)
  const sourceModel = String(data.model || "").toLowerCase()
  const model = sourceModel === "haiku" ? "flash" : "pro"
  const sourceSkills = parseInlineList(data.skills)
  const rawDescription = String(data.description)
  const description = name === "story-researcher" && /WebSearch|webReader/i.test(rawDescription)
    ? replaceRequired(
        rawDescription,
        /优先使用 MCP 联网工具（搜索 \+ 抓取网页），\n\s*其次 WebSearch\/webReader，最后才用 CDP \(agent-browser\)。/,
        "优先使用 CDP (agent-browser) 搜索并提取完整正文，CDP 不可用时返回缺口，由父会话联网检索。",
        "description MCP/WebSearch priority",
      )
    : rawDescription

  const frontmatter = [
    "---",
    `name: ${name}`,
    "description: |",
    ...description.split("\n").map((line) => `  ${line}`),
    "tools:",
    ...tools.map((tool) => `  - ${tool}`),
    "mainAgent: false",
    "subagent: true",
    `model: ${model}`,
    "commandExecutionPolicy: sandbox",
  ]
  if (sourceSkills.length) {
    frontmatter.push("skills:", ...sourceSkills.map((skill) => `  - skills/${skill}`))
  }
  frontmatter.push("---", "")
  return `${frontmatter.join("\n")}\n${adaptBody(body, name, tools)}`
}

function prepareManagedDirectory(target) {
  try {
    const info = fs.lstatSync(target)
    if (info.isSymbolicLink() || !info.isDirectory()) {
      fs.rmSync(target, { recursive: true, force: true })
    }
  } catch (error) {
    if (error?.code !== "ENOENT") throw error
  }
  fs.mkdirSync(target, { recursive: true })
}

function publish(rendered, destination) {
  if (fs.existsSync(destination) && fs.lstatSync(destination).isSymbolicLink()) {
    fail(`destination directory must not be a symlink: ${destination}`)
  }
  if (fs.existsSync(destination) && !fs.statSync(destination).isDirectory()) {
    fail(`destination must be a directory: ${destination}`)
  }
  fs.mkdirSync(path.dirname(destination), { recursive: true })
  const staging = fs.mkdtempSync(path.join(path.dirname(destination), `.${path.basename(destination)}.staging-`))
  const existed = fs.existsSync(destination)
  const replacement = `${destination}.replacement-${process.pid}`
  const backup = `${destination}.backup-${process.pid}`
  try {
    if (existed) {
      for (const entry of fs.readdirSync(destination)) {
        fs.cpSync(path.join(destination, entry), path.join(staging, entry), { recursive: true, force: true })
      }
    }
    for (const [relative, content] of rendered) {
      const name = relative.split(path.sep)[0]
      fs.rmSync(path.join(staging, `${name}.md`), { recursive: true, force: true })
      const agentDir = path.join(staging, name)
      prepareManagedDirectory(agentDir)
      const target = path.join(staging, relative)
      fs.rmSync(target, { recursive: true, force: true })
      fs.writeFileSync(target, content, "utf8")
    }
    fs.rmSync(replacement, { recursive: true, force: true })
    fs.rmSync(backup, { recursive: true, force: true })
    fs.renameSync(staging, replacement)
    if (existed) fs.renameSync(destination, backup)
    fs.renameSync(replacement, destination)
    fs.rmSync(backup, { recursive: true, force: true })
  } catch (error) {
    if (!fs.existsSync(destination) && fs.existsSync(backup)) fs.renameSync(backup, destination)
    throw error
  } finally {
    fs.rmSync(staging, { recursive: true, force: true })
    fs.rmSync(replacement, { recursive: true, force: true })
    fs.rmSync(backup, { recursive: true, force: true })
  }
}

function main() {
  const { source, dest } = parseArgs(process.argv.slice(2))
  if (!fs.existsSync(source) || !fs.statSync(source).isDirectory()) fail(`source directory missing: ${source}`)
  const sources = fs.readdirSync(source).filter((name) => name.endsWith(".md")).sort()
  if (!sources.length) fail(`source directory contains no Markdown agents: ${source}`)
  const rendered = new Map(sources.map((filename) => [
    path.join(path.basename(filename, ".md"), "agent.md"),
    renderAgent(path.join(source, filename)),
  ]))
  publish(rendered, dest)
  process.stdout.write(`Generated ${rendered.size} Antigravity agents in ${dest}\n`)
}

main()
