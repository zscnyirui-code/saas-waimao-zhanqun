// 从 .eng/state.json 生成给会话注入的工程状态摘要：进行中、已中断、就绪、最近完成、最新检查点（ENG-11）。
// Claude 侧的 handoff-context.mjs 与 Gemini 侧的 agy-relay.mjs 共用这一份，任一模型都能看到全部 Agent 的最新进度，
// 不再取决于最后是谁写了 HANDOVER.md 的顶部区段。只读、不抛异常：状态文件缺失或损坏时返回空串。
import fs from 'node:fs'
import path from 'node:path'

const MAX_CHARS = 1000
const ACTIVE = ['in_progress', 'under_review', 'testing']
const DONE = ['completed', 'passed']

const holderOf = (t) => (typeof t.claimed_by === 'string' && t.claimed_by) || (typeof t.last_claimed_by === 'string' && t.last_claimed_by) || ''
const doneAt = (t) => (typeof t.completed_at === 'string' && t.completed_at) || (typeof t.passed_at === 'string' && t.passed_at) || ''

export function stateSummary(root) {
  let state
  try {
    state = JSON.parse(fs.readFileSync(path.join(root, '.eng', 'state.json'), 'utf8'))
  } catch {
    return ''
  }
  if (!state || typeof state !== 'object') return ''
  const tasks = Object.values(state.tasks && typeof state.tasks === 'object' ? state.tasks : {}).filter(
    (t) => t && typeof t === 'object' && typeof t.id === 'string',
  )
  const pick = (statuses) => tasks.filter((t) => statuses.includes(t.status)).sort((a, b) => a.id.localeCompare(b.id))
  const lines = []

  const active = pick(ACTIVE)
  if (active.length) lines.push(`进行中：${active.map((t) => (holderOf(t) ? `${t.id} ←${holderOf(t)}` : t.id)).join('；')}`)

  const interrupted = pick(['interrupted'])
  if (interrupted.length) lines.push(`已中断：${interrupted.map((t) => t.id).join('、')}`)

  const ready = pick(['ready'])
  if (ready.length)
    lines.push(
      `就绪：${ready
        .slice(0, 5)
        .map((t) => t.id)
        .join('、')}${ready.length > 5 ? ` 等 ${ready.length - 5} 个` : ''}`,
    )

  const done = tasks
    .filter((t) => DONE.includes(t.status))
    .sort((a, b) => doneAt(b).localeCompare(doneAt(a)))
    .slice(0, 6)
  if (done.length) {
    const item = (t) => {
      const who = typeof t.last_claimed_by === 'string' && t.last_claimed_by ? ` ←${t.last_claimed_by}` : ''
      return `${t.id}（${doneAt(t).slice(0, 10)}${who}）`
    }
    lines.push(`最近完成：${done.map(item).join('、')}`)
  }

  const cps = Object.values(state.checkpoints && typeof state.checkpoints === 'object' ? state.checkpoints : {}).filter(
    (c) => c && typeof c.saved_at === 'string',
  )
  if (cps.length) {
    const last = cps.reduce((a, b) => (b.saved_at > a.saved_at ? b : a))
    const note = String(last.note ?? '')
      .replace(/\s*[\r\n]+\s*/g, ' ')
      .trim()
    lines.push(`最新检查点：${last.id} ${last.saved_at.slice(0, 16)} ${note.length > 40 ? `${note.slice(0, 40)}…` : note}`.trimEnd())
  }

  const out = lines.join('\n')
  return out.length > MAX_CHARS ? `${out.slice(0, MAX_CHARS - 1)}…` : out
}
