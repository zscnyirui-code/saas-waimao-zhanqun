// 多人多账号（规格第 14 节）的纯函数：账号档位、看板内容、总控如何处理各工位的租约。
import { clone } from './config.mjs'

/**
 * 按账号档位收紧本工位的配置：每个家族的并发与可用档位，工位总并发。
 * 档位定义在 config.planProfiles；未知档位原样返回（并带 warning）。
 */
export function applyPlanProfile(config, plan) {
  const out = clone(config)
  if (!plan) return out
  const profile = config?.planProfiles?.[plan]
  if (!profile) return { ...out, warning: `未知的账号档位：${plan}` }
  if (Number.isInteger(profile.maxConcurrent)) out.maxConcurrent = Math.min(out.maxConcurrent ?? profile.maxConcurrent, profile.maxConcurrent)
  for (const [family, p] of Object.entries(profile.pools ?? {})) {
    const pool = out.pools?.[family]
    if (!pool) continue
    if (Number.isInteger(p.maxConcurrent)) pool.maxConcurrent = p.maxConcurrent
    if (Array.isArray(p.tiers)) {
      for (const tier of Object.keys(pool.models ?? {})) if (!p.tiers.includes(tier)) delete pool.models[tier]
    }
  }
  return out
}

export function boardPayload({ ready = [], history = {}, fanout = {}, target, targetSha, nowMs } = {}) {
  const ids = new Set(ready.map((t) => t.id))
  return {
    generatedAt: nowMs,
    target,
    targetSha,
    ready: ready.map((t) => ({ id: t.id, title: t.title, kind: t.kind, priority: t.priority, accept: t.accept, status: t.status })),
    history: Object.fromEntries(Object.entries(history).filter(([id]) => ids.has(id))),
    fanout: Object.fromEntries(Object.entries(fanout).filter(([id]) => ids.has(id))),
  }
}

/**
 * 总控对每个租约该做什么：
 *   integrate（done）、failed、quota、expire（running 但过期）、track（running 且活着）。
 * done/failed/quota 是工位交回的结果，不因过期作废。
 */
export function leaseActions(leases = [], nowMs) {
  return leases.map((l) => {
    const expired = (l.renewedAt ?? 0) + (l.ttlMs ?? 0) < nowMs
    let action
    if (l.state === 'done') action = 'integrate'
    else if (l.state === 'failed') action = 'failed'
    else if (l.state === 'quota') action = 'quota'
    else action = expired ? 'expire' : 'track'
    return { task: l.task, holder: l.holder, action, lease: l }
  })
}

/** 在线工位：心跳在 ttlMs 以内 */
export function liveWorkers(workers = [], nowMs, ttlMs) {
  return workers.filter((w) => (w.renewedAt ?? 0) + ttlMs >= nowMs)
}

/** 看板过滤：工位不派别的工位已经持有租约的任务 */
export function excludeLeased(ready = [], leases = []) {
  const held = new Set(leases.map((l) => l.task))
  return ready.filter((t) => !held.has(t.id))
}
