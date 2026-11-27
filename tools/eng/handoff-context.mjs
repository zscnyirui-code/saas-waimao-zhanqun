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
