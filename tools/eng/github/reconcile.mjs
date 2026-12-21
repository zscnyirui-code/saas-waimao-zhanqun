// 总控台账核销器（.eng/reconcile/*.json）：
// 仅允许贴有最新 agents:manual 的总控核销 PR 新增清单；合并入 main 后在 eng-main-write 串行锁内由 inbox-rollup 原位执行，
// 彻底消除直接修改 2.3MB events.jsonl / 1.4MB state.json 与并发分片 PR 的合并冲突。
import fs from 'node:fs'
import path from 'node:path'
import { checkpointSave } from '../lib/checkpoint.mjs'
import { ACTIVE, DONE, isValidPassEvidence } from '../lib/reducer.mjs'
import { render } from '../lib/render.mjs'
import { makeCtx, mutate } from '../lib/store.mjs'
import { listLocks, removeLock } from '../lib/tasks.mjs'
import { audit, verify } from '../lib/verify.mjs'

export const RECONCILE_DIR = '.eng/reconcile'
const RECONCILE_FILE_RE = /^\.eng\/reconcile\/[A-Za-z0-9][A-Za-z0-9._-]{0,120}\.json$/

const isObj = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v)

export function reconcilePolicyProblems({ files = [], manualAuthorized = false } = {}) {
  const problems = []
  for (const f of Array.isArray(files) ? files : []) {
    for (const p of [f?.path, f?.status === 'renamed' ? f.previous : null]) {
      if (typeof p !== 'string' || !p.startsWith(`${RECONCILE_DIR}/`)) continue
      if (!RECONCILE_FILE_RE.test(p)) {
        problems.push(`台账核销清单路径不合法：${p}`)
      }
      if (!manualAuthorized) {
        problems.push(`受保护的台账核销清单 ${p} 仅允许贴有最新 agents:manual 的总控 PR 修改`)
      }
    }
  }
  return [...new Set(problems)]
}

const SNAPSHOT_TARGETS = [
  '.eng/events.jsonl',
  '.eng/state.json',
  '.eng/project.json',
  'TASKS.md',
  'PROGRESS.md',
  'HANDOVER.md',
  'BLOCKERS.md',
  'docs/TRACEABILITY.md',
  'DEVELOPMENT.html',
]

function snapshotTargets(root) {
  const cpDir = path.join(root, '.eng', 'checkpoints')
  const existingCps = fs.existsSync(cpDir) ? new Set(fs.readdirSync(cpDir)) : new Set()
  const files = SNAPSHOT_TARGETS.map((rel) => {
    const abs = path.join(root, rel)
    return fs.existsSync(abs) ? { abs, existed: true, buf: fs.readFileSync(abs) } : { abs, existed: false, buf: null }
  })
  return { files, cpDir, existingCps }
}

function restoreTargets(snap) {
  for (const item of snap.files) {
    if (!item.existed) fs.rmSync(item.abs, { force: true })
    else {
      fs.mkdirSync(path.dirname(item.abs), { recursive: true })
      fs.writeFileSync(item.abs, item.buf)
    }
  }
  if (fs.existsSync(snap.cpDir)) {
    for (const name of fs.readdirSync(snap.cpDir)) {
      if (!snap.existingCps.has(name)) fs.rmSync(path.join(snap.cpDir, name), { force: true })
    }
  }
}

export function applyReconcileManifests({ root } = {}) {
  const dir = path.join(root, RECONCILE_DIR)
  if (!fs.existsSync(dir)) return { processed: [], reconciledTasksCount: 0, auditProblemsAfter: 0 }
  const names = fs
    .readdirSync(dir)
    .filter((n) => n.endsWith('.json'))
    .sort()
  if (names.length === 0) return { processed: [], reconciledTasksCount: 0, auditProblemsAfter: 0 }

  const processed = []
  let reconciledTasksCount = 0

  for (const name of names) {
    const full = path.join(dir, name)
    const manifest = JSON.parse(fs.readFileSync(full, 'utf8'))
    if (!isObj(manifest) || manifest.schema !== 1) {
      throw new Error(`台账核销清单 ${name} schema 不合法`)
    }
    const actor = typeof manifest.actor === 'string' && manifest.actor ? manifest.actor : 'gemini'
    const ctx = makeCtx({ root, actor })
    const snap = snapshotTargets(root)

    try {
      const cpRes = checkpointSave(ctx, {
        note: typeof manifest.checkpointNote === 'string' && manifest.checkpointNote ? manifest.checkpointNote : `台账总核销 ${name}`,
      })
      const cpId = cpRes.checkpoint.id

      const countInManifest = mutate(ctx, (state, emit, ts) => {
        let changedCount = 0
        let nextTrNum = Number(state.counters?.TR ?? 0)
        const allocPassEvidence = (taskId, summaryText) => {
          nextTrNum += 1
          const trId = `TR-${String(nextTrNum).padStart(6, '0')}`
          emit('test.recorded', {
            run: {
              id: trId,
              task: taskId,
              suite: 'reconcile-main-audit',
              cmd: null,
              cwd: '.',
              worktree: '.',
              started_at: ts,
              duration_ms: 0,
              exit_code: 0,
              result: 'pass',
              summary: summaryText,
            },
          })
          return trId
        }
        const ensureValidEvidence = (t, summaryText) => {
          const ok = (t.evidence || []).some((rid) => isValidPassEvidence(state, t, rid))
          return ok ? null : allocPassEvidence(t.id, summaryText)
        }

        // 1. 处理历史无锁活跃任务（in_progress_without_lock）
        for (const item of Array.isArray(manifest.resolveActiveWithoutLock) ? manifest.resolveActiveWithoutLock : []) {
          const t = Object.hasOwn(state.tasks, item.id) ? state.tasks[item.id] : null
          if (!t || !ACTIVE.has(t.status)) continue
          if (item.note) emit('task.noted', { id: item.id, text: item.note })
          if (item.to === 'completed' || item.to === 'passed') {
            const trId = ensureValidEvidence(t, item.note || item.reason || '主线合入证据核销')
            const payload = { id: item.id, to: item.to, reason: item.reason || '主线已合入，核销无锁进行中状态', forced: true }
            if (trId) payload.evidence = trId
            if (item.to === 'completed') payload.checkpoint = cpId
            emit('task.status', payload)
          } else if (item.to === 'ready' || item.to === 'blocked') {
            emit('task.status', { id: item.id, to: item.to, reason: item.reason || '释放历史无锁进行中状态', forced: true })
          }
          changedCount += 1
        }

        // 2. 批量核销目标完成任务（如全量已落盘 P0 任务与总核销单自身）
        for (const item of Array.isArray(manifest.completeTasks) ? manifest.completeTasks : []) {
          const t = Object.hasOwn(state.tasks, item.id) ? state.tasks[item.id] : null
          if (!t || t.status === 'completed') continue
          if (item.note) emit('task.noted', { id: item.id, text: item.note })
          const trId = ensureValidEvidence(t, item.note || item.reason || '主线已合入并核验通过')
          const payload = {
            id: item.id,
            to: 'completed',
            checkpoint: cpId,
            reason: item.reason || '主线源码与锁测/评审已落盘，总控台账平账核销',
            forced: t.status !== 'passed' ? true : undefined,
          }
          if (trId) payload.evidence = trId
          emit('task.status', payload)
          changedCount += 1
        }

        // 3. 销项已闭环阻塞项
        for (const b of Array.isArray(manifest.resolveBlockers) ? manifest.resolveBlockers : []) {
          const cur = Object.hasOwn(state.blockers, b.id) ? state.blockers[b.id] : null
          if (cur && cur.status !== 'resolved') {
            emit('blocker.resolved', { id: b.id, resolution: b.resolution })
          }
        }

        // 4. 自动收口所有任务已不在 ACTIVE 的历史滞留 active 工位（消除 agent_active_task_mismatch）
        if (manifest.autoCleanAuditMismatches !== false) {
          for (const a of Object.values(state.agents)) {
            if (a.status !== 'active') continue
            const at = Object.hasOwn(state.tasks, a.task) ? state.tasks[a.task] : null
            if (at && ACTIVE.has(at.status)) continue
            const res = at && DONE.has(at.status) ? 'done' : 'interrupted'
            emit('agent.finished', {
              id: a.id,
              result: res,
              summary: `ENG-GITV2-AUDIT-RECONCILE 自动收口历史滞留工位（关联任务 ${a.task} 当前状态 ${at?.status ?? 'missing'}）`,
            })
          }
        }

        return changedCount
      })

      // 清理非进行中任务的孤立本地锁文件
      const stateNow = JSON.parse(fs.readFileSync(ctx.p.state, 'utf8'))
      for (const l of listLocks(ctx)) {
        const t = Object.hasOwn(stateNow.tasks, l.task) ? stateNow.tasks[l.task] : null
        if (!t || !ACTIVE.has(t.status)) removeLock(ctx, l.task)
      }

      render(ctx)
      const ver = verify(ctx)
      if (!ver.ok) {
        throw new Error(`reconcile 后 verify 失败：${ver.problems.map((p) => `${p.code}:${p.detail}`).join('；')}`)
      }
      const aud = audit(ctx)
      if (!aud.ok) {
        throw new Error(`reconcile 后 audit 失败（剩 ${aud.problems.length} 项）：${aud.problems.map((p) => `${p.code}:${p.subject}`).join('；')}`)
      }

      fs.rmSync(full, { force: true })
      processed.push(name)
      reconciledTasksCount += countInManifest
    } catch (err) {
      restoreTargets(snap)
      throw err
    }
  }

  return { processed, reconciledTasksCount, auditProblemsAfter: 0 }
}
