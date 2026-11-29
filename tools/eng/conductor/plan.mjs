// 派工计划（规格第 8 节）：纯函数，算出本轮派哪些任务给谁。
import { chooseAgent, classifyTask, placementOf, roleFor } from './routing.mjs'

const PRIORITY = { P0: 0, P1: 1, P2: 2 }
const prio = (t) => PRIORITY[t?.priority] ?? 2

export function planTick({
  ready = [],
  running = [],
  config,
  pools,
  nowMs,
  history = {},
  fanout = {},
  hostCaps = ['cloud'],
  hostFamilies,
  stopped = false,
} = {}) {
  if (stopped) return { dispatch: [], skipped: [], wakeAt: null }
  const dispatch = []
  const skipped = []
  const runningIds = new Set(running.map((r) => r.taskId))
  const perFamily = new Map()
  for (const r of running) perFamily.set(r.family, (perFamily.get(r.family) ?? 0) + 1)
  const familyCap = (f) => config?.pools?.[f]?.maxConcurrent ?? 1

  const candidates = []
  const seen = new Set()
  for (const t of ready) {
    if (runningIds.has(t.id) || seen.has(t.id)) continue
    seen.add(t.id)
    if (!hostCaps.includes(placementOf(t, config))) {
      skipped.push({ taskId: t.id, reason: 'placement', wakeAt: null })
      continue
    }
    candidates.push(t)
  }
  candidates.sort((a, b) => {
    const ra = classifyTask(a, config) === 'review' ? 0 : 1
    const rb = classifyTask(b, config) === 'review' ? 0 : 1
    if (ra !== rb) return ra - rb
    const fa = fanout[a.id] ?? 0
    const fb = fanout[b.id] ?? 0
    if (fa !== fb) return fb - fa
    if (prio(a) !== prio(b)) return prio(a) - prio(b)
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0
  })

  let slots = (config?.maxConcurrent ?? 1) - running.length
  for (const t of candidates) {
    if (slots <= 0) break
    const busy = new Set([...perFamily].filter(([f, n]) => n >= familyCap(f)).map(([f]) => f))
    const role = roleFor(t, config, history[t.id])
    const pick = chooseAgent({ task: t, role, config, pools, nowMs, history: history[t.id], hostFamilies, busyFamilies: busy })
    if (!pick.family) {
      skipped.push({ taskId: t.id, reason: pick.reason, wakeAt: pick.wakeAt ?? null })
      continue
    }
    dispatch.push({ taskId: t.id, role, family: pick.family, tier: pick.tier, model: pick.model })
    perFamily.set(pick.family, (perFamily.get(pick.family) ?? 0) + 1)
    slots -= 1
  }
  const wakes = skipped.map((s) => s.wakeAt).filter((w) => typeof w === 'number')
  return { dispatch, skipped, wakeAt: wakes.length ? Math.min(...wakes) : null }
}
