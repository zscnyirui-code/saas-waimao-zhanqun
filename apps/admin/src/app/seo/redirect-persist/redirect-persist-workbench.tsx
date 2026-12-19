'use client'

import type { EnabledAdminLocale } from '@platform/i18n'
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import enMessages from './messages.en.json'
import zhMessages from './messages.zh-CN.json'
import { RedirectDeleteDialog } from './redirect-delete-dialog'
import {
  type AnalyzedPersistedRedirectRule,
  analyzePersistedRedirectGraph,
  buildMerchantSiteRedirectsUrl,
  buildPutRedirectsPayload,
  compileRedirectMap,
  createPersistedRedirectRecord,
  DEFAULT_SITE_API_SEGMENT,
  formatPersistValidationError,
  type PersistedRedirectRule,
  parsePersistedRedirectsPayload,
  parseServerLoopRejection,
  type RedirectPersistContext,
  resolveRedirect301,
  STRUCTURED_DATA_RULES,
  sanitizeTimestampDisplay,
  toShortReferenceCode,
  validateRedirectPersistCandidate,
} from './redirect-persist-model'

export type RedirectPersistMode = 'loading' | 'connected' | 'degraded' | 'forbidden' | 'error'

export interface RedirectPersistWorkbenchProps {
  readonly locale: EnabledAdminLocale
  readonly initialContext?: RedirectPersistContext
  readonly siteId?: string
}

export function RedirectPersistWorkbench(props: RedirectPersistWorkbenchProps) {
  const { locale, initialContext, siteId } = props
  const copy = locale === 'en' ? enMessages : zhMessages
  const rawUid = useId().replace(/[^a-zA-Z0-9_-]/g, '')

  const apiSiteSegment = (siteId ?? initialContext?.apiSiteSegment ?? DEFAULT_SITE_API_SEGMENT).trim() || DEFAULT_SITE_API_SEGMENT
  const displayWorkspaceRef = initialContext?.workspaceRef ?? 'WSP-0001'
  const displaySiteRef = toShortReferenceCode(siteId || initialContext?.siteRef, 'SIT', 1)

  const [persistenceMode, setPersistenceMode] = useState<RedirectPersistMode>('loading')
  const [rules, setRules] = useState<PersistedRedirectRule[]>([])
  const [allowedHosts, setAllowedHosts] = useState<string[]>([])
  const [lastUpdatedAt, setLastUpdatedAt] = useState<string | null>(null)

  // 新增 / 编辑表单草稿状态（保存失败时 100% 保留用户输入）
  const [editingRule, setEditingRule] = useState<PersistedRedirectRule | null>(null)
  const [fromInput, setFromInput] = useState('')
  const [toInput, setToInput] = useState('')
  const [invalidField, setInvalidField] = useState<'from' | 'to' | null>(null)
  const [editorError, setEditorError] = useState<string | null>(null)
  const [canRetrySave, setCanRetrySave] = useState(false)
  const [receiptText, setReceiptText] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)

  // 列表检索筛选
  const [searchQuery, setSearchQuery] = useState('')

  // 删除确认原生 <dialog> 状态
  const [deleteTarget, setDeleteTarget] = useState<AnalyzedPersistedRedirectRule | null>(null)
  const [deleting, setDeleting] = useState(false)
  const [deleteError, setDeleteError] = useState<string | null>(null)

  const localSeqRef = useRef(100)
  const fromInputRef = useRef<HTMLInputElement>(null)
  const toInputRef = useRef<HTMLInputElement>(null)

  const loadRules = useCallback(async () => {
    setPersistenceMode('loading')
    try {
      const res = await fetch(buildMerchantSiteRedirectsUrl(apiSiteSegment), {
        method: 'GET',
        cache: 'no-store',
        headers: { Accept: 'application/json' },
      })

      if (res.status === 404 || res.status === 501) {
        setRules([])
        setAllowedHosts([])
        setLastUpdatedAt(null)
        setPersistenceMode('degraded')
        return
      }

      if (res.status === 401 || res.status === 403) {
        setRules([])
        setAllowedHosts([])
        setLastUpdatedAt(null)
        setPersistenceMode('forbidden')
        return
      }

      if (!res.ok) {
        setRules([])
        setAllowedHosts([])
        setPersistenceMode('error')
        return
      }

      const payload: unknown = await res.json().catch(() => null)
      const parsed = parsePersistedRedirectsPayload(payload)
      if (!parsed.ok) {
        setRules([])
        setAllowedHosts([])
        setPersistenceMode('error')
        return
      }

      setRules(parsed.rules)
      setAllowedHosts(parsed.allowedHosts)
      setLastUpdatedAt(parsed.updatedAt)
      setPersistenceMode('connected')
    } catch {
      setRules([])
      setAllowedHosts([])
      setPersistenceMode('error')
    }
  }, [apiSiteSegment])

  // biome-ignore lint/correctness/useExhaustiveDependencies: 父级显式重新传入新 props 对象挂载时同步重置编辑态并拉取最新规则
  useEffect(() => {
    setEditingRule(null)
    setFromInput('')
    setToInput('')
    setInvalidField(null)
    setEditorError(null)
    setCanRetrySave(false)
    setReceiptText(null)
    void loadRules()
  }, [props, loadRules])

  const graph = useMemo(() => analyzePersistedRedirectGraph(rules, { allowedHosts }), [rules, allowedHosts])
  const compiledMap = useMemo(() => compileRedirectMap(rules, { allowedHosts }), [rules, allowedHosts])

  const filteredRules = useMemo(() => {
    const q = searchQuery.trim().toLowerCase()
    if (!q) return graph.rules
    return graph.rules.filter(
      (rule) =>
        rule.from.toLowerCase().includes(q) ||
        rule.to.toLowerCase().includes(q) ||
        rule.finalTarget.toLowerCase().includes(q) ||
        rule.shortRef.toLowerCase().includes(q),
    )
  }, [graph.rules, searchQuery])

  function resetEditorForm() {
    setEditingRule(null)
    setFromInput('')
    setToInput('')
    setInvalidField(null)
    setEditorError(null)
    setCanRetrySave(false)
  }

  function startEditingRule(rule: AnalyzedPersistedRedirectRule) {
    setEditingRule(rule)
    setFromInput(rule.from)
    setToInput(rule.to)
    setInvalidField(null)
    setEditorError(null)
    setCanRetrySave(false)
    setReceiptText(null)
    fromInputRef.current?.focus()
  }

  async function submitCurrentDraft() {
    if (submitting || persistenceMode !== 'connected') return

    setReceiptText(null)
    const check = validateRedirectPersistCandidate(
      {
        from: fromInput,
        to: toInput,
        editingSafeKey: editingRule?.safeKey ?? null,
      },
      rules,
      { allowedHosts },
    )

    if (!check.ok) {
      setInvalidField(check.field)
      setCanRetrySave(false)
      setEditorError(formatPersistValidationError(copy.errors, check.errorCode, check.cyclePath))
      if (check.field === 'from') fromInputRef.current?.focus()
      else toInputRef.current?.focus()
      return
    }

    setInvalidField(null)
    setEditorError(null)
    setCanRetrySave(false)

    const isUpdate = editingRule !== null
    const nextSeq = localSeqRef.current + 1
    const candidateRules: PersistedRedirectRule[] = editingRule
      ? rules.map((r) => (r.safeKey === editingRule.safeKey ? { ...r, from: check.from, to: check.to, statusCode: 301 as const } : r))
      : [
          ...rules,
          createPersistedRedirectRecord(
            {
              apiId: `client-${nextSeq}`,
              from: check.from,
              to: check.to,
            },
            rules.length + 1,
          ),
        ]

    setSubmitting(true)
    try {
      const res = await fetch(buildMerchantSiteRedirectsUrl(apiSiteSegment), {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify(buildPutRedirectsPayload(candidateRules)),
      })

      if (res.status === 401 || res.status === 403) {
        setPersistenceMode('forbidden')
        return
      }

      const payload: unknown = await res.json().catch(() => null)
      const loopRejection = parseServerLoopRejection(res.status, payload)
      if (loopRejection.isLoopError) {
        setInvalidField('to')
        setCanRetrySave(false)
        const loopMessage = loopRejection.cyclePath
          ? copy.errors.SERVER_LOOP_DETECTED.replace('{cycle}', loopRejection.cyclePath.join(' → '))
          : copy.errors.SERVER_LOOP_DETECTED_GENERIC
        setEditorError(loopMessage)
        return
      }

      if (!res.ok) {
        setCanRetrySave(true)
        setEditorError(copy.editor.saveFailedKeepDraft)
        return
      }

      localSeqRef.current = nextSeq
      const parsed = parsePersistedRedirectsPayload(payload)
      const committedRules = parsed.ok ? parsed.rules : candidateRules
      const committedUpdatedAt = (parsed.ok ? parsed.updatedAt : null) ?? sanitizeTimestampDisplay(new Date().toISOString()) ?? 'UTC'

      setRules(committedRules)
      if (parsed.ok && parsed.allowedHosts.length > 0) {
        setAllowedHosts(parsed.allowedHosts)
      }
      setLastUpdatedAt(committedUpdatedAt)

      const receiptTemplate = isUpdate ? copy.receipt.savedUpdate : copy.receipt.savedCreate
      const receipt = receiptTemplate
        .replace('{from}', check.from)
        .replace('{to}', check.to)
        .replace('{count}', String(committedRules.length))
        .replace('{updatedAt}', committedUpdatedAt)

      resetEditorForm()
      setReceiptText(receipt)
    } catch {
      setCanRetrySave(true)
      setEditorError(copy.editor.saveFailedKeepDraft)
    } finally {
      setSubmitting(false)
    }
  }

  function handleFormSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    void submitCurrentDraft()
  }

  async function handleConfirmDelete() {
    if (!deleteTarget || deleting || persistenceMode !== 'connected') return

    setDeleteError(null)
    const target = deleteTarget
    const remainingRules = rules.filter((r) => r.safeKey !== target.safeKey)

    setDeleting(true)
    try {
      const res = await fetch(buildMerchantSiteRedirectsUrl(apiSiteSegment), {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify(buildPutRedirectsPayload(remainingRules)),
      })

      if (res.status === 401 || res.status === 403) {
        setDeleteTarget(null)
        setPersistenceMode('forbidden')
        return
      }

      if (!res.ok) {
        setDeleteError(copy.deleteDialog.deleteFailed)
        return
      }

      const payload: unknown = await res.json().catch(() => null)
      const parsed = parsePersistedRedirectsPayload(payload)
      const committedRules = parsed.ok ? parsed.rules : remainingRules
      const committedUpdatedAt = (parsed.ok ? parsed.updatedAt : null) ?? sanitizeTimestampDisplay(new Date().toISOString()) ?? 'UTC'

      setRules(committedRules)
      setLastUpdatedAt(committedUpdatedAt)
      if (editingRule?.safeKey === target.safeKey) {
        resetEditorForm()
      }
      setDeleteTarget(null)
      setReceiptText(
        copy.receipt.savedDelete.replace('{from}', target.from).replace('{count}', String(committedRules.length)).replace('{updatedAt}', committedUpdatedAt),
      )
    } catch {
      setDeleteError(copy.deleteDialog.deleteFailed)
    } finally {
      setDeleting(false)
    }
  }

  const editorHeadingId = `persist-editor-heading-${rawUid}`
  const fromInputId = `persist-from-${rawUid}`
  const fromHintId = `persist-from-hint-${rawUid}`
  const toInputId = `persist-to-${rawUid}`
  const toHintId = `persist-to-hint-${rawUid}`
  const editorErrorId = `persist-editor-err-${rawUid}`
  const listHeadingId = `persist-list-heading-${rawUid}`
  const searchInputId = `persist-search-${rawUid}`
  const structuredHeadingId = `persist-structured-heading-${rawUid}`

  const modeBadgeLabel =
    persistenceMode === 'connected'
      ? copy.contextBar.modeConnected
      : persistenceMode === 'degraded'
        ? copy.contextBar.modeDegraded
        : persistenceMode === 'forbidden'
          ? copy.contextBar.modeForbidden
          : persistenceMode === 'error'
            ? copy.contextBar.modeError
            : copy.contextBar.modeLoading

  const modeBadgeClass =
    persistenceMode === 'connected'
      ? 'bg-ok-soft text-ok'
      : persistenceMode === 'degraded' || persistenceMode === 'forbidden'
        ? 'bg-warn-soft text-warn'
        : persistenceMode === 'error'
          ? 'bg-danger-soft text-danger'
          : 'bg-surface-muted text-ink-muted'

  return (
    <div data-redirect-persist-workbench="" data-persistence-mode={persistenceMode} className="min-w-0 space-y-6">
      {/* 工作区与站点脱敏短码状态栏 */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-card)] border border-line bg-surface px-4 py-3 shadow-[var(--shadow-card)]">
        <div className="flex flex-wrap items-center gap-4 text-xs text-ink-muted">
          <span>
            {copy.contextBar.workspaceLabel}: <strong className="font-mono text-ink">{displayWorkspaceRef}</strong>
          </span>
          <span>
            {copy.contextBar.siteLabel}: <strong className="font-mono text-ink">{displaySiteRef}</strong>
          </span>
        </div>
        <span className={`inline-flex rounded-[var(--radius-pill)] px-3 py-1 text-xs font-medium ${modeBadgeClass}`}>{modeBadgeLabel}</span>
      </div>

      {/* 404 / 501 服务端持久化未开通诚实降级横幅（0 虚构假规则） */}
      {persistenceMode === 'degraded' ? (
        <div data-persist-banner="degraded" role="status" className="min-w-0 space-y-3 rounded-[var(--radius-card)] border border-warn/40 bg-warn-soft p-5">
          <div className="min-w-0 space-y-1">
            <h2 className="type-h3 font-semibold text-warn [overflow-wrap:anywhere]">{copy.banners.degradedTitle}</h2>
            <p className="type-body text-ink [overflow-wrap:anywhere]">{copy.banners.degradedBody}</p>
          </div>
          <div>
            <Button type="button" variant="outline" data-persist-action="retry-load" onClick={() => void loadRules()} className="min-h-11">
              {copy.banners.retryLoadBtn}
            </Button>
          </div>
        </div>
      ) : null}

      {/* 403 只读角色门禁提示 */}
      {persistenceMode === 'forbidden' ? (
        <div data-persist-banner="forbidden" role="status" className="min-w-0 space-y-1.5 rounded-[var(--radius-card)] border border-warn/40 bg-warn-soft p-5">
          <h2 className="type-h3 font-semibold text-warn [overflow-wrap:anywhere]">{copy.banners.forbiddenTitle}</h2>
          <p className="type-body text-ink [overflow-wrap:anywhere]">{copy.banners.forbiddenBody}</p>
        </div>
      ) : null}

      {/* 500 / 503 / 网络异常读取失败提示 */}
      {persistenceMode === 'error' ? (
        <div
          data-persist-banner="load-error"
          role="alert"
          className="min-w-0 space-y-3 rounded-[var(--radius-card)] border border-danger/40 bg-danger-soft p-5"
        >
          <div className="min-w-0 space-y-1">
            <h2 className="type-h3 font-semibold text-danger [overflow-wrap:anywhere]">{copy.banners.loadErrorTitle}</h2>
            <p className="type-body text-ink [overflow-wrap:anywhere]">{copy.banners.loadErrorBody}</p>
          </div>
          <div>
            <Button type="button" variant="outline" data-persist-action="retry-load" onClick={() => void loadRules()} className="min-h-11">
              {copy.banners.retryLoadBtn}
            </Button>
          </div>
        </div>
      ) : null}

      {/* 加载态占位 */}
      {persistenceMode === 'loading' ? (
        <div aria-busy="true" className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          {[0, 1, 2].map((idx) => (
            <div key={idx} className="h-20 animate-pulse rounded-[var(--radius-card)] border border-line bg-surface-muted motion-reduce:animate-none" />
          ))}
        </div>
      ) : null}

      {persistenceMode === 'connected' ? (
        <>
          {/* 持久化生效概览指标 */}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div data-persist-metric="total" className="min-w-0 rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)]">
              <p className="type-caption text-ink-muted">{copy.metrics.totalLabel}</p>
              <p className="mt-1 type-metric text-brand">{graph.totalCount}</p>
            </div>
            <div data-persist-metric="multi-hop" className="min-w-0 rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)]">
              <p className="type-caption text-ink-muted">{copy.metrics.multiHopLabel}</p>
              <p className={`mt-1 type-metric ${graph.multiHopCount > 0 ? 'text-warn' : 'text-ok'}`}>{graph.multiHopCount}</p>
            </div>
            <div
              data-persist-metric="updated-at"
              className="min-w-0 rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)]"
            >
              <p className="type-caption text-ink-muted">{copy.metrics.updatedAtLabel}</p>
              <p className="mt-1 font-mono text-sm font-semibold text-ink [overflow-wrap:anywhere]">{lastUpdatedAt ?? copy.metrics.notSavedYet}</p>
            </div>
          </div>

          {/* 权威保存回执 */}
          {receiptText ? (
            <div
              data-persist-receipt="saved"
              role="status"
              className="min-w-0 rounded-[var(--radius-card)] border border-ok/30 bg-ok-soft px-4 py-3.5 text-sm font-medium text-ok [overflow-wrap:anywhere]"
            >
              {receiptText}
            </div>
          ) : null}

          {/* 多跳链式提示 */}
          {graph.multiHopCount > 0 ? (
            <div
              data-persist-banner="multi-hop-warning"
              role="status"
              className="min-w-0 space-y-1 rounded-[var(--radius-card)] border border-warn/40 bg-warn-soft p-4"
            >
              <p className="type-body-strong text-warn [overflow-wrap:anywhere]">
                {copy.banners.multiHopTitle.replace('{count}', String(graph.multiHopCount))}
              </p>
              <p className="type-body text-ink [overflow-wrap:anywhere]">{copy.banners.multiHopBody}</p>
            </div>
          ) : null}

          {/* 新增 / 编辑 301 持久化规则表单 */}
          <section
            aria-labelledby={editorHeadingId}
            className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
          >
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-0 flex-1 space-y-1">
                <h2 id={editorHeadingId} className="type-h2 text-ink [overflow-wrap:anywhere]">
                  {editingRule ? copy.editor.editTitle.replace('{ref}', editingRule.shortRef) : copy.editor.createTitle}
                </h2>
                <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.editor.subtitle}</p>
              </div>
              <span className="inline-flex rounded-[var(--radius-pill)] bg-brand-soft px-3 py-1 text-xs font-semibold text-brand">
                {copy.editor.statusBadge}
              </span>
            </div>

            <form data-persist-form="rule-editor" noValidate onSubmit={handleFormSubmit} className="min-w-0 space-y-4">
              <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                <div className="min-w-0 space-y-1.5">
                  <label htmlFor={fromInputId} className="block text-sm font-medium text-ink">
                    {copy.editor.fromLabel}
                  </label>
                  <input
                    ref={fromInputRef}
                    id={fromInputId}
                    type="text"
                    data-persist-field="from"
                    value={fromInput}
                    disabled={submitting}
                    placeholder={copy.editor.fromPlaceholder}
                    aria-invalid={invalidField === 'from' ? 'true' : undefined}
                    aria-describedby={editorError && invalidField === 'from' ? `${fromHintId} ${editorErrorId}` : fromHintId}
                    onChange={(e) => {
                      setFromInput(e.target.value)
                      if (invalidField === 'from') setInvalidField(null)
                    }}
                    className="ui-interactive min-h-11 w-full min-w-0 rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2 font-mono text-sm text-ink placeholder:text-ink-subtle aria-[invalid=true]:border-danger"
                  />
                  <p id={fromHintId} className="type-caption text-ink-muted [overflow-wrap:anywhere]">
                    {copy.editor.fromHint}
                  </p>
                </div>

                <div className="min-w-0 space-y-1.5">
                  <label htmlFor={toInputId} className="block text-sm font-medium text-ink">
                    {copy.editor.toLabel}
                  </label>
                  <input
                    ref={toInputRef}
                    id={toInputId}
                    type="text"
                    data-persist-field="to"
                    value={toInput}
                    disabled={submitting}
                    placeholder={copy.editor.toPlaceholder}
                    aria-invalid={invalidField === 'to' ? 'true' : undefined}
                    aria-describedby={editorError && invalidField === 'to' ? `${toHintId} ${editorErrorId}` : toHintId}
                    onChange={(e) => {
                      setToInput(e.target.value)
                      if (invalidField === 'to') setInvalidField(null)
                    }}
                    className="ui-interactive min-h-11 w-full min-w-0 rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2 font-mono text-sm text-ink placeholder:text-ink-subtle aria-[invalid=true]:border-danger"
                  />
                  <p id={toHintId} className="type-caption text-ink-muted [overflow-wrap:anywhere]">
                    {copy.editor.toHint}
                  </p>
                </div>
              </div>

              {editorError ? (
                <div
                  id={editorErrorId}
                  data-persist-error="editor"
                  role="alert"
                  className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft p-3.5 text-sm text-danger"
                >
                  <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{editorError}</span>
                  {canRetrySave ? (
                    <Button
                      type="button"
                      variant="outline"
                      data-persist-action="retry-save"
                      disabled={submitting}
                      onClick={() => void submitCurrentDraft()}
                      className="min-h-11 shrink-0"
                    >
                      {copy.editor.retrySaveBtn}
                    </Button>
                  ) : null}
                </div>
              ) : null}

              <div className="flex flex-wrap items-center gap-2.5 pt-1">
                <Button type="submit" data-persist-action="submit-rule" disabled={submitting} className="ui-press-primary min-h-11">
                  {submitting ? copy.editor.submittingBtn : editingRule ? copy.editor.submitUpdateBtn : copy.editor.submitCreateBtn}
                </Button>
                {editingRule ? (
                  <Button
                    type="button"
                    variant="outline"
                    data-persist-action="cancel-edit"
                    disabled={submitting}
                    onClick={resetEditorForm}
                    className="min-h-11"
                  >
                    {copy.editor.cancelEditBtn}
                  </Button>
                ) : (
                  <Button type="button" variant="outline" data-persist-action="reset-form" disabled={submitting} onClick={resetEditorForm} className="min-h-11">
                    {copy.editor.resetBtn}
                  </Button>
                )}
              </div>
            </form>
          </section>

          {/* 已生效 301 重定向规则清单（1440 桌面语义化表格 + 390 移动卡片） */}
          <section
            data-persist-rules-section=""
            aria-labelledby={listHeadingId}
            className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
          >
            <div className="flex flex-wrap items-end justify-between gap-3">
              <h2 id={listHeadingId} className="type-h2 text-ink [overflow-wrap:anywhere]">
                {copy.rulesList.sectionTitle}
              </h2>

              <search className="flex min-w-0 flex-wrap items-center gap-2">
                <label htmlFor={searchInputId} className="sr-only">
                  {copy.rulesList.searchLabel}
                </label>
                <input
                  id={searchInputId}
                  type="search"
                  data-persist-field="search"
                  value={searchQuery}
                  placeholder={copy.rulesList.searchPlaceholder}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  className="ui-interactive min-h-11 w-full min-w-0 rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2 text-sm text-ink placeholder:text-ink-subtle sm:w-64"
                />
                {searchQuery.trim() ? (
                  <Button type="button" variant="outline" data-persist-action="clear-search" onClick={() => setSearchQuery('')} className="min-h-11">
                    {copy.rulesList.clearSearchBtn}
                  </Button>
                ) : null}
              </search>
            </div>

            {filteredRules.length === 0 ? (
              <p className="rounded-[var(--radius-control)] border border-line bg-canvas px-4 py-8 text-center text-sm text-ink-muted [overflow-wrap:anywhere]">
                {rules.length === 0 ? copy.rulesList.emptyRules : copy.rulesList.emptyFiltered}
              </p>
            ) : (
              <>
                {/* 桌面端 1440px 语义化表格 */}
                <div className="hidden overflow-x-auto md:block">
                  <table data-persist-table="redirects" className="w-full min-w-0 border-collapse text-left text-sm">
                    <caption className="sr-only">{copy.rulesList.tableCaption}</caption>
                    <thead>
                      <tr className="border-b border-line bg-canvas text-xs font-semibold text-ink-muted">
                        <th scope="col" className="px-3 py-3">
                          {copy.rulesList.colRef}
                        </th>
                        <th scope="col" className="px-3 py-3">
                          {copy.rulesList.colFrom}
                        </th>
                        <th scope="col" className="px-3 py-3">
                          {copy.rulesList.colTo}
                        </th>
                        <th scope="col" className="px-3 py-3">
                          {copy.rulesList.colCompiled}
                        </th>
                        <th scope="col" className="px-3 py-3 text-right">
                          {copy.rulesList.colActions}
                        </th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-line">
                      {filteredRules.map((rule) => {
                        const resolved = resolveRedirect301(compiledMap, rule.from)
                        const compiledLocation = resolved.matched ? resolved.location : rule.finalTarget
                        return (
                          <tr key={rule.safeKey} data-slot="redirect-row" data-rule-from={rule.from} className="hover:bg-surface-hover">
                            <td className="px-3 py-3 align-top font-mono text-xs text-ink-muted">
                              <div className="space-y-1">
                                <span className="block font-semibold text-ink">{rule.shortRef}</span>
                                <span className="inline-flex rounded-[var(--radius-pill)] bg-brand-soft px-2 py-0.5 text-xs font-medium text-brand">
                                  {copy.rulesList.status301Tag}
                                </span>
                              </div>
                            </td>
                            <td className="max-w-xs px-3 py-3 align-top font-mono text-sm text-ink [overflow-wrap:anywhere]">{rule.from}</td>
                            <td className="max-w-xs px-3 py-3 align-top font-mono text-sm text-ink [overflow-wrap:anywhere]">{rule.to}</td>
                            <td className="max-w-xs px-3 py-3 align-top">
                              <div className="min-w-0 space-y-1">
                                <span className="block font-mono text-sm text-ink [overflow-wrap:anywhere]">{compiledLocation}</span>
                                <span
                                  className={`inline-flex rounded-[var(--radius-pill)] px-2 py-0.5 text-xs font-medium ${
                                    rule.isMultiHop ? 'bg-warn-soft text-warn' : 'bg-ok-soft text-ok'
                                  }`}
                                >
                                  {rule.isMultiHop ? copy.rulesList.multiHopTag.replace('{hops}', String(rule.hops)) : copy.rulesList.directHopTag}
                                </span>
                              </div>
                            </td>
                            <td className="px-3 py-3 align-top text-right">
                              <div className="inline-flex flex-wrap justify-end gap-2">
                                <Button
                                  type="button"
                                  variant="outline"
                                  data-persist-action="edit-rule"
                                  onClick={() => startEditingRule(rule)}
                                  className="min-h-11"
                                >
                                  {copy.rulesList.editBtn}
                                </Button>
                                <Button
                                  type="button"
                                  variant="outline"
                                  data-persist-action="delete-rule"
                                  onClick={() => {
                                    setDeleteError(null)
                                    setDeleteTarget(rule)
                                  }}
                                  className="min-h-11 text-danger hover:bg-danger-soft"
                                >
                                  {copy.rulesList.deleteBtn}
                                </Button>
                              </div>
                            </td>
                          </tr>
                        )
                      })}
                    </tbody>
                  </table>
                </div>

                {/* 移动端 390px 卡片清单（零横向溢出） */}
                <ul data-persist-cards="redirects" className="min-w-0 space-y-3 md:hidden">
                  {filteredRules.map((rule) => {
                    const resolved = resolveRedirect301(compiledMap, rule.from)
                    const compiledLocation = resolved.matched ? resolved.location : rule.finalTarget
                    return (
                      <li
                        key={rule.safeKey}
                        data-slot="redirect-card"
                        className="min-w-0 space-y-3 rounded-[var(--radius-control)] border border-line bg-canvas p-4"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="font-mono text-xs font-semibold text-ink">{rule.shortRef}</span>
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="inline-flex rounded-[var(--radius-pill)] bg-brand-soft px-2.5 py-0.5 text-xs font-medium text-brand">
                              {copy.rulesList.status301Tag}
                            </span>
                            <span
                              className={`inline-flex rounded-[var(--radius-pill)] px-2.5 py-0.5 text-xs font-medium ${
                                rule.isMultiHop ? 'bg-warn-soft text-warn' : 'bg-ok-soft text-ok'
                              }`}
                            >
                              {rule.isMultiHop ? copy.rulesList.multiHopTag.replace('{hops}', String(rule.hops)) : copy.rulesList.directHopTag}
                            </span>
                          </div>
                        </div>

                        <dl className="min-w-0 space-y-2 text-sm">
                          <div className="min-w-0">
                            <dt className="text-xs text-ink-muted">{copy.rulesList.colFrom}</dt>
                            <dd className="font-mono text-ink [overflow-wrap:anywhere]">{rule.from}</dd>
                          </div>
                          <div className="min-w-0">
                            <dt className="text-xs text-ink-muted">{copy.rulesList.colTo}</dt>
                            <dd className="font-mono text-ink [overflow-wrap:anywhere]">{rule.to}</dd>
                          </div>
                          <div className="min-w-0">
                            <dt className="text-xs text-ink-muted">{copy.rulesList.colCompiled}</dt>
                            <dd className="font-mono text-ink [overflow-wrap:anywhere]">{compiledLocation}</dd>
                          </div>
                        </dl>

                        <div className="flex flex-wrap items-center gap-2 border-t border-line pt-3">
                          <Button
                            type="button"
                            variant="outline"
                            data-persist-action="edit-rule-mobile"
                            onClick={() => startEditingRule(rule)}
                            className="min-h-11 flex-1"
                          >
                            {copy.rulesList.editBtn}
                          </Button>
                          <Button
                            type="button"
                            variant="outline"
                            data-persist-action="delete-rule-mobile"
                            onClick={() => {
                              setDeleteError(null)
                              setDeleteTarget(rule)
                            }}
                            className="min-h-11 flex-1 text-danger hover:bg-danger-soft"
                          >
                            {copy.rulesList.deleteBtn}
                          </Button>
                        </div>
                      </li>
                    )
                  })}
                </ul>
              </>
            )}
          </section>
        </>
      ) : null}

      {/* 站点结构化数据（JSON-LD）生成规则核对表（严格只读：0 可编辑输入控件） */}
      <section
        data-structured-data-section=""
        aria-labelledby={structuredHeadingId}
        className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
      >
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 flex-1 space-y-1">
            <h2 id={structuredHeadingId} className="type-h2 text-ink [overflow-wrap:anywhere]">
              {copy.structuredData.sectionTitle}
            </h2>
            <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.structuredData.subtitle}</p>
          </div>
          <span
            data-structured-readonly-badge=""
            className="inline-flex shrink-0 rounded-[var(--radius-pill)] border border-line bg-canvas px-3 py-1 text-xs font-semibold text-ink-muted"
          >
            {copy.structuredData.readonlyBadge}
          </span>
        </div>

        <div className="min-w-0 rounded-[var(--radius-control)] border border-info/30 bg-info-soft p-3.5 text-sm text-ink [overflow-wrap:anywhere]">
          {copy.structuredData.offersPolicyCallout}
        </div>

        {/* 桌面端只读语义化表格 */}
        <div className="hidden overflow-x-auto md:block">
          <table data-structured-data-table="" className="w-full min-w-0 border-collapse text-left text-sm">
            <caption className="sr-only">{copy.structuredData.tableCaption}</caption>
            <thead>
              <tr className="border-b border-line bg-canvas text-xs font-semibold text-ink-muted">
                <th scope="col" className="px-3 py-3">
                  {copy.structuredData.colPageScope}
                </th>
                <th scope="col" className="px-3 py-3">
                  {copy.structuredData.colSchemaType}
                </th>
                <th scope="col" className="px-3 py-3">
                  {copy.structuredData.colFactSource}
                </th>
                <th scope="col" className="px-3 py-3">
                  {copy.structuredData.colOmissionRule}
                </th>
                <th scope="col" className="px-3 py-3">
                  {copy.structuredData.colControlMode}
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {STRUCTURED_DATA_RULES.map((item) => {
                const rowCopy = copy.structuredData.rows[item.id]
                return (
                  <tr key={item.id} data-structured-rule-id={item.id} className="align-top">
                    <td className="px-3 py-3 font-medium text-ink [overflow-wrap:anywhere]">{rowCopy.pageScope}</td>
                    <td className="px-3 py-3 font-mono text-xs font-semibold text-brand">{item.schemaType}</td>
                    <td className="px-3 py-3 text-ink-muted [overflow-wrap:anywhere]">{rowCopy.factSource}</td>
                    <td className="px-3 py-3 text-ink [overflow-wrap:anywhere]">{rowCopy.omissionRule}</td>
                    <td className="px-3 py-3">
                      <span className="inline-flex rounded-[var(--radius-pill)] bg-surface-muted px-2.5 py-0.5 text-xs font-medium text-ink-muted">
                        {copy.structuredData.readonlyModeValue}
                      </span>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>

        {/* 移动端 390px 只读规则卡片 */}
        <ul data-structured-data-cards="" className="min-w-0 space-y-3 md:hidden">
          {STRUCTURED_DATA_RULES.map((item) => {
            const rowCopy = copy.structuredData.rows[item.id]
            return (
              <li key={item.id} className="min-w-0 space-y-2.5 rounded-[var(--radius-control)] border border-line bg-canvas p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-mono text-xs font-semibold text-brand">{item.schemaType}</span>
                  <span className="inline-flex rounded-[var(--radius-pill)] bg-surface-muted px-2.5 py-0.5 text-xs font-medium text-ink-muted">
                    {copy.structuredData.readonlyModeValue}
                  </span>
                </div>
                <dl className="min-w-0 space-y-2 text-sm">
                  <div className="min-w-0">
                    <dt className="text-xs text-ink-muted">{copy.structuredData.colPageScope}</dt>
                    <dd className="font-medium text-ink [overflow-wrap:anywhere]">{rowCopy.pageScope}</dd>
                  </div>
                  <div className="min-w-0">
                    <dt className="text-xs text-ink-muted">{copy.structuredData.colFactSource}</dt>
                    <dd className="text-ink-muted [overflow-wrap:anywhere]">{rowCopy.factSource}</dd>
                  </div>
                  <div className="min-w-0">
                    <dt className="text-xs text-ink-muted">{copy.structuredData.colOmissionRule}</dt>
                    <dd className="text-ink [overflow-wrap:anywhere]">{rowCopy.omissionRule}</dd>
                  </div>
                </dl>
              </li>
            )
          })}
        </ul>
      </section>

      <RedirectDeleteDialog
        copy={copy.deleteDialog}
        target={deleteTarget}
        deleting={deleting}
        deleteError={deleteError}
        onCancel={() => {
          if (!deleting) {
            setDeleteTarget(null)
            setDeleteError(null)
          }
        }}
        onConfirm={() => void handleConfirmDelete()}
      />
    </div>
  )
}
