// 结果判定（规格第 4 节）
import { isQuotaText } from './pools.mjs'

const TAIL = 4000

export function classifyExit({ code, stdout = '', stderr = '', timedOut = false, stalled = false, result } = {}) {
  if (code === 0 && result?.status === 'done' && !timedOut && !stalled) return 'done'
  if (result?.status === 'quota') return 'quota'
  if (code !== 0) {
    const tail = `${String(stderr ?? '')}${String(stdout ?? '')}`.slice(-TAIL)
    if (isQuotaText(tail)) return 'quota'
  }
  if (timedOut) return 'timeout'
  if (stalled) return 'stalled'
  return 'error'
}

export function decideNext({ outcome, failures, maxRetries } = {}) {
  if (outcome === 'done') return { action: 'integrate' }
  if (outcome === 'quota') return { action: 'requeue', cooldown: true }
  if (failures <= maxRetries) return { action: 'retry', switchModel: failures >= 2 }
  return { action: 'fail', blocker: true }
}
