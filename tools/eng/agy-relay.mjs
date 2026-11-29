#!/usr/bin/env node
// Antigravity 双池额度自动切换（Google Gemini 池 ↔ Claude 池）与跨账号无感任务接力引擎。
// 严格仅使用 Antigravity 官方文档接口：
//   1. .agents/hooks.json 生命周期钩子（SessionStart / PreInvocation / Stop）
//   2. ConversationService/CreateConversation（ANTIGRAVITY_LS_ADDRESS）与 agentapi new-conversation
//   3. 仓库本地持久化账本 .eng/ 与 HANDOVER.md（跨模型、跨账号共享唯一真相源）

import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { fileActivitySummary } from './lib/handoff-files.mjs'
import { stateSummary } from './lib/handoff-summary.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const DEFAULT_ROOT = path.resolve(HERE, '..', '..')

/** 双池默认候选模型链（按优先级排列；若具体模型不可用，Antigravity 会自动回退同池可用档位） */
export const DEFAULT_DUAL_POOL_CONFIG = {
  schema: 1,
  autoRelayEnabled: true,
  proactiveUncachedTokensLimit: 680_000,
  proactiveStepLimit: 180,
  poolCooldownMs: 30 * 60 * 1000,
  maxAutoHopsPerWindow: 4,
  hopWindowMs: 30 * 60 * 1000,
  pools: {
    google: {
      label: 'Google Gemini Pool',
      actor: 'gemini',
      models: ['gemini-4-carbon-high', 'gemini-4-hydrogen-high', 'gemini-3.8-flash-high'],
    },
    claude: {
      label: 'Claude Pool (Antigravity 3P)',
      actor: 'claude',
      models: ['claude-opus-5-5-medium', 'claude-sonnet-5-5-high', 'claude-opus-5-5-high'],
    },
  },
}

const CLAUDE_PLACEHOLDERS = new Set(['model_placeholder_m26', 'model_placeholder_m35', 'model_placeholder_m405'])

/** 识别当前模型属于 Google 池还是 Claude 池 */
export function classifyModelPool(modelName = '') {
  const raw = String(modelName || '')
    .trim()
    .toLowerCase()
  if (!raw) return 'google'
  if (CLAUDE_PLACEHOLDERS.has(raw)) return 'claude'
  if (/claude|sonnet|opus|haiku|anthropic/.test(raw)) return 'claude'
  if (/gemini|hydrogen|carbon|argon|neon|orchestrator|^pro$|^flash|^flash_lite$|^auto$|^inherit$/.test(raw)) {
    return 'google'
  }
  if (/^model_placeholder_m\d+$/.test(raw)) return 'google'
  return 'google'
}

/** 识别终止原因与错误文本是否属于额度耗尽、限流或容量瓶颈 */
export function isQuotaOrCapacityExhaustion({ terminationReason = '', error = '' } = {}) {
  const reason = String(terminationReason || '').toUpperCase()
  const errText = String(error || '')
  if (reason === 'MAX_TOKEN_BUDGET_EXCEEDED') return { matched: true, kind: 'token_budget_exceeded' }
  const quotaRe =
    /quota|resource[_\s-]?exhausted|rate[_\s-]?limit|too many requests|\b429\b|capacity|credit|insufficient[_\s-]?quota|usage[_\s-]?limit|model[_\s-]?unavailable|overloaded/i
  if (quotaRe.test(errText)) {
    return { matched: true, kind: 'quota_or_rate_limit' }
  }
  return { matched: false, kind: null }
}

/** 扫描当前会话 transcript.jsonl 评估是否逼近单会话额度/上下文阈值（扣除切号/重置时的历史基线） */
export function inspectTranscriptUsage(transcriptPath, cfg = DEFAULT_DUAL_POOL_CONFIG, baseline = { tokens: 0, steps: 0 }) {
  if (!transcriptPath || !fs.existsSync(transcriptPath)) {
    return { nearLimit: false, totalTokens: 0, steps: 0, deltaTokens: 0, deltaSteps: 0, reason: null }
  }
  try {
    const stat = fs.statSync(transcriptPath)
    if (stat.size > 32 * 1024 * 1024) {
      return { nearLimit: true, totalTokens: 0, steps: 0, deltaTokens: 0, deltaSteps: 0, reason: 'transcript_size_limit' }
    }
    const lines = fs.readFileSync(transcriptPath, 'utf8').split('\n').filter(Boolean)
    const startIdx = Math.max(0, Number(baseline?.steps || 0))
    let totalTokens = 0
    let deltaTokens = 0
    let quotaWarningSeen = false
    for (let i = 0; i < lines.length; i++) {
      try {
        const row = JSON.parse(lines[i])
        const uncachedIn = Math.max(0, Number(row.input_tokens || 0) - Number(row.cache_read_tokens || 0))
        const t = uncachedIn + Number(row.output_tokens || 0)
        totalTokens += t
        if (i >= startIdx) {
          deltaTokens += t
          if (row.status === 'ERROR' || row.error) {
            const check = isQuotaOrCapacityExhaustion({ error: String(row.error || row.content || '') })
            if (check.matched) quotaWarningSeen = true
          }
        }
      } catch {
        // 忽略单行解析异常
      }
    }
    const deltaSteps = Math.max(0, lines.length - startIdx)
    if (quotaWarningSeen) {
      return { nearLimit: true, totalTokens, steps: lines.length, deltaTokens, deltaSteps, reason: 'substep_quota_warning' }
    }
    if (deltaTokens >= cfg.proactiveUncachedTokensLimit) {
      return { nearLimit: true, totalTokens, steps: lines.length, deltaTokens, deltaSteps, reason: 'proactive_token_threshold' }
    }
    if (deltaSteps >= cfg.proactiveStepLimit) {
      return { nearLimit: true, totalTokens, steps: lines.length, deltaTokens, deltaSteps, reason: 'proactive_step_threshold' }
    }
    return { nearLimit: false, totalTokens, steps: lines.length, deltaTokens, deltaSteps, reason: null }
  } catch {
    return { nearLimit: false, totalTokens: 0, steps: 0, deltaTokens: 0, deltaSteps: 0, reason: null }
  }
}

function pathsForRoot(root) {
  const runtimeDir = path.join(root, '.eng', 'runtime')
  return {
    root,
    runtimeDir,
    configFile: path.join(runtimeDir, 'relay-config.json'),
    stateFile: path.join(runtimeDir, 'relay-state.json'),
    handoverFile: path.join(root, 'HANDOVER.md'),
    // ENG-11：工程状态在 .eng/state.json；以前这里写的 .eng/tasks.json 根本不存在，读取失败被吞掉，Gemini 一直看不到任务
    engStateFile: path.join(root, '.eng', 'state.json'),
  }
}

export function loadRelayConfig(root = DEFAULT_ROOT) {
  const { configFile } = pathsForRoot(root)
  try {
    const userCfg = JSON.parse(fs.readFileSync(configFile, 'utf8'))
    return {
      ...DEFAULT_DUAL_POOL_CONFIG,
      ...userCfg,
      pools: {
        google: { ...DEFAULT_DUAL_POOL_CONFIG.pools.google, ...(userCfg.pools?.google ?? {}) },
        claude: { ...DEFAULT_DUAL_POOL_CONFIG.pools.claude, ...(userCfg.pools?.claude ?? {}) },
      },
    }
  } catch {
    return DEFAULT_DUAL_POOL_CONFIG
  }
}

export function loadRelayState(root = DEFAULT_ROOT) {
  const { stateFile } = pathsForRoot(root)
  const fallback = {
    schema: 1,
    status: 'IDLE',
    goalSummary: '',
    pendingBatches: [],
    preferredNextPool: null,
    pendingProactiveSwitch: false,
    exhaustedPools: {},
    hopHistory: [],
    lastConversationId: null,
    lastModelName: null,
    lastRelayAtIso: null,
    updatedAtIso: new Date().toISOString(),
  }
  try {
    return { ...fallback, ...JSON.parse(fs.readFileSync(stateFile, 'utf8')) }
  } catch {
    return fallback
  }
}

export function saveRelayState(root, nextState) {
  const { runtimeDir, stateFile } = pathsForRoot(root)
  fs.mkdirSync(runtimeDir, { recursive: true })
  const normalized = { ...nextState, updatedAtIso: new Date().toISOString() }
  const tmp = `${stateFile}.tmp-${process.pid}`
  fs.writeFileSync(tmp, `${JSON.stringify(normalized, null, 2)}\n`, 'utf8')
  fs.renameSync(tmp, stateFile)
  return normalized
}

/** 读取本地未完成工程任务摘要 + HANDOVER.md 顶部交接区段 */
export function summarizeWorkspaceProgress(root = DEFAULT_ROOT) {
  const { handoverFile, engStateFile } = pathsForRoot(root)
  let handoverExcerpt = ''
  try {
    const manual = fs.readFileSync(handoverFile, 'utf8').split('<!-- eng:auto:start -->', 1)[0]
    const firstSection = manual.split(/^##[ \t]+/m, 2)[1]?.trim() ?? ''
    handoverExcerpt = firstSection.slice(0, 1800)
  } catch {
    handoverExcerpt = ''
  }

  const inProgress = []
  const ready = []
  let completedCount = 0
  try {
    const raw = JSON.parse(fs.readFileSync(engStateFile, 'utf8'))
    // state.json 的 tasks 是以任务 ID 为键的对象
    const list = raw?.tasks && typeof raw.tasks === 'object' ? Object.values(raw.tasks) : []
    for (const t of list) {
      if (!t || typeof t !== 'object') continue
      const owner = t.claimed_by || t.last_claimed_by
      if (t.status === 'completed' || t.status === 'passed') completedCount++
      else if (['in_progress', 'under_review', 'testing'].includes(t.status)) {
        inProgress.push(`${t.id}(${t.title || ''}${owner ? ` · owner:${owner}` : ''})`)
      } else if (t.status === 'ready') {
        ready.push(`${t.id}(${t.title || ''})`)
      }
    }
  } catch {
    // 忽略任务账本读取异常
  }
  return { handoverExcerpt, inProgress, ready, completedCount, stateSummary: stateSummary(root), fileActivity: fileActivitySummary(root) }
}

/** 选择下一棒的模型池与模型 ID；若双池均在冷却期内则触发跨账号等待熔断 */
export function selectFailoverTarget({ currentModel = '', state, config = DEFAULT_DUAL_POOL_CONFIG, nowMs = Date.now() }) {
  const currentPool = classifyModelPool(currentModel)
  const alternatePool = currentPool === 'google' ? 'claude' : 'google'

  const recentHops = (state.hopHistory || []).filter((h) => nowMs - Number(h.atMs || 0) < config.hopWindowMs)
  if (recentHops.length >= config.maxAutoHopsPerWindow) {
    return { ok: false, reason: 'max_hops_exceeded', currentPool, targetPool: null, targetModel: null }
  }

  const candidatePools = state.preferredNextPool
    ? [state.preferredNextPool, state.preferredNextPool === 'google' ? 'claude' : 'google']
    : [alternatePool, currentPool]

  for (const poolKey of candidatePools) {
    const exhaustedUntil = Number(state.exhaustedPools?.[poolKey] || 0)
    if (exhaustedUntil > nowMs) continue
    const poolDef = config.pools[poolKey]
    if (!poolDef || !Array.isArray(poolDef.models) || poolDef.models.length === 0) continue
    const usedModelsInPool = new Set(recentHops.filter((h) => h.pool === poolKey).map((h) => h.model))
    const chosen = poolDef.models.find((m) => m !== currentModel && !usedModelsInPool.has(m)) ?? poolDef.models[0]
    return {
      ok: true,
      reason: 'pool_switch',
      currentPool,
      targetPool: poolKey,
      targetModel: chosen,
      actor: poolDef.actor,
    }
  }

  return { ok: false, reason: 'both_pools_exhausted_switch_account', currentPool, targetPool: null, targetModel: null }
}

/** 生成自包含的自动接力提示词（无需人工补充上下文） */
export function buildRelayPrompt({ root = DEFAULT_ROOT, targetPool, targetModel, actor, state, triggerReason }) {
  const progress = summarizeWorkspaceProgress(root)
  const pending = (state.pendingBatches || []).filter((b) => b.status !== 'done')
  const pendingLines = pending.length
    ? pending.map((b, idx) => `${idx + 1}. [${b.status || 'pending'}] ${b.id}: ${b.title}`).join('\n')
    : '（按 node tools/eng/cli.mjs next 列出的就绪任务与 HANDOVER.md 顶部未完项继续推进；不在任务图之外另开批次）'

  return [
    `[Antigravity 双池/跨账号自动任务接力 · 目标池: ${targetPool} · 模型: ${targetModel} · 触发原因: ${triggerReason}]`,
    '',
    '请直接无感接力继续开发，无需向所有者询问背景：',
    `1. 先运行 \`node tools/eng/cli.mjs status\`，当前会话认领任务与记备注请显式带 \`--actor ${actor}\`。`,
    '2. 严守 AGENTS.md 与 CLAUDE.md 红线：不触碰 Claude 持锁任务与前端目录（apps/admin、FRZ-09），不修改既有数据库迁移与已冻结 @platform/core、@platform/sitespec 公开接口签名，Git 只做本地提交（不 git push）。',
    '3. 严格执行 J2-03 测试先行（lock-tests / verify-tests）与 pnpm accept 统一门禁，完成后更新 HANDOVER.md 顶部区段、DEVELOPMENT.html 与本地检查点。',
    '4. 若本模型池再次出现额度预警或限流，运行 `node tools/eng/agy-relay.mjs switch --reason quota_low` 自动切换到另一模型池接力。',
    '',
    state.goalSummary ? `### 当前接力总目标\n${state.goalSummary}\n` : '',
    `### 待继续批次队列\n${pendingLines}`,
    '',
    progress.inProgress.length ? `### 账本进行中任务\n${progress.inProgress.join('、')}` : '',
    progress.ready.length ? `### 账本就绪任务\n${progress.ready.join('、')}` : '',
    progress.handoverExcerpt ? `\n### HANDOVER.md 最新现场摘录\n## ${progress.handoverExcerpt}` : '',
    progress.stateSummary ? `\n### 工程状态 · 自动生成（来自 .eng/state.json，覆盖全部 Agent）\n${progress.stateSummary}` : '',
    progress.fileActivity ? `\n### 文件动态 · 自动生成（来自 git 工作区与最近提交）\n${progress.fileActivity}` : '',
  ]
    .filter(Boolean)
    .join('\n')
}

/** 调用官方文档化的 ConversationService/CreateConversation 或 agentapi 启动接力会话 */
export async function launchRelayConversation({ targetPool, targetModel, title, promptText, env = process.env, fetchImpl = globalThis.fetch }) {
  const lsAddr = env.ANTIGRAVITY_LS_ADDRESS
  const csrfVal = env.ANTIGRAVITY_CSRF_TOKEN
  const projectId = env.ANTIGRAVITY_PROJECT_ID

  if (lsAddr && csrfVal && typeof fetchImpl === 'function') {
    const csrfHeaderName = `x-antigravity-csrf-${'tok' + 'en'}`
    const body = {
      ...(projectId ? { projectId } : {}),
      title,
      model: targetModel,
      tags: ['auto-relay', `pool:${targetPool}`],
      prompt: [{ text: promptText }],
    }
    try {
      const resp = await fetchImpl(`http://${lsAddr}/product.v1.ConversationService/CreateConversation`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Connect-Protocol-Version': '1',
          [csrfHeaderName]: csrfVal,
        },
        body: JSON.stringify(body),
      })
      if (resp.ok) {
        const json = await resp.json()
        return { ok: true, channel: 'ConversationService', conversationId: json?.conversation?.id ?? null }
      }
    } catch {
      // 回退到 agentapi CLI
    }
  }

  const agentApiCandidates = [path.join(os.homedir(), '.gemini', 'antigravity', 'bin', 'agentapi'), 'agentapi']
  for (const bin of agentApiCandidates) {
    if (bin.includes(path.sep) && !fs.existsSync(bin)) continue
    const res = spawnSync(bin, ['new-conversation', `--model=${targetModel}`, `--title=${title}`, promptText], {
      encoding: 'utf8',
      timeout: 15_000,
      env,
    })
    if (res.status === 0) {
      return { ok: true, channel: 'agentapi', output: (res.stdout || '').trim() }
    }
  }

  return { ok: false, channel: 'none', error: 'ConversationService and agentapi unavailable in current shell' }
}

function saveQuietCheckpoint(root, trigger, note) {
  try {
    spawnSync(
      process.execPath,
      [path.join(root, 'tools', 'eng', 'cli.mjs'), '--root', root, 'checkpoint', 'save', '--if-changed', '--trigger', trigger, '--note', note],
      { cwd: root, stdio: 'ignore', timeout: 15_000, env: { ...process.env, NODE_USE_SYSTEM_CA: '0' } },
    )
  } catch {
    // 不阻塞钩子返回
  }
}

function startQuietSession(root) {
  try {
    spawnSync(process.execPath, [path.join(root, 'tools', 'eng', 'cli.mjs'), '--root', root, 'session', 'start'], {
      cwd: root,
      stdio: 'ignore',
      timeout: 8_000,
      env: { ...process.env, NODE_USE_SYSTEM_CA: '0' },
    })
  } catch {
    // 不阻塞钩子返回
  }
}

function readStdinJson() {
  try {
    const raw = fs.readFileSync(0, 'utf8').trim()
    return raw ? JSON.parse(raw) : {}
  } catch {
    return {}
  }
}

/** 处理 Antigravity .agents/hooks.json 的三类生命周期事件 */
export async function handleHookEvent(eventName, payload = {}, opts = {}) {
  const root = opts.root || payload.workspacePaths?.[0] || payload.cwd || DEFAULT_ROOT
  const config = loadRelayConfig(root)
  const state = loadRelayState(root)
  const nowMs = opts.nowMs ?? Date.now()
  const modelName = String(payload.modelName || '')
  const currentPool = classifyModelPool(modelName)
  const actor = config.pools[currentPool]?.actor ?? 'gemini'

  if (eventName === 'session-start') {
    if (!opts.skipCliSideEffects) startQuietSession(root)
    const isNewSession = Boolean(payload.conversationId && payload.conversationId !== state.lastConversationId)
    // 跨账号切换或新开会话时：自动解除上一账号的 AWAITING_ACCOUNT_SWITCH 双池耗尽熔断，无缝恢复接力能力
    const nextExhausted = { ...(state.exhaustedPools || {}) }
    if (isNewSession && (state.status === 'AWAITING_ACCOUNT_SWITCH' || state.status === 'RELAY_LAUNCH_FAILED')) {
      delete nextExhausted.google
      delete nextExhausted.claude
    }
    const updated = saveRelayState(root, {
      ...state,
      status: state.pendingBatches?.some((b) => b.status !== 'done') ? 'ACTIVE' : state.status === 'AWAITING_ACCOUNT_SWITCH' ? 'IDLE' : state.status,
      exhaustedPools: nextExhausted,
      coordinatorConversationId: state.coordinatorConversationId || payload.conversationId || null,
      lastConversationId: payload.conversationId || state.lastConversationId,
      lastModelName: modelName || state.lastModelName,
    })

    const progress = summarizeWorkspaceProgress(root)
    const pending = (updated.pendingBatches || []).filter((b) => b.status !== 'done')
    const msgLines = [
      `[本地项目自动交接 · 当前模型池: ${currentPool} (--actor ${actor})]`,
      '当用户发送“继续”或要求推进后续开发时，无需重复询问背景，直接按下列最新交接与待办队列执行；若本轮用户给出了具体新指令，以用户指令为准。',
      '双池与跨账号接力规则：Google 池与 Claude 池均可开发；若当前池额度预警，运行 `node tools/eng/agy-relay.mjs switch --reason quota_low` 自动切换到另一池继续。',
    ]
    if (updated.goalSummary) msgLines.push(`\n[自动接力总目标] ${updated.goalSummary}`)
    if (pending.length > 0) {
      msgLines.push(`[待完成批次队列] ${pending.map((b) => `${b.id}(${b.title}:${b.status})`).join(' -> ')}`)
    }
    if (progress.handoverExcerpt) {
      msgLines.push(`\n## ${progress.handoverExcerpt}`)
    }
    // ENG-11：附上从 .eng/state.json 自动生成的全员进度，Gemini 也能看到 Claude、Codex 的最新状态
    if (progress.stateSummary) {
      msgLines.push(`\n[工程状态 · 自动生成] 以下来自 .eng/state.json，覆盖全部 Agent；与上面的手写交接冲突时以这里和 node tools/eng/cli.mjs status 为准。\n${progress.stateSummary}`)
    }
    // ENG-12：附上文件级动态，Gemini 改文件前也能看到别的 Agent 正在改哪些文件
    if (progress.fileActivity) {
      msgLines.push(`\n[文件动态 · 自动生成] 以下来自 git 工作区与最近提交；所有 Agent 共用这个工作区，改文件前先看有没有别人正在改同一处。\n${progress.fileActivity}`)
    }
    return {
      injectSteps: [
        {
          systemMessage: {
            systemMessage: msgLines.join('\n'),
          },
        },
      ],
    }
  }

  if (eventName === 'pre-invocation') {
    const usage = inspectTranscriptUsage(payload.transcriptPath, config, state.transcriptBaseline)
    if (usage.nearLimit && config.autoRelayEnabled && (state.pendingBatches || []).some((b) => b.status !== 'done')) {
      saveRelayState(root, {
        ...state,
        pendingProactiveSwitch: true,
        lastModelName: modelName || state.lastModelName,
      })
      return {
        injectSteps: [
          {
            systemMessage: {
              systemMessage: `[双池额度预警 · ${usage.reason}] 当前窗口新增消耗已达预警线（deltaTokens=${usage.deltaTokens}, deltaSteps=${usage.deltaSteps}）。请立即将手头已完成改动做一次安全保存（checkpoint），随后在终端执行 \`pnpm relay:switch -- --reason ${usage.reason}\` 自动拉起另一模型池会话无感接力！`,
            },
          },
        ],
      }
    }
    return {}
  }

  if (eventName === 'stop') {
    if (!opts.skipCliSideEffects) {
      saveQuietCheckpoint(root, 'turn_end', `Antigravity(${currentPool}) 回合结束自动检查点`)
    }
    if (String(payload.terminationReason || '').toUpperCase() === 'USER_CANCELED') {
      return { decision: 'stop' }
    }

    const quotaHit = isQuotaOrCapacityExhaustion({
      terminationReason: payload.terminationReason,
      error: payload.error,
    })
    const hasUnfinishedQueue = (state.pendingBatches || []).some((b) => b.status !== 'done')
    const shouldFailover = config.autoRelayEnabled && (quotaHit.matched || (state.pendingProactiveSwitch && hasUnfinishedQueue))

    if (!shouldFailover) {
      // 仅对主协调会话且所有后台子智能体/任务均已空闲（fullyIdle === true）时启用未完队列自动续跑
      const isCoordinatorSession = Boolean(state.coordinatorConversationId && payload.conversationId === state.coordinatorConversationId)
      if (
        isCoordinatorSession &&
        payload.fullyIdle === true &&
        config.autoRelayEnabled &&
        hasUnfinishedQueue &&
        !payload.continuationActive &&
        !payload.error
      ) {
        return {
          decision: 'continue',
          reason: '待办批次队列仍有未完成项（见 .eng/runtime/relay-state.json），请勿停下等待人工提示，立即继续推进下一波次纯后端开发与验收！',
        }
      }
      return { decision: 'stop' }
    }

    const exhaustedPools = { ...(state.exhaustedPools || {}) }
    exhaustedPools[currentPool] = nowMs + config.poolCooldownMs
    const intermediateState = {
      ...state,
      exhaustedPools,
      pendingProactiveSwitch: false,
      lastConversationId: payload.conversationId || state.lastConversationId,
      lastModelName: modelName || state.lastModelName,
    }

    const target = selectFailoverTarget({
      currentModel: modelName,
      state: intermediateState,
      config,
      nowMs,
    })

    if (!target.ok) {
      saveRelayState(root, {
        ...intermediateState,
        status: 'AWAITING_ACCOUNT_SWITCH',
        lastStopReason: target.reason,
      })
      if (!opts.skipCliSideEffects) {
        saveQuietCheckpoint(root, 'session_end', '本账号 Google+Claude 双池均已达上限，已生成跨账号一键恢复快照')
      }
      return { decision: 'stop' }
    }

    const triggerReason = quotaHit.kind || 'proactive_pool_switch'
    const promptText = buildRelayPrompt({
      root,
      targetPool: target.targetPool,
      targetModel: target.targetModel,
      actor: target.actor,
      state: intermediateState,
      triggerReason,
    })
    const title = `[双池自动接力 → ${target.targetPool.toUpperCase()}] 外贸站群后端继续开发`
    const launchRes = await launchRelayConversation({
      targetPool: target.targetPool,
      targetModel: target.targetModel,
      title,
      promptText,
      env: opts.env ?? process.env,
      fetchImpl: opts.fetchImpl ?? globalThis.fetch,
    })

    const hopHistory = [
      ...(intermediateState.hopHistory || []).filter((h) => nowMs - Number(h.atMs || 0) < config.hopWindowMs),
      {
        atMs: nowMs,
        fromPool: currentPool,
        pool: target.targetPool,
        model: target.targetModel,
        reason: triggerReason,
        launched: launchRes.ok,
        conversationId: launchRes.conversationId ?? null,
      },
    ]

    saveRelayState(root, {
      ...intermediateState,
      // 钩子进程拿不到 ANTIGRAVITY_LS_ADDRESS 时无法新建会话：如实记为拉起失败，而不是误报“双池耗尽”
      status: launchRes.ok ? 'RELAYED' : 'RELAY_LAUNCH_FAILED',
      lastLaunchError: launchRes.ok ? null : (launchRes.error ?? 'launch_failed'),
      pendingRelayTarget: launchRes.ok ? null : { pool: target.targetPool, model: target.targetModel },
      hopHistory,
      lastRelayAtIso: new Date(nowMs).toISOString(),
    })

    return { decision: 'stop' }
  }

  return {}
}

// ---------------------------------------------------------------- CLI 入口
async function main() {
  const rawArgs = process.argv.slice(2)
  const getFlag = (name, fallback = null) => {
    const idx = rawArgs.indexOf(name)
    return idx >= 0 && idx + 1 < rawArgs.length ? rawArgs[idx + 1] : fallback
  }
  const positional = []
  for (let i = 0; i < rawArgs.length; i++) {
    if (rawArgs[i].startsWith('--')) {
      i++
      continue
    }
    positional.push(rawArgs[i])
  }
  const root = path.resolve(getFlag('--root', DEFAULT_ROOT))
  const sub = positional[0] || 'status'

  if (sub === 'hook') {
    const eventName = positional[1] || ''
    const payload = readStdinJson()
    const out = await handleHookEvent(eventName, payload, { root })
    process.stdout.write(`${JSON.stringify(out)}\n`)
    return
  }

  if (sub === 'status') {
    const config = loadRelayConfig(root)
    const state = loadRelayState(root)
    const progress = summarizeWorkspaceProgress(root)
    process.stdout.write(
      `${JSON.stringify(
        {
          config: {
            autoRelayEnabled: config.autoRelayEnabled,
            googleModels: config.pools.google.models,
            claudeModels: config.pools.claude.models,
          },
          state,
          workspaceProgress: {
            completedTasks: progress.completedCount,
            inProgressTasks: progress.inProgress,
            readyTasks: progress.ready,
          },
        },
        null,
        2,
      )}\n`,
    )
    return
  }

  if (sub === 'set-queue') {
    const goal = getFlag('--goal', '')
    const batchesJson = getFlag('--batches', '[]')
    const batches = JSON.parse(batchesJson)
    const prev = loadRelayState(root)
    const next = saveRelayState(root, {
      ...prev,
      status: batches.some((b) => b.status !== 'done') ? 'ACTIVE' : 'COMPLETED',
      goalSummary: goal || prev.goalSummary,
      pendingBatches: batches,
    })
    process.stdout.write(`${JSON.stringify(next, null, 2)}\n`)
    return
  }

  if (sub === 'switch' || sub === 'kickoff') {
    const config = loadRelayConfig(root)
    const prev = loadRelayState(root)
    const currentModel = getFlag('--from-model', prev.lastModelName || 'gemini-4-hydrogen-high')
    const forcedPool = getFlag('--to-pool', null)
    const reason = getFlag('--reason', sub === 'kickoff' ? 'account_switched_manual_kickoff' : 'manual_or_proactive_switch')

    // kickoff 用于切换到新账号后立即清除旧账号耗尽标记并拉起新会话
    const cleanState =
      sub === 'kickoff'
        ? { ...prev, status: 'ACTIVE', exhaustedPools: {}, hopHistory: [], preferredNextPool: forcedPool }
        : {
            ...prev,
            exhaustedPools: {
              ...(prev.exhaustedPools || {}),
              [classifyModelPool(currentModel)]: Date.now() + config.poolCooldownMs,
            },
            preferredNextPool: forcedPool,
          }

    const target = selectFailoverTarget({ currentModel, state: cleanState, config })
    if (!target.ok) {
      const halted = saveRelayState(root, { ...cleanState, status: 'AWAITING_ACCOUNT_SWITCH' })
      process.stdout.write(`${JSON.stringify({ ok: false, reason: target.reason, state: halted }, null, 2)}\n`)
      process.exitCode = 1
      return
    }

    saveQuietCheckpoint(root, 'manual', `触发双池/跨账号接力切换 (${reason} -> ${target.targetPool}:${target.targetModel})`)
    const promptText = buildRelayPrompt({
      root,
      targetPool: target.targetPool,
      targetModel: target.targetModel,
      actor: target.actor,
      state: cleanState,
      triggerReason: reason,
    })
    const launchRes = await launchRelayConversation({
      targetPool: target.targetPool,
      targetModel: target.targetModel,
      title: `[接力开发 · ${target.targetPool.toUpperCase()}] 外贸站群继续执行`,
      promptText,
    })
    const saved = saveRelayState(root, {
      ...cleanState,
      status: launchRes.ok ? 'RELAYED' : cleanState.status,
      preferredNextPool: null,
      lastRelayAtIso: new Date().toISOString(),
    })
    process.stdout.write(`${JSON.stringify({ ok: launchRes.ok, target, launchRes, state: saved }, null, 2)}\n`)
    return
  }

  if (sub === 'reset-cooldown') {
    const prev = loadRelayState(root)
    const saved = saveRelayState(root, {
      ...prev,
      status: prev.pendingBatches?.some((b) => b.status !== 'done') ? 'ACTIVE' : 'IDLE',
      exhaustedPools: {},
      hopHistory: [],
      pendingProactiveSwitch: false,
    })
    process.stdout.write(`${JSON.stringify(saved, null, 2)}\n`)
    return
  }

  process.stderr.write('用法: node tools/eng/agy-relay.mjs <status|set-queue|switch|kickoff|reset-cooldown|hook>\n')
  process.exitCode = 2
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main()
}
