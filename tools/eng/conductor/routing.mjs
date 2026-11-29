// 任务路由（规格第 2 节）：按类别和角色从候选表里选家族与型号，硬规则不受配置影响。
import { isAvailable } from './pools.mjs'

const startsWith = (id, p) => typeof id === 'string' && id.startsWith(p)
const has = (list, id) => Array.isArray(list) && list.includes(id)

export function classifyTask(task, config) {
  const id = task?.id
  const cats = config?.categories ?? {}
  if (task?.kind === 'review' || startsWith(id, 'XR-')) return 'review'
  if (has(cats.security, id)) return 'security'
  if (has(cats.frontend, id)) return 'frontend'
  if (startsWith(id, 'CH-')) return 'e2e'
  if (task?.kind === 'infra' || startsWith(id, 'ENG-') || startsWith(id, 'M-J')) return 'infra'
  if (has(cats.lowrisk, id)) return 'lowrisk'
  return 'backend'
}

export function placementOf(task, config) {
  const p = config?.placement ?? {}
  return Object.hasOwn(p, task?.id) ? p[task.id] : 'cloud'
}

export function implementerOfReview(task) {
  const m = /实现\s*([a-z]+)/.exec(String(task?.title ?? ''))
  return m ? m[1] : null
}

export function roleFor(task, config, history) {
  if (classifyTask(task, config) === 'review') return 'review'
  return history?.testsLocked ? 'implement' : 'test'
}

function parseCandidate(entry) {
  const s = String(entry ?? '')
  const i = s.indexOf(':')
  if (i <= 0) return null
  return { family: s.slice(0, i), tier: s.slice(i + 1) }
}

/**
 * 选派工位。返回 { family, tier, model }，或 { family: null, reason: 'cooling'|'no_eligible', wakeAt }。
 * 额外的 busyFamilies（可选）：本轮已满额的家族，按“不可用”处理（planTick 用）。
 */
export function chooseAgent({ task, role, config, pools, nowMs, history, hostFamilies, busyFamilies } = {}) {
  const category = classifyTask(task, config)
  const effRole = category === 'review' ? 'review' : role
  const candidates = config?.roles?.[category]?.[effRole] ?? []
  const state = pools ?? { pools: {} }

  // 硬规则要排除的家族（H1–H4）
  const excluded = new Set()
  if (effRole === 'review') {
    excluded.add('deepseek')
    const impl = history?.implementer ?? implementerOfReview(task)
    if (impl) excluded.add(impl)
  }
  // H2/H3：测试作者与实现者不同家。config.rules.sameFamilyTestImpl 为真时（J2-03 允许同家族的独立 Agent），
  // 放宽为“不同档位的型号”：只排除同家族同档位。评审（H1）永不放宽。
  const relax = config?.rules?.sameFamilyTestImpl === true
  const excludedExact = new Set()
  const other = effRole === 'implement' ? history?.testAuthor : effRole === 'test' ? history?.implementer : null
  if (other) {
    if (relax) excludedExact.add(`${other}:${effRole === 'implement' ? history?.testTier : history?.implementerTier}`)
    else excluded.add(other)
  }
  if (category === 'security') excluded.add('deepseek')
  // 重试换模型：历史里记下的失败家族本轮不再选（扩展字段，可缺省）
  for (const f of history?.avoidFamilies ?? []) excluded.add(f)

  let coolingWake = null
  for (const entry of candidates) {
    const c = parseCandidate(entry)
    if (!c) continue
    const { family, tier } = c
    if (excluded.has(family)) continue
    if (excludedExact.has(`${family}:${tier}`)) continue
    const poolCfg = config?.pools?.[family]
    if (!poolCfg || poolCfg.enabled === false) continue
    if (family === 'deepseek' && config?.approvals?.deepseek !== true) continue
    if (Array.isArray(hostFamilies) && !hostFamilies.includes(family)) continue
    if (busyFamilies && busyFamilies.has?.(family)) continue
    const model = poolCfg.models?.[tier]
    if (!model) continue
    if (!isAvailable(state, family, nowMs, config)) {
      const until = state.pools?.[family]?.cooldownUntil
      // 只因冷却而不可用（未超预算）时记下最早的重置时间
      if (typeof until === 'number' && until > nowMs && isAvailable(stripCooldown(state, family), family, nowMs, config)) {
        coolingWake = coolingWake === null ? until : Math.min(coolingWake, until)
      }
      continue
    }
    return { family, tier, model }
  }
  if (coolingWake !== null) return { family: null, reason: 'cooling', wakeAt: coolingWake }
  return { family: null, reason: 'no_eligible', wakeAt: null }
}

function stripCooldown(state, family) {
  const pools = { ...(state.pools ?? {}) }
  const { cooldownUntil, ...rest } = pools[family] ?? {}
  pools[family] = rest
  return { ...state, pools }
}
