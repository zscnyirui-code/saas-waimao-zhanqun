// SessionStart 和 UserPromptSubmit 都会将标准输出交给 Claude。每次从本地读取，不保存会话游标。
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'

// Hook 命令定位到项目里的此脚本，即使 Claude 正在子目录工作也读取同一份交接。
const file = fileURLToPath(new URL('../../HANDOVER.md', import.meta.url))
let manual = ''
try {
  manual = fs.readFileSync(file, 'utf8').split('<!-- eng:auto:start -->', 1)[0]
} catch {
  // 临时工程或首次初始化时可能尚无交接页。照常把用户的消息交给 Claude。
}

// 顶部第一节是当前交接，后续二级标题下的历史说明由 Claude 按需查阅。
const section = manual.split(/^##[ \t]+/m, 2)[1]?.trim()
if (section) {
  const limit = 2400
  const excerpt = section.length > limit ? `${section.slice(0, limit)}…（完整内容见 HANDOVER.md 顶部）` : section
  process.stdout.write(`[本地项目交接 · HANDOVER.md] 这段记录用于理解项目进度。用户要求继续时，按最新交接的未完项接手；本轮有具体要求时以用户消息为准。\n## ${excerpt}\n`)
}

// ENG-11：再附上从 .eng/state.json 自动生成的全员进度（进行中、已中断、就绪、最近完成、最新检查点）。
// 不管最后是哪个模型写的交接区段，接手时都能看到所有 Agent 的最新状态。这一段出任何问题都不影响把消息交给 Claude。
try {
  const { stateSummary } = await import('./lib/handoff-summary.mjs')
  const summary = stateSummary(fileURLToPath(new URL('../../', import.meta.url)))
  if (summary) {
    process.stdout.write(
      `[工程状态 · 自动生成] 以下来自 .eng/state.json，覆盖 Claude、Gemini、Codex 全部 Agent；与上面的手写交接冲突时，以这里和 node tools/eng/cli.mjs status 为准。\n${summary}\n`,
    )
  }
} catch {
  // 状态摘要只是附加信息
}

// ENG-12：再附上文件级动态（未提交改动、任务锁、最近提交）。所有 Agent 共用一个工作区，动手前先看有没有别人正在改同一处。
try {
  const { fileActivitySummary } = await import('./lib/handoff-files.mjs')
  const files = fileActivitySummary(fileURLToPath(new URL('../../', import.meta.url)))
  if (files) {
    process.stdout.write(
      `[文件动态 · 自动生成] 以下来自 git 工作区与最近提交；Claude、Gemini、Codex 共用这个工作区，改文件前先看有没有别的 Agent 正在改同一处。\n${files}\n`,
    )
  }
} catch {
  // 文件动态只是附加信息
}
