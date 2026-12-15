import fs from 'node:fs'
import path from 'node:path'

export const DIRECTIVE_REL_PATH = 'docs/engineering/agents/launch-directive.json'

const isObj = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v)

/**
 * 读取仓库内由 Git 同步下发的最新作战令（docs/engineering/agents/launch-directive.json）。
 * 文件不存在或结构非法时返回 null（失败安全，不阻断任何既有 CLI 命令与隔离测试）。
 */
export function loadLaunchDirective(root) {
  if (typeof root !== 'string' || !root) return null
  const filePath = path.join(root, DIRECTIVE_REL_PATH)
  if (!fs.existsSync(filePath)) return null
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'))
    if (!isObj(parsed) || typeof parsed.version !== 'string' || !parsed.version.trim()) return null
    if (!isObj(parsed.roles)) return null
    return parsed
  } catch {
    return null
  }
}

/**
 * 根据 --agent、--actor 与当前 Git 分支名识别工位角色：agy1 | agy2 | swarm | dot | general。
 */
export function detectWorkerRole({ agent = '', actor = '', branch = '' } = {}) {
  const tokens = [agent, actor, branch]
    .map((v) => String(v ?? '').toLowerCase())
    .filter(Boolean)
    .join(' ')
  if (!tokens) return 'general'
  const agyExpanded = /(?:\b|[/:_-])agy([2-9]|[1-9]\d+)(?:\b|[-_])/.exec(tokens)
  if (agyExpanded) return `agy${agyExpanded[1]}`
  if (/\bagy1?\b|\/agy1?[-_]|[:/-]agy1?\b/.test(tokens)) return 'agy1'
  if (/\bswarm\d*\b|\/swarm\d*[-_]|[:/-]swarm\d*/.test(tokens)) return 'swarm'
  if (/\bdot[1-5]\b|\/dot[1-5][-_]|[:/-]dot[1-5]\b|\bcodex\b/.test(tokens)) return 'dot'
  if (/(?:^|\s)claude\/|\bclaude(?:[-_](?!0zpn2c)|\b)/.test(tokens)) return 'claude'
  return 'general'
}

function isHighDifficultyRole(role) {
  return role === 'swarm' || role === 'claude' || /^agy\d+$/.test(String(role ?? ''))
}

function roleWhitelist(directive, role) {
  const list = Array.isArray(directive?.launch_p0_whitelist) ? directive.launch_p0_whitelist : []
  if (isHighDifficultyRole(role)) {
    const owned = list.filter((item) => isObj(item) && (item.owner === role || item.owner === 'both' || (/^agy\d+$/.test(role) && item.owner === 'agy1')))
    if (owned.length > 0) return owned
  }
  return list.filter((item) => isObj(item) && typeof item.id === 'string')
}

/**
 * 渲染工位专属的 Git 自动下发作战令横幅（用于 next / status / recover / task claim）。
 */
export function formatDirectiveBanner(directive, { role = 'general', compact = false } = {}) {
  if (!isObj(directive)) return ''
  const roleCfg = isObj(directive.roles?.[role]) ? directive.roles[role] : isObj(directive.roles?.general) ? directive.roles.general : null
  const lines = [
    `【总控作战令 ${directive.version}（Git 自动下发，请立即按此执行）】`,
    `优先级铁律：${directive.priority_rule ?? '优先上线跑通：严格按 P0 > P1 > P2 执行'}`,
  ]
  if (roleCfg) {
    if (roleCfg.label || roleCfg.model_mode) {
      lines.push(`当前工位：${roleCfg.label ?? role}（模式：${roleCfg.model_mode ?? '默认'}）`)
    }
    const inst = Array.isArray(roleCfg.instructions) ? roleCfg.instructions : []
    for (const item of compact ? inst.slice(0, 2) : inst) {
      lines.push(`- ${item}`)
    }
    if (roleCfg.brief) lines.push(`- 必读手册：${roleCfg.brief}`)
  }
  const whitelist = roleWhitelist(directive, role)
  if (whitelist.length > 0 && !compact) {
    lines.push('当前上线 P0 必杀白名单（按顺序优先认领）：')
    for (const w of whitelist) {
      lines.push(`  · ${w.id} [${w.owner ?? 'all'}] ${w.title ?? ''}`)
    }
  }
  return lines.join('\n')
}

/**
 * 在 task claim 时检查高难主力（agy1 / agy2 / swarm）是否偏离了 P0 上线主线，返回非阻断纠偏提示。
 */
export function evaluateClaimPriorityNotice(directive, { role = 'general', task = null, openP0Tasks = [] } = {}) {
  if (!isObj(directive) || !isObj(task)) return { warn: false, text: '' }
  if (!isHighDifficultyRole(role)) return { warn: false, text: '' }
  const prio = String(task.priority ?? 'P2').toUpperCase()
  if (prio === 'P0') return { warn: false, text: '' }

  const whitelist = roleWhitelist(directive, role)
  const whitelistIds = new Set(whitelist.map((w) => w.id))
  const openIds = (Array.isArray(openP0Tasks) ? openP0Tasks : [])
    .filter((t) => isObj(t) && t.priority === 'P0' && ['ready', 'interrupted', 'failed'].includes(t.status))
    .map((t) => t.id)
  const preferredOpen = openIds.filter((id) => whitelistIds.has(id))
  const candidates = preferredOpen.length > 0 ? preferredOpen : openIds
  if (candidates.length === 0) return { warn: false, text: '' }

  const isLow = prio === 'P2' || prio === 'P3'
  const text = [
    `⚠ [P0 优先级纠偏] 你当前识别为高难主力（${role}），刚领取的是 ${prio} 任务 ${task.id}${isLow ? '（低难度/边角级）' : ''}，但上线 P0 尚未清零！`,
    `请优先执行 task release ${task.id} --to ready 并立即改领本工位 P0 白名单任务：${candidates.slice(0, 5).join('、')}`,
  ].join('\n')
  return { warn: true, text, candidates: candidates.slice(0, 5) }
}

export function directiveSummaryData(directive, role) {
  if (!isObj(directive)) return null
  const roleCfg = isObj(directive.roles?.[role]) ? directive.roles[role] : directive.roles?.general
  return {
    version: directive.version,
    effective_at: directive.effective_at ?? null,
    role,
    model_mode: roleCfg?.model_mode ?? null,
    brief: roleCfg?.brief ?? null,
    priority_rule: directive.priority_rule ?? null,
    whitelist: roleWhitelist(directive, role).map((w) => w.id),
  }
}

const DONE_TASK_STATUSES = new Set(['completed', 'passed'])

/**
 * agents-policy 硬门禁（纯函数）：
 * 当本工位（agy1 / agy2 / swarm）的上线 P0 白名单仍有未完成任务时，直接拦截其提交的 P2/P3 低难度 PR，
 * 并在拦截原因中附带最新作战令（要求 agy1 切换 carbon 蜂群模式、给出待清零的 P0 白名单 ID）。
 * dot1-dot5、XR-*、P0/P1、有效 agents:manual 特批以及白名单清零后一律放行。
 */
export function evaluatePolicyPriorityGate({ directive, headRef = '', taskIds = [], stateTasks = null, manualBy = null, owners = [] } = {}) {
  if (!isObj(directive) || !isObj(stateTasks)) return []
  if (typeof manualBy === 'string' && Array.isArray(owners) && owners.includes(manualBy)) return []
  const role = detectWorkerRole({ branch: headRef })
  if (!isHighDifficultyRole(role)) return []

  const whitelist = roleWhitelist(directive, role)
  const openP0Ids = whitelist
    .map((w) => w.id)
    .filter((id) => {
      if (!Object.hasOwn(stateTasks, id)) return false
      const st = String(stateTasks[id]?.status ?? '')
      return !DONE_TASK_STATUSES.has(st)
    })
  if (openP0Ids.length === 0) return []

  const roleCfg = isObj(directive.roles?.[role]) ? directive.roles[role] : null
  const briefHint = roleCfg?.brief ? `，详见 ${roleCfg.brief}` : ''
  const modeHint =
    role === 'agy1' ? '请立即切换为 carbon 模型并启动蜂群模式' : role === 'agy2' ? '请聚焦 P0/P1 全站 UI 前端与浏览器视觉验收' : '请保持 carbon 蜂群模式'
  const problems = []
  for (const id of Array.isArray(taskIds) ? taskIds : []) {
    if (typeof id !== 'string' || !id || id.startsWith('XR-')) continue
    const task = Object.hasOwn(stateTasks, id) ? stateTasks[id] : null
    if (!isObj(task)) continue
    const prio = String(task.priority ?? 'P2').toUpperCase()
    if (prio === 'P2' || prio === 'P3') {
      problems.push(
        `[P0 硬门禁] ${role} 为高难主力，当前上线 P0 白名单尚未清零（待办：${openP0Ids.join('、')}），禁止提交 ${prio} 低难度任务 ${id}；${modeHint}${briefHint}`,
      )
    }
  }
  return problems
}
