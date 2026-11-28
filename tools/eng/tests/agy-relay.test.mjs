import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, it } from 'node:test'
import {
  classifyModelPool,
  handleHookEvent,
  inspectTranscriptUsage,
  isQuotaOrCapacityExhaustion,
  loadRelayState,
  saveRelayState,
  selectFailoverTarget,
} from '../agy-relay.mjs'

function makeTempWorkspace() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-relay-test-'))
  fs.mkdirSync(path.join(dir, '.eng', 'runtime'), { recursive: true })
  fs.writeFileSync(
    path.join(dir, 'HANDOVER.md'),
    '# 工程交接\n\n## 2026-11-27 现场交接\n\n已完成 PKG-01..03，下一步准备后续后端模块。\n\n<!-- eng:auto:start -->\n',
    'utf8',
  )
  // ENG-11：真实状态在 .eng/state.json（tasks 以任务 ID 为键），.eng/tasks.json 并不存在
  fs.writeFileSync(
    path.join(dir, '.eng', 'state.json'),
    JSON.stringify({
      tasks: {
        'PKG-01': { id: 'PKG-01', title: '行业包与护栏', status: 'completed' },
        'PKG-04': { id: 'PKG-04', title: '后续批次任务', status: 'ready' },
      },
      checkpoints: {},
    }),
    'utf8',
  )
  return dir
}

describe('Antigravity 双池额度切换与跨账号自动接力 (agy-relay)', () => {
  it('准确识别 Google Gemini 池与 Claude 池模型标识', () => {
    assert.equal(classifyModelPool('gemini-4-hydrogen-high'), 'google')
    assert.equal(classifyModelPool('gemini-4-carbon-high'), 'google')
    assert.equal(classifyModelPool('pro'), 'google')
    assert.equal(classifyModelPool('model_placeholder_m525'), 'google')

    assert.equal(classifyModelPool('claude-sonnet-5-5-high'), 'claude')
    assert.equal(classifyModelPool('claude-opus-4-6-thinking'), 'claude')
    assert.equal(classifyModelPool('model_placeholder_m405'), 'claude')
    assert.equal(classifyModelPool('model_placeholder_m26'), 'claude')
  })

  it('准确识别配额耗尽、429 限流与 Token 预算触顶错误，不误报常规业务错误', () => {
    assert.equal(isQuotaOrCapacityExhaustion({ terminationReason: 'ERROR', error: 'HTTP 429 Resource Exhausted: quota exceeded' }).matched, true)
    assert.equal(isQuotaOrCapacityExhaustion({ terminationReason: 'MAX_TOKEN_BUDGET_EXCEEDED', error: '' }).matched, true)
    assert.equal(isQuotaOrCapacityExhaustion({ terminationReason: 'NO_TOOL_CALL', error: '' }).matched, false)
    assert.equal(isQuotaOrCapacityExhaustion({ terminationReason: 'ERROR', error: 'SyntaxError: Unexpected identifier' }).matched, false)
  })

  it('Google 池耗尽时自动切换到 Claude 池并调用 ConversationService 拉起接力会话；双池均耗尽时熔断等待切账号', async () => {
    const root = makeTempWorkspace()
    saveRelayState(root, {
      status: 'ACTIVE',
      goalSummary: '全自动完成后端批次开发',
      pendingBatches: [{ id: 'BATCH-NEXT', title: '继续后端模块开发', status: 'in_progress' }],
      exhaustedPools: {},
      hopHistory: [],
    })

    const createdCalls = []
    const fakeFetch = async (url, init) => {
      createdCalls.push({ url, body: JSON.parse(init.body), headers: init.headers })
      return {
        ok: true,
        async json() {
          return { conversation: { id: 'conv-claude-relay-001' } }
        },
      }
    }
    const fakeEnv = {
      ANTIGRAVITY_LS_ADDRESS: '127.0.0.1:54321',
      ANTIGRAVITY_CSRF_TOKEN: 'test-csrf-value',
      ANTIGRAVITY_PROJECT_ID: 'proj-001',
    }

    // 第 1 次：Google 池耗尽 -> 自动切到 Claude 池
    await handleHookEvent(
      'stop',
      {
        conversationId: 'conv-google-001',
        modelName: 'gemini-4-hydrogen-high',
        terminationReason: 'ERROR',
        error: '429 RESOURCE_EXHAUSTED: Quota limit reached for gemini',
      },
      { root, nowMs: 1_000_000, skipCliSideEffects: true, env: fakeEnv, fetchImpl: fakeFetch },
    )

    assert.equal(createdCalls.length, 1)
    assert.match(createdCalls[0].body.model, /^claude-/)
    assert.equal(createdCalls[0].body.projectId, 'proj-001')
    assert.match(createdCalls[0].body.prompt[0].text, /--actor claude/)

    const afterFirstHop = loadRelayState(root)
    assert.equal(afterFirstHop.status, 'RELAYED')
    assert.equal(afterFirstHop.hopHistory.length, 1)
    assert.equal(afterFirstHop.hopHistory[0].pool, 'claude')

    // 第 2 次：同账号下 Claude 池也在冷却窗内耗尽 -> 自动熔断为 AWAITING_ACCOUNT_SWITCH，不再无限拉起会话
    await handleHookEvent(
      'stop',
      {
        conversationId: 'conv-claude-relay-001',
        modelName: 'claude-sonnet-5-5-high',
        terminationReason: 'ERROR',
        error: 'Rate limit exceeded (429) for anthropic claude pool',
      },
      { root, nowMs: 1_005_000, skipCliSideEffects: true, env: fakeEnv, fetchImpl: fakeFetch },
    )

    assert.equal(createdCalls.length, 1, '双池均在冷却期内时严禁死循环创建会话')
    const afterBothExhausted = loadRelayState(root)
    assert.equal(afterBothExhausted.status, 'AWAITING_ACCOUNT_SWITCH')

    // 第 3 次：用户切换到新账号并打开新会话 -> SessionStart 自动解除熔断并注入完整交接与待办队列
    const sessionStartOut = await handleHookEvent(
      'session-start',
      {
        conversationId: 'conv-new-account-001',
        modelName: 'gemini-4-carbon-high',
      },
      { root, nowMs: 1_010_000, skipCliSideEffects: true },
    )

    assert.equal(Array.isArray(sessionStartOut.injectSteps), true)
    assert.match(sessionStartOut.injectSteps[0].systemMessage.systemMessage, /BATCH-NEXT/)
    assert.match(sessionStartOut.injectSteps[0].systemMessage.systemMessage, /2026-11-27 现场交接/)

    const recoveredState = loadRelayState(root)
    assert.equal(recoveredState.status, 'ACTIVE')
    assert.deepEqual(recoveredState.exhaustedPools, {})

    // 恢复后再次选池应正常可用
    const nextTarget = selectFailoverTarget({
      currentModel: 'gemini-4-carbon-high',
      state: recoveredState,
      nowMs: 1_010_000,
    })
    assert.equal(nextTarget.ok, true)
    assert.equal(nextTarget.targetPool, 'claude')
  })

  it('PreInvocation 钩子在单会话累计 Token 逼近阈值时提前发出切池预警并标记主动接力', async () => {
    const root = makeTempWorkspace()
    const transcript = path.join(root, 'transcript.jsonl')
    fs.writeFileSync(
      transcript,
      [
        JSON.stringify({ step_index: 1, input_tokens: 400_000, output_tokens: 10_000 }),
        JSON.stringify({ step_index: 2, input_tokens: 300_000, output_tokens: 15_000 }),
      ].join('\n'),
      'utf8',
    )
    const usage = inspectTranscriptUsage(transcript)
    assert.equal(usage.nearLimit, true)
    assert.equal(usage.reason, 'proactive_token_threshold')

    saveRelayState(root, {
      status: 'ACTIVE',
      goalSummary: '持续开发',
      pendingBatches: [{ id: 'PKG-NEXT', title: '下一批', status: 'in_progress' }],
    })
    const preOut = await handleHookEvent(
      'pre-invocation',
      { conversationId: 'conv-1', modelName: 'gemini-4-hydrogen-high', transcriptPath: transcript },
      { root, skipCliSideEffects: true },
    )
    assert.equal(Array.isArray(preOut.injectSteps), true)
    assert.equal(loadRelayState(root).pendingProactiveSwitch, true)
  })
})
