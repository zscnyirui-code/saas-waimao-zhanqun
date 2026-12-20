'use client'

import type { EnabledAdminLocale } from '@platform/i18n'
import { useCallback, useEffect, useRef, useState } from 'react'
import { AssignmentRulesPanel } from './assignment-rules-panel'
import {
  type AssignableMemberItem,
  type AssignmentMode,
  classifyHttpFailureStatus,
  INQUIRY_RULES_ENDPOINT,
  type NormalizedAssignmentRule,
  type NormalizedQuarantineInquiry,
  type NormalizedSuppressionRecord,
  parseInquiryRulesPayload,
  parseQuarantineListPayload,
  parseSuppressionsPayload,
  QUARANTINE_INQUIRIES_ENDPOINT,
  type ResourceSectionState,
  SUPPRESSIONS_ENDPOINT,
} from './inquiry-rules-model'
import enMessages from './messages.en.json'
import zhMessages from './messages.zh-CN.json'
import { QuarantineBoxPanel } from './quarantine-box-panel'
import { SuppressionListPanel } from './suppression-list-panel'

export interface InquiryRulesWorkbenchProps {
  readonly locale: EnabledAdminLocale
  readonly userRole?: 'owner' | 'admin' | 'editor' | 'viewer'
  readonly viewportMode?: 'auto' | 'desktop' | 'mobile'
}

export function InquiryRulesWorkbench({ locale, userRole = 'admin', viewportMode = 'auto' }: InquiryRulesWorkbenchProps) {
  const copy = locale === 'en' ? enMessages : zhMessages

  const [liveAnnouncement, setLiveAnnouncement] = useState('')

  // 1. 隔离箱状态
  const [quarantineState, setQuarantineState] = useState<ResourceSectionState>('loading')
  const [quarantineItems, setQuarantineItems] = useState<readonly NormalizedQuarantineInquiry[]>([])
  const quarantineAbortRef = useRef<AbortController | null>(null)

  // 2. 自动分配规则状态
  const [rulesState, setRulesState] = useState<ResourceSectionState>('loading')
  const [assignmentMode, setAssignmentMode] = useState<AssignmentMode>('RULES')
  const [rules, setRules] = useState<readonly NormalizedAssignmentRule[]>([])
  const [members, setMembers] = useState<readonly AssignableMemberItem[]>([])
  const [fallbackAssigneeSafeKey, setFallbackAssigneeSafeKey] = useState('')
  const [serverReadOnly, setServerReadOnly] = useState(userRole === 'viewer')
  const rulesAbortRef = useRef<AbortController | null>(null)

  // 3. 退信抑制名单状态
  const [suppressionsState, setSuppressionsState] = useState<ResourceSectionState>('loading')
  const [suppressionItems, setSuppressionItems] = useState<readonly NormalizedSuppressionRecord[]>([])
  const suppressionsAbortRef = useRef<AbortController | null>(null)

  const isReadOnly = userRole === 'viewer' || serverReadOnly

  const loadQuarantine = useCallback(async () => {
    quarantineAbortRef.current?.abort()
    const controller = new AbortController()
    quarantineAbortRef.current = controller
    setQuarantineState('loading')

    try {
      const res = await fetch(QUARANTINE_INQUIRIES_ENDPOINT, {
        method: 'GET',
        cache: 'no-store',
        headers: { Accept: 'application/json' },
        signal: controller.signal,
      })
      if (controller.signal.aborted) return

      if (!res.ok) {
        setQuarantineItems([])
        setQuarantineState(classifyHttpFailureStatus(res.status))
        return
      }

      const parsed = parseQuarantineListPayload(await res.json())
      if (controller.signal.aborted) return
      if (!parsed.ok) {
        setQuarantineItems([])
        setQuarantineState(parsed.reason === 'unverified_source' ? 'not_connected' : 'error')
        return
      }

      setQuarantineItems(parsed.items)
      setQuarantineState(parsed.items.length === 0 ? 'empty' : 'ready')
    } catch {
      if (controller.signal.aborted) return
      setQuarantineItems([])
      setQuarantineState('error')
    }
  }, [])

  const loadRules = useCallback(async () => {
    rulesAbortRef.current?.abort()
    const controller = new AbortController()
    rulesAbortRef.current = controller
    setRulesState('loading')

    try {
      const res = await fetch(INQUIRY_RULES_ENDPOINT, {
        method: 'GET',
        cache: 'no-store',
        headers: { Accept: 'application/json' },
        signal: controller.signal,
      })
      if (controller.signal.aborted) return

      if (!res.ok) {
        const failure = classifyHttpFailureStatus(res.status)
        if (failure === 'forbidden') {
          setServerReadOnly(true)
          setRules([])
          setRulesState('empty')
          return
        }
        setRules([])
        setRulesState(failure)
        return
      }

      const parsed = parseInquiryRulesPayload(await res.json())
      if (controller.signal.aborted) return
      if (!parsed.ok) {
        setRules([])
        setRulesState('error')
        return
      }

      setAssignmentMode(parsed.snapshot.assignmentMode)
      setMembers(parsed.snapshot.members)
      setFallbackAssigneeSafeKey(parsed.snapshot.fallbackAssigneeSafeKey)
      setRules(parsed.snapshot.rules)
      if (!parsed.snapshot.canWrite) {
        setServerReadOnly(true)
      }
      setRulesState(parsed.snapshot.rules.length === 0 ? 'empty' : 'ready')
    } catch {
      if (controller.signal.aborted) return
      setRules([])
      setRulesState('error')
    }
  }, [])

  const loadSuppressions = useCallback(async () => {
    suppressionsAbortRef.current?.abort()
    const controller = new AbortController()
    suppressionsAbortRef.current = controller
    setSuppressionsState('loading')

    try {
      const res = await fetch(SUPPRESSIONS_ENDPOINT, {
        method: 'GET',
        cache: 'no-store',
        headers: { Accept: 'application/json' },
        signal: controller.signal,
      })
      if (controller.signal.aborted) return

      if (!res.ok) {
        setSuppressionItems([])
        setSuppressionsState(classifyHttpFailureStatus(res.status))
        return
      }

      const parsed = parseSuppressionsPayload(await res.json())
      if (controller.signal.aborted) return
      if (!parsed.ok) {
        setSuppressionItems([])
        setSuppressionsState('error')
        return
      }

      setSuppressionItems(parsed.items)
      setSuppressionsState(parsed.items.length === 0 ? 'empty' : 'ready')
    } catch {
      if (controller.signal.aborted) return
      setSuppressionItems([])
      setSuppressionsState('error')
    }
  }, [])

  // biome-ignore lint/correctness/useExhaustiveDependencies: 语种或视口模式在同根重绘切换时同步刷新三组服务端快照
  useEffect(() => {
    void loadQuarantine()
    void loadRules()
    void loadSuppressions()
    return () => {
      quarantineAbortRef.current?.abort()
      rulesAbortRef.current?.abort()
      suppressionsAbortRef.current?.abort()
    }
  }, [locale, viewportMode, loadQuarantine, loadRules, loadSuppressions])

  const handleQuarantineItemRemoved = useCallback((safeKey: string) => {
    setQuarantineItems((prev) => {
      const next = prev.filter((item) => item.safeKey !== safeKey)
      setQuarantineState(next.length === 0 ? 'empty' : 'ready')
      return next
    })
  }, [])

  const handleSuppressionSynced = useCallback((record: NormalizedSuppressionRecord) => {
    setSuppressionItems((prev) => {
      if (prev.some((existing) => existing.safeKey === record.safeKey || existing.rawSha256 === record.rawSha256)) {
        return prev
      }
      const next = [record, ...prev]
      setSuppressionsState((cur) => (cur === 'ready' || cur === 'empty' ? 'ready' : cur))
      return next
    })
  }, [])

  const handleSuppressionItemRemoved = useCallback((safeKey: string) => {
    setSuppressionItems((prev) => {
      const next = prev.filter((item) => item.safeKey !== safeKey)
      setSuppressionsState(next.length === 0 ? 'empty' : 'ready')
      return next
    })
  }, [])

  const handleRulesChange = useCallback((nextRules: readonly NormalizedAssignmentRule[]) => {
    setRules(nextRules)
    setRulesState((cur) => {
      if (cur === 'loading' || cur === 'error' || cur === 'not_connected') return cur
      return nextRules.length === 0 ? 'empty' : 'ready'
    })
  }, [])

  return (
    <div data-workbench="inquiry-rules" className="min-w-0 space-y-6">
      <div data-rules-live-announcer="" aria-live="polite" className="sr-only">
        {liveAnnouncement}
      </div>

      {/* 顶部概览指标卡 */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
        <div className="min-w-0 space-y-1 rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)]">
          <p className="type-caption text-ink-muted [overflow-wrap:anywhere]">{copy.kpi.quarantineCountLabel}</p>
          <p className="type-metric text-ink">{quarantineState === 'ready' || quarantineState === 'empty' ? String(quarantineItems.length) : '—'}</p>
          <p className="type-caption text-ink-subtle [overflow-wrap:anywhere]">{copy.kpi.quarantineCountHint}</p>
        </div>

        <div className="min-w-0 space-y-1 rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)]">
          <p className="type-caption text-ink-muted [overflow-wrap:anywhere]">{copy.kpi.activeRulesCountLabel}</p>
          <p className="type-metric text-ink">{rulesState === 'ready' || rulesState === 'empty' ? String(rules.length) : '—'}</p>
          <p className="type-caption text-ink-subtle [overflow-wrap:anywhere]">{copy.kpi.activeRulesCountHint}</p>
        </div>

        <div className="min-w-0 space-y-1 rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)]">
          <p className="type-caption text-ink-muted [overflow-wrap:anywhere]">{copy.kpi.suppressionCountLabel}</p>
          <p className="type-metric text-ink">{suppressionsState === 'ready' || suppressionsState === 'empty' ? String(suppressionItems.length) : '—'}</p>
          <p className="type-caption text-ink-subtle [overflow-wrap:anywhere]">{copy.kpi.suppressionCountHint}</p>
        </div>
      </div>

      {/* 模块 1：询盘隔离箱 */}
      <QuarantineBoxPanel
        copy={copy.quarantine}
        sectionState={quarantineState}
        items={quarantineItems}
        readOnly={isReadOnly}
        viewportMode={viewportMode}
        onReload={() => void loadQuarantine()}
        onItemRemoved={handleQuarantineItemRemoved}
        onSuppressionSynced={handleSuppressionSynced}
        onAnnounce={setLiveAnnouncement}
      />

      {/* 模块 2：地区/品类自动分配规则与优先级重排 */}
      <AssignmentRulesPanel
        copy={copy.rules}
        sectionState={rulesState}
        assignmentMode={assignmentMode}
        rules={rules}
        members={members}
        fallbackAssigneeSafeKey={fallbackAssigneeSafeKey}
        isReadOnly={isReadOnly}
        onReload={() => void loadRules()}
        onRulesChange={handleRulesChange}
        onFallbackChange={setFallbackAssigneeSafeKey}
        onForceReadOnly={() => setServerReadOnly(true)}
        onSavedSnapshot={(saved) => {
          setMembers(saved.members)
          setFallbackAssigneeSafeKey(saved.fallbackAssigneeSafeKey)
          setRules(saved.rules)
          setRulesState(saved.rules.length === 0 ? 'empty' : 'ready')
        }}
        onAnnounce={setLiveAnnouncement}
      />

      {/* 模块 3：退信与投诉抑制名单 */}
      <SuppressionListPanel
        copy={copy.suppressions}
        sectionState={suppressionsState}
        items={suppressionItems}
        readOnly={isReadOnly}
        viewportMode={viewportMode}
        onReload={() => void loadSuppressions()}
        onItemRemoved={handleSuppressionItemRemoved}
        onAnnounce={setLiveAnnouncement}
      />
    </div>
  )
}
