'use client'

import type { EnabledAdminLocale } from '@platform/i18n'
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import enMessages from './messages.en.json'
import zhMessages from './messages.zh-CN.json'
import { RedirectsBatchPanel } from './redirects-batch-panel'
import { RedirectsDeleteDialog } from './redirects-delete-dialog'
import {
  type AnalyzedRedirectRule,
  analyzeRedirectGraph,
  type BatchAcceptedItem,
  buildSiteRedirectsUrl,
  createClientRedirectRecord,
  DEFAULT_SITE_API_SEGMENT,
  formatRedirectValidationError,
  parseRedirectsListPayload,
  type RedirectRuleRecord,
  type RedirectStatusCode,
  type RedirectsWorkspaceContext,
  toShortReferenceCode,
  validateRedirectCandidate,
} from './redirects-model'
import { RedirectsSimulatorPanel } from './redirects-simulator-panel'

export type PersistenceMode = 'loading' | 'connected' | 'local-draft' | 'error' | 'forbidden'
type FilterMode = 'all' | '301' | '302' | 'chains'

export interface RedirectsWorkbenchProps {
  readonly locale: EnabledAdminLocale
  readonly initialContext?: RedirectsWorkspaceContext
  readonly siteId?: string
}

export function RedirectsWorkbench(props: RedirectsWorkbenchProps) {
  const { locale, initialContext, siteId } = props
  const copy = locale === 'en' ? enMessages : zhMessages
  const rawUid = useId().replace(/[^a-zA-Z0-9_-]/g, '')

  const apiSiteSegment = (siteId ?? initialContext?.apiSiteSegment ?? DEFAULT_SITE_API_SEGMENT).trim() || DEFAULT_SITE_API_SEGMENT
  const displayWorkspaceRef = initialContext?.workspaceRef ?? 'WSP-0001'
  const displaySiteRef = toShortReferenceCode(siteId || initialContext?.siteRef, 'SIT', 1)

  const [persistenceMode, setPersistenceMode] = useState<PersistenceMode>('loading')
  const [loadErrorMsg, setLoadErrorMsg] = useState<string | null>(null)
  const [rules, setRules] = useState<RedirectRuleRecord[]>([])
  const [allowedHosts, setAllowedHosts] = useState<string[]>([])

  // 表单状态（新增 / 编辑）
  const [editingRule, setEditingRule] = useState<RedirectRuleRecord | null>(null)
  const [fromInput, setFromInput] = useState('')
  const [toInput, setToInput] = useState('')
  const [statusCode, setStatusCode] = useState<RedirectStatusCode>(301)
  const [invalidField, setInvalidField] = useState<'from' | 'to' | 'statusCode' | null>(null)
  const [editorError, setEditorError] = useState<string | null>(null)
  const [editorReceipt, setEditorReceipt] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)

  // 筛选状态
  const [filterQuery, setFilterQuery] = useState('')
  const [filterMode, setFilterMode] = useState<FilterMode>('all')

  // 删除确认弹窗状态
  const [deleteTarget, setDeleteTarget] = useState<AnalyzedRedirectRule | null>(null)
  const [deleting, setDeleting] = useState(false)
  const [deleteError, setDeleteError] = useState<string | null>(null)

  // 批量提交状态
  const [batchCommitting, setBatchCommitting] = useState(false)

  const localSeqRef = useRef(100)
  const fromInputRef = useRef<HTMLInputElement>(null)
  const toInputRef = useRef<HTMLInputElement>(null)

  const loadRules = useCallback(async () => {
    setPersistenceMode('loading')
    setLoadErrorMsg(null)
    try {
      const res = await fetch(buildSiteRedirectsUrl(apiSiteSegment), {
        method: 'GET',
        cache: 'no-store',
        headers: { Accept: 'application/json' },
      })

      if (res.status === 404 || res.status === 501) {
        setRules([])
        setAllowedHosts([])
        setPersistenceMode('local-draft')
        return
      }
      if (res.status === 401 || res.status === 403) {
        setRules([])
        setPersistenceMode('forbidden')
        setLoadErrorMsg(copy.banners.forbiddenBody)
        return
      }
      if (!res.ok) {
        setPersistenceMode('error')
        setLoadErrorMsg(copy.banners.loadErrorBody)
        return
      }

      const payload: unknown = await res.json().catch(() => null)
      const parsed = parseRedirectsListPayload(payload)
      if (!parsed.ok) {
        setPersistenceMode('error')
        setLoadErrorMsg(copy.banners.loadErrorBody)
        return
      }

      setRules(parsed.rules)
      setAllowedHosts(parsed.allowedHosts)
      setPersistenceMode('connected')
    } catch {
      setPersistenceMode('error')
      setLoadErrorMsg(copy.banners.loadErrorBody)
    }
  }, [apiSiteSegment, copy.banners.forbiddenBody, copy.banners.loadErrorBody])

  // biome-ignore lint/correctness/useExhaustiveDependencies: 当父级显式重新挂载传入新 props 对象时同步重置编辑态并拉取最新列表
  useEffect(() => {
    setEditingRule(null)
    setFromInput('')
    setToInput('')
    setStatusCode(301)
    setInvalidField(null)
    setEditorError(null)
    setEditorReceipt(null)
    void loadRules()
  }, [props, loadRules])

  const graph = useMemo(() => analyzeRedirectGraph(rules, { allowedHosts }), [rules, allowedHosts])

  const filteredRules = useMemo(() => {
    const q = filterQuery.trim().toLowerCase()
    return graph.rules.filter((rule) => {
      if (filterMode === '301' && rule.statusCode !== 301) return false
      if (filterMode === '302' && rule.statusCode !== 302) return false
      if (filterMode === 'chains' && !rule.isMultiHop) return false
      if (!q) return true
      return (
        rule.from.toLowerCase().includes(q) ||
        rule.to.toLowerCase().includes(q) ||
        rule.finalTarget.toLowerCase().includes(q) ||
        rule.shortRef.toLowerCase().includes(q)
      )
    })
  }, [graph.rules, filterMode, filterQuery])

  function resetEditorForm() {
    setEditingRule(null)
    setFromInput('')
    setToInput('')
    setStatusCode(301)
    setInvalidField(null)
    setEditorError(null)
  }

  function startEditingRule(rule: AnalyzedRedirectRule) {
    setEditingRule(rule)
    setFromInput(rule.from)
    setToInput(rule.to)
    setStatusCode(rule.statusCode)
    setInvalidField(null)
    setEditorError(null)
    setEditorReceipt(null)
    fromInputRef.current?.focus()
  }

  function applyLocalUpsert(nextFrom: string, nextTo: string, nextCode: RedirectStatusCode, targetEdit: RedirectRuleRecord | null) {
    if (targetEdit) {
      setRules((prev) => prev.map((r) => (r.safeKey === targetEdit.safeKey ? { ...r, from: nextFrom, to: nextTo, statusCode: nextCode } : r)))
    } else {
      localSeqRef.current += 1
      const created = createClientRedirectRecord(
        {
          apiId: `draft-${localSeqRef.current}`,
          from: nextFrom,
          to: nextTo,
          statusCode: nextCode,
        },
        localSeqRef.current,
      )
      setRules((prev) => [...prev, created])
    }
  }

  async function handleEditorSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (submitting || (persistenceMode !== 'connected' && persistenceMode !== 'local-draft')) return

    setEditorReceipt(null)
    const check = validateRedirectCandidate(
      {
        from: fromInput,
        to: toInput,
        statusCode,
        editingSafeKey: editingRule?.safeKey ?? null,
      },
      rules,
      { allowedHosts },
    )

    if (!check.ok) {
      setInvalidField(check.field)
      setEditorError(formatRedirectValidationError(copy.errors, check.errorCode, check.cyclePath))
      if (check.field === 'from') fromInputRef.current?.focus()
      else if (check.field === 'to') toInputRef.current?.focus()
      return
    }

    setInvalidField(null)
    setEditorError(null)

    const isUpdate = editingRule !== null
    const fmtReceipt = (template: string) => template.replace('{from}', check.from).replace('{to}', check.to).replace('{code}', String(check.statusCode))

    if (persistenceMode === 'local-draft') {
      applyLocalUpsert(check.from, check.to, check.statusCode, editingRule)
      resetEditorForm()
      setEditorReceipt(fmtReceipt(isUpdate ? copy.editor.receiptDraftUpdate : copy.editor.receiptDraftCreate))
      return
    }

    setSubmitting(true)
    try {
      const res = await fetch(buildSiteRedirectsUrl(apiSiteSegment), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({
          mode: isUpdate ? 'update' : 'create',
          ...(editingRule ? { id: editingRule.apiId, previousFrom: editingRule.from } : {}),
          from: check.from,
          to: check.to,
          statusCode: check.statusCode,
        }),
      })

      if (res.status === 404 || res.status === 501) {
        setPersistenceMode('local-draft')
        applyLocalUpsert(check.from, check.to, check.statusCode, editingRule)
        resetEditorForm()
        setEditorReceipt(fmtReceipt(isUpdate ? copy.editor.receiptDraftUpdate : copy.editor.receiptDraftCreate))
        return
      }

      if (!res.ok) {
        setEditorError(res.status === 400 && check.statusCode === 302 ? copy.editor.only301 : copy.editor.saveFailedServer)
        return
      }

      const payload: unknown = await res.json().catch(() => null)
      const parsed = parseRedirectsListPayload(payload)
      if (parsed.ok && parsed.rules.length > 0) {
        setRules(parsed.rules)
      } else {
        applyLocalUpsert(check.from, check.to, check.statusCode, editingRule)
      }

      resetEditorForm()
      setEditorReceipt(fmtReceipt(isUpdate ? copy.editor.receiptPersistedUpdate : copy.editor.receiptPersistedCreate))
    } catch {
      setEditorError(copy.editor.saveFailedServer)
    } finally {
      setSubmitting(false)
    }
  }

  async function handleFlattenRule(rule: AnalyzedRedirectRule) {
    if (submitting || !rule.isMultiHop || rule.finalTarget === rule.to) return
    setEditorError(null)
    setEditorReceipt(null)

    const check = validateRedirectCandidate(
      {
        from: rule.from,
        to: rule.finalTarget,
        statusCode: rule.statusCode,
        editingSafeKey: rule.safeKey,
      },
      rules,
      { allowedHosts },
    )
    if (!check.ok) {
      setEditorError(formatRedirectValidationError(copy.errors, check.errorCode, check.cyclePath))
      return
    }

    const fmtFlatten = (tpl: string) => tpl.replace('{from}', check.from).replace('{to}', check.to)

    if (persistenceMode === 'local-draft') {
      applyLocalUpsert(check.from, check.to, check.statusCode, rule)
      setEditorReceipt(fmtFlatten(copy.editor.receiptDraftFlatten))
      return
    }

    setSubmitting(true)
    try {
      const res = await fetch(buildSiteRedirectsUrl(apiSiteSegment), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({
          mode: 'update',
          id: rule.apiId,
          previousFrom: rule.from,
          from: check.from,
          to: check.to,
          statusCode: check.statusCode,
        }),
      })

      if (res.status === 404 || res.status === 501) {
        setPersistenceMode('local-draft')
        applyLocalUpsert(check.from, check.to, check.statusCode, rule)
        setEditorReceipt(fmtFlatten(copy.editor.receiptDraftFlatten))
        return
      }
      if (!res.ok) {
        setEditorError(copy.editor.saveFailedServer)
        return
      }

      const payload: unknown = await res.json().catch(() => null)
      const parsed = parseRedirectsListPayload(payload)
      if (parsed.ok && parsed.rules.length > 0) {
        setRules(parsed.rules)
      } else {
        applyLocalUpsert(check.from, check.to, check.statusCode, rule)
      }
      setEditorReceipt(fmtFlatten(copy.editor.receiptPersistedFlatten))
    } catch {
      setEditorError(copy.editor.saveFailedServer)
    } finally {
      setSubmitting(false)
    }
  }

  async function handleConfirmDelete() {
    if (!deleteTarget || deleting) return
    setDeleteError(null)
    const target = deleteTarget

    if (persistenceMode === 'local-draft') {
      setRules((prev) => prev.filter((r) => r.safeKey !== target.safeKey))
      if (editingRule?.safeKey === target.safeKey) resetEditorForm()
      setDeleteTarget(null)
      setEditorReceipt(copy.editor.receiptDraftDelete.replace('{from}', target.from))
      return
    }

    setDeleting(true)
    try {
      const res = await fetch(buildSiteRedirectsUrl(apiSiteSegment), {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ id: target.apiId, from: target.from }),
      })

      if (res.status === 404 || res.status === 501) {
        setPersistenceMode('local-draft')
        setRules((prev) => prev.filter((r) => r.safeKey !== target.safeKey))
        if (editingRule?.safeKey === target.safeKey) resetEditorForm()
        setDeleteTarget(null)
        setEditorReceipt(copy.editor.receiptDraftDelete.replace('{from}', target.from))
        return
      }

      if (!res.ok) {
        setDeleteError(copy.deleteDialog.deleteFailed)
        return
      }

      const payload: unknown = await res.json().catch(() => null)
      const parsed = parseRedirectsListPayload(payload)
      if (parsed.ok && Array.isArray((payload as { rules?: unknown })?.rules)) {
        setRules(parsed.rules)
      } else {
        setRules((prev) => prev.filter((r) => r.safeKey !== target.safeKey))
      }

      if (editingRule?.safeKey === target.safeKey) resetEditorForm()
      setDeleteTarget(null)
      setEditorReceipt(copy.editor.receiptPersistedDelete.replace('{from}', target.from))
    } catch {
      setDeleteError(copy.deleteDialog.deleteFailed)
    } finally {
      setDeleting(false)
    }
  }

  async function handleCommitBatch(items: readonly BatchAcceptedItem[]): Promise<{ ok: true; receipt: string } | { ok: false; error: string }> {
    if (items.length === 0) return { ok: false, error: copy.batch.emptyInputAlert }

    const appendLocally = () => {
      setRules((prev) => {
        const next = [...prev]
        for (const item of items) {
          localSeqRef.current += 1
          next.push(
            createClientRedirectRecord(
              {
                apiId: `batch-${localSeqRef.current}`,
                from: item.from,
                to: item.to,
                statusCode: item.statusCode,
              },
              localSeqRef.current,
            ),
          )
        }
        return next
      })
    }

    if (persistenceMode === 'local-draft') {
      appendLocally()
      return {
        ok: true,
        receipt: copy.batch.batchCommittedDraft.replace('{count}', String(items.length)),
      }
    }

    setBatchCommitting(true)
    try {
      const res = await fetch(buildSiteRedirectsUrl(apiSiteSegment), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({
          mode: 'batch',
          items: items.map(({ from, to, statusCode: code }) => ({ from, to, statusCode: code })),
        }),
      })

      if (res.status === 404 || res.status === 501) {
        setPersistenceMode('local-draft')
        appendLocally()
        return {
          ok: true,
          receipt: copy.batch.batchCommittedDraft.replace('{count}', String(items.length)),
        }
      }

      if (!res.ok) {
        return { ok: false, error: copy.batch.batchCommitFailed }
      }

      const payload: unknown = await res.json().catch(() => null)
      const parsed = parseRedirectsListPayload(payload)
      if (parsed.ok && parsed.rules.length > 0) {
        setRules(parsed.rules)
      } else {
        appendLocally()
      }

      return {
        ok: true,
        receipt: copy.batch.batchCommittedPersisted.replace('{count}', String(items.length)),
      }
    } catch {
      return { ok: false, error: copy.batch.batchCommitFailed }
    } finally {
      setBatchCommitting(false)
    }
  }

  const editorHeadingId = `editor-heading-${rawUid}`
  const fromInputId = `redirect-from-${rawUid}`
  const fromHintId = `redirect-from-hint-${rawUid}`
  const toInputId = `redirect-to-${rawUid}`
  const toHintId = `redirect-to-hint-${rawUid}`
  const editorErrorId = `redirect-editor-err-${rawUid}`
  const filterHeadingId = `filter-heading-${rawUid}`
  const filterInputId = `filter-query-${rawUid}`

  const modeBadgeLabel =
    persistenceMode === 'connected'
      ? copy.contextBar.modeConnected
      : persistenceMode === 'local-draft'
        ? copy.contextBar.modeLocalDraft
        : persistenceMode === 'forbidden'
          ? copy.contextBar.modeForbidden
          : persistenceMode === 'error'
            ? copy.contextBar.modeError
            : copy.contextBar.modeLoading

  const modeBadgeClass =
    persistenceMode === 'connected'
      ? 'bg-ok-soft text-ok'
      : persistenceMode === 'local-draft'
        ? 'bg-warn-soft text-warn'
        : persistenceMode === 'forbidden' || persistenceMode === 'error'
          ? 'bg-danger-soft text-danger'
          : 'bg-surface-muted text-ink-muted'

  const canInteractWithRules = persistenceMode === 'connected' || persistenceMode === 'local-draft'

  return (
    <div data-seo-redirects-workbench="" data-persistence-mode={persistenceMode} className="min-w-0 space-y-6">
      {/* 工作区与站点脱敏上下文状态栏 */}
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

      {/* 404 / 501 后端未接通诚实降级提示（绝不伪造已落库） */}
      {persistenceMode === 'local-draft' ? (
        <div
          data-redirects-banner="degraded-local-draft"
          role="status"
          className="min-w-0 space-y-1.5 rounded-[var(--radius-card)] border border-warn/40 bg-warn-soft p-4"
        >
          <p className="type-body-strong text-warn [overflow-wrap:anywhere]">{copy.banners.degradedTitle}</p>
          <p className="type-body text-ink [overflow-wrap:anywhere]">{copy.banners.degradedBody}</p>
        </div>
      ) : null}

      {/* 401 / 403 / 500 / 503 读取失败或无权限提示 */}
      {persistenceMode === 'error' || persistenceMode === 'forbidden' ? (
        <div
          data-redirects-banner="load-error"
          role="alert"
          className="min-w-0 space-y-3 rounded-[var(--radius-card)] border border-danger/40 bg-danger-soft p-5"
        >
          <div className="min-w-0 space-y-1">
            <h2 className="type-h3 font-semibold text-danger [overflow-wrap:anywhere]">
              {persistenceMode === 'forbidden' ? copy.banners.forbiddenTitle : copy.banners.loadErrorTitle}
            </h2>
            <p className="type-body text-ink [overflow-wrap:anywhere]">{loadErrorMsg ?? copy.banners.loadErrorBody}</p>
          </div>
          <div>
            <Button type="button" variant="outline" data-redirects-action="retry-load" onClick={() => void loadRules()} className="min-h-11">
              {copy.banners.retryAction}
            </Button>
          </div>
        </div>
      ) : null}

      {persistenceMode === 'loading' ? (
        <div aria-busy="true" className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          {[0, 1, 2, 3].map((idx) => (
            <div key={idx} className="h-20 animate-pulse rounded-[var(--radius-card)] border border-line bg-surface-muted motion-reduce:animate-none" />
          ))}
        </div>
      ) : null}

      {canInteractWithRules ? (
        <>
          {/* 图概览指标卡片 */}
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <div className="min-w-0 rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)]">
              <p className="type-caption text-ink-muted">{copy.metrics.totalLabel}</p>
              <p className="mt-1 type-metric text-ink">{graph.totalCount}</p>
            </div>
            <div className="min-w-0 rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)]">
              <p className="type-caption text-ink-muted">{copy.metrics.permanentLabel}</p>
              <p className="mt-1 type-metric text-brand">{graph.permanentCount}</p>
            </div>
            <div className="min-w-0 rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)]">
              <p className="type-caption text-ink-muted">{copy.metrics.temporaryLabel}</p>
              <p className="mt-1 type-metric text-ink">{graph.temporaryCount}</p>
            </div>
            <div className="min-w-0 rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)]">
              <p className="type-caption text-ink-muted">{copy.metrics.multiHopLabel}</p>
              <p className={`mt-1 type-metric ${graph.multiHopCount > 0 ? 'text-warn' : 'text-ok'}`}>{graph.multiHopCount}</p>
            </div>
          </div>

          {/* 多跳链式重定向全局告警横幅 */}
          {graph.multiHopCount > 0 ? (
            <div
              data-redirects-banner="multi-hop-warning"
              role="status"
              className="min-w-0 space-y-1 rounded-[var(--radius-card)] border border-warn/40 bg-warn-soft p-4"
            >
              <p className="type-body-strong text-warn [overflow-wrap:anywhere]">
                {copy.banners.multiHopTitle.replace('{count}', String(graph.multiHopCount))}
              </p>
              <p className="type-body text-ink [overflow-wrap:anywhere]">{copy.banners.multiHopBody}</p>
            </div>
          ) : null}

          {/* 新增 / 编辑 301 & 302 规则表单 */}
          <section
            aria-labelledby={editorHeadingId}
            className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
          >
            <div className="min-w-0 space-y-1">
              <h2 id={editorHeadingId} className="type-h2 text-ink [overflow-wrap:anywhere]">
                {editingRule ? copy.editor.editTitle.replace('{ref}', editingRule.shortRef) : copy.editor.createTitle}
              </h2>
              <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.editor.subtitle}</p>
            </div>

            <form data-redirects-form="editor" aria-labelledby={editorHeadingId} noValidate onSubmit={handleEditorSubmit} className="min-w-0 space-y-4">
              <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                <div className="min-w-0 space-y-1">
                  <label htmlFor={fromInputId} className="block type-caption font-semibold text-ink">
                    {copy.editor.fromLabel}
                  </label>
                  <p id={fromHintId} className="type-caption text-ink-muted [overflow-wrap:anywhere]">
                    {copy.editor.fromHint}
                  </p>
                  <input
                    ref={fromInputRef}
                    id={fromInputId}
                    name="from"
                    data-redirects-field="from"
                    type="text"
                    placeholder={copy.editor.fromPlaceholder}
                    value={fromInput}
                    autoCorrect="off"
                    autoCapitalize="none"
                    spellCheck={false}
                    aria-invalid={invalidField === 'from' ? 'true' : 'false'}
                    aria-describedby={invalidField === 'from' && editorError ? `${fromHintId} ${editorErrorId}` : fromHintId}
                    onChange={(e) => {
                      setFromInput(e.target.value)
                      if (invalidField === 'from') {
                        setInvalidField(null)
                        setEditorError(null)
                      }
                    }}
                    className="ui-interactive min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-surface px-3 font-mono text-sm text-ink aria-invalid:border-danger"
                  />
                </div>

                <div className="min-w-0 space-y-1">
                  <label htmlFor={toInputId} className="block type-caption font-semibold text-ink">
                    {copy.editor.toLabel}
                  </label>
                  <p id={toHintId} className="type-caption text-ink-muted [overflow-wrap:anywhere]">
                    {copy.editor.toHint}
                  </p>
                  <input
                    ref={toInputRef}
                    id={toInputId}
                    name="to"
                    data-redirects-field="to"
                    type="text"
                    placeholder={copy.editor.toPlaceholder}
                    value={toInput}
                    autoCorrect="off"
                    autoCapitalize="none"
                    spellCheck={false}
                    aria-invalid={invalidField === 'to' ? 'true' : 'false'}
                    aria-describedby={invalidField === 'to' && editorError ? `${toHintId} ${editorErrorId}` : toHintId}
                    onChange={(e) => {
                      setToInput(e.target.value)
                      if (invalidField === 'to') {
                        setInvalidField(null)
                        setEditorError(null)
                      }
                    }}
                    className="ui-interactive min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-surface px-3 font-mono text-sm text-ink aria-invalid:border-danger"
                  />
                </div>
              </div>

              <fieldset className="min-w-0 space-y-2">
                <legend className="type-caption font-semibold text-ink">{copy.editor.statusLegend}</legend>
                <div className="flex flex-wrap gap-3">
                  <label className="ui-interactive inline-flex min-h-11 cursor-pointer items-center gap-2.5 rounded-[var(--radius-control)] border border-line bg-canvas px-3.5 py-2 text-sm text-ink">
                    <input
                      type="radio"
                      name="statusCode"
                      value="301"
                      data-redirects-radio="301"
                      checked={statusCode === 301}
                      onChange={() => setStatusCode(301)}
                      className="size-4 accent-[var(--color-brand)]"
                    />
                    <span className="[overflow-wrap:anywhere]">{copy.editor.status301Label}</span>
                  </label>

                  <label className="ui-interactive inline-flex min-h-11 cursor-pointer items-center gap-2.5 rounded-[var(--radius-control)] border border-line bg-canvas px-3.5 py-2 text-sm text-ink">
                    <input
                      type="radio"
                      name="statusCode"
                      value="302"
                      data-redirects-radio="302"
                      checked={statusCode === 302}
                      onChange={() => setStatusCode(302)}
                      className="size-4 accent-[var(--color-brand)]"
                    />
                    <span className="[overflow-wrap:anywhere]">{copy.editor.status302Label}</span>
                  </label>
                </div>
              </fieldset>

              <div className="flex flex-wrap items-center gap-2">
                <Button type="submit" data-redirects-action="submit-rule" disabled={submitting} className="min-h-11">
                  {submitting ? copy.editor.submitting : editingRule ? copy.editor.submitUpdate : copy.editor.submitCreate}
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  data-redirects-action="reset-editor"
                  disabled={submitting}
                  onClick={() => {
                    resetEditorForm()
                    setEditorReceipt(null)
                  }}
                  className="min-h-11"
                >
                  {editingRule ? copy.editor.cancelEdit : copy.editor.resetCreate}
                </Button>
              </div>
            </form>

            {editorError ? (
              <p
                id={editorErrorId}
                data-redirects-error="editor"
                role="alert"
                className="rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft px-3.5 py-2.5 text-xs text-danger [overflow-wrap:anywhere]"
              >
                {editorError}
              </p>
            ) : null}

            {editorReceipt ? (
              <p
                data-redirects-receipt="editor"
                role="status"
                className="rounded-[var(--radius-control)] border border-ok/30 bg-ok-soft px-3.5 py-2.5 text-xs text-ok [overflow-wrap:anywhere]"
              >
                {editorReceipt}
              </p>
            ) : null}
          </section>

          {/* 规则列表与 <search> 筛选区（桌面语义化 <table> + 390px 堆叠卡片） */}
          <section
            aria-labelledby={filterHeadingId}
            className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
          >
            <h2 id={filterHeadingId} className="type-h2 text-ink [overflow-wrap:anywhere]">
              {copy.filter.sectionTitle}
            </h2>

            <search>
              <form
                aria-labelledby={filterHeadingId}
                onSubmit={(e) => e.preventDefault()}
                className="grid grid-cols-1 gap-3 rounded-[var(--radius-control)] border border-line bg-canvas p-3.5 lg:grid-cols-12"
              >
                <div className="min-w-0 space-y-1 lg:col-span-5">
                  <label htmlFor={filterInputId} className="block type-caption font-semibold text-ink">
                    {copy.filter.searchLabel}
                  </label>
                  <input
                    id={filterInputId}
                    name="q"
                    type="search"
                    data-redirects-field="filter-query"
                    placeholder={copy.filter.searchPlaceholder}
                    value={filterQuery}
                    autoCorrect="off"
                    autoCapitalize="none"
                    spellCheck={false}
                    onChange={(e) => setFilterQuery(e.target.value)}
                    className="ui-interactive min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-surface px-3 text-sm text-ink"
                  />
                </div>

                <fieldset className="min-w-0 space-y-1 lg:col-span-5">
                  <legend className="type-caption font-semibold text-ink">{copy.filter.modeLegend}</legend>
                  <div className="flex flex-wrap gap-2">
                    {(
                      [
                        ['all', copy.filter.modeAll],
                        ['301', copy.filter.mode301],
                        ['302', copy.filter.mode302],
                        ['chains', copy.filter.modeChains],
                      ] as const
                    ).map(([modeKey, label]) => (
                      <label
                        key={modeKey}
                        className="ui-interactive inline-flex min-h-11 cursor-pointer items-center gap-2 rounded-[var(--radius-control)] border border-line bg-surface px-3 py-1.5 text-xs font-medium text-ink"
                      >
                        <input
                          type="radio"
                          name="filterMode"
                          value={modeKey}
                          checked={filterMode === modeKey}
                          onChange={() => setFilterMode(modeKey)}
                          className="size-3.5 accent-[var(--color-brand)]"
                        />
                        <span>{label}</span>
                      </label>
                    ))}
                  </div>
                </fieldset>

                <div className="flex items-end lg:col-span-2">
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => {
                      setFilterQuery('')
                      setFilterMode('all')
                    }}
                    className="min-h-11 w-full"
                  >
                    {copy.filter.clearSearch}
                  </Button>
                </div>
              </form>
            </search>

            {/* 桌面端语义化表格（caption + scope="col" / scope="row"） */}
            <div className="hidden overflow-x-auto rounded-[var(--radius-control)] border border-line md:block">
              <table data-slot="redirects-table" className="w-full border-collapse text-left">
                <caption className="sr-only">{copy.table.caption}</caption>
                <thead>
                  <tr className="border-b border-line bg-surface-muted">
                    <th scope="col" className="px-3.5 py-3 type-caption font-semibold text-ink-muted">
                      {copy.table.colRef}
                    </th>
                    <th scope="col" className="px-3.5 py-3 type-caption font-semibold text-ink-muted">
                      {copy.table.colFrom}
                    </th>
                    <th scope="col" className="px-3.5 py-3 type-caption font-semibold text-ink-muted">
                      {copy.table.colTo}
                    </th>
                    <th scope="col" className="px-3.5 py-3 type-caption font-semibold text-ink-muted">
                      {copy.table.colStatus}
                    </th>
                    <th scope="col" className="px-3.5 py-3 type-caption font-semibold text-ink-muted">
                      {copy.table.colResolution}
                    </th>
                    <th scope="col" className="px-3.5 py-3 type-caption font-semibold text-ink-muted">
                      {copy.table.colActions}
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {filteredRules.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="px-4 py-8 text-center type-body text-ink-muted">
                        {rules.length === 0 ? copy.table.emptyAll : copy.table.emptyFiltered}
                      </td>
                    </tr>
                  ) : (
                    filteredRules.map((rule) => (
                      <tr
                        key={rule.safeKey}
                        data-slot="redirect-row"
                        data-rule-key={rule.safeKey}
                        data-multi-hop={rule.isMultiHop ? 'true' : 'false'}
                        className="align-top hover:bg-surface-hover"
                      >
                        <th scope="row" className="px-3.5 py-3.5 font-mono text-xs font-semibold text-ink">
                          {rule.shortRef}
                        </th>
                        <td className="px-3.5 py-3.5 font-mono text-xs text-ink [overflow-wrap:anywhere]">{rule.from}</td>
                        <td className="px-3.5 py-3.5 font-mono text-xs text-ink [overflow-wrap:anywhere]">{rule.to}</td>
                        <td className="px-3.5 py-3.5">
                          <span
                            className={`inline-flex rounded-[var(--radius-pill)] px-2.5 py-0.5 text-xs font-medium ${
                              rule.statusCode === 301 ? 'bg-brand-soft text-brand' : 'bg-info-soft text-info'
                            }`}
                          >
                            {rule.statusCode === 301 ? copy.table.badge301 : copy.table.badge302}
                          </span>
                        </td>
                        <td className="px-3.5 py-3.5 text-xs">
                          <div className="min-w-0 space-y-1">
                            {rule.isMultiHop ? (
                              <span
                                data-slot="multi-hop-badge"
                                className="inline-flex rounded-[var(--radius-pill)] bg-warn-soft px-2 py-0.5 font-medium text-warn"
                              >
                                {copy.table.multiHopBadge.replace('{hops}', String(rule.hops))}
                              </span>
                            ) : (
                              <span className="inline-flex rounded-[var(--radius-pill)] bg-ok-soft px-2 py-0.5 font-medium text-ok">
                                {copy.table.directHop}
                              </span>
                            )}
                            <p className="font-mono text-ink-muted [overflow-wrap:anywhere]">
                              {copy.table.finalTargetPrefix}
                              <strong className="text-ink">{rule.finalTarget}</strong>
                            </p>
                          </div>
                        </td>
                        <td className="px-3.5 py-3.5">
                          <div className="flex flex-wrap items-center gap-2">
                            {rule.isMultiHop ? (
                              <Button
                                type="button"
                                variant="outline"
                                data-redirects-action="flatten-rule"
                                disabled={submitting}
                                aria-label={`${copy.table.flattenAction} ${rule.from}`}
                                onClick={() => void handleFlattenRule(rule)}
                                className="min-h-11"
                              >
                                {copy.table.flattenAction}
                              </Button>
                            ) : null}
                            <Button
                              type="button"
                              variant="outline"
                              data-redirects-action="edit-rule"
                              disabled={submitting}
                              aria-label={`${copy.table.editAction} ${rule.from}`}
                              onClick={() => startEditingRule(rule)}
                              className="min-h-11"
                            >
                              {copy.table.editAction}
                            </Button>
                            <Button
                              type="button"
                              variant="outline"
                              data-redirects-action="delete-rule"
                              disabled={submitting}
                              aria-label={`${copy.table.deleteAction} ${rule.from}`}
                              onClick={() => {
                                setDeleteError(null)
                                setDeleteTarget(rule)
                              }}
                              className="min-h-11 text-danger"
                            >
                              {copy.table.deleteAction}
                            </Button>
                          </div>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>

            {/* 390px 移动端堆叠卡片视图（零横向滚动、零溢出） */}
            <div data-slot="redirects-mobile-cards" className="grid grid-cols-1 gap-3 md:hidden">
              {filteredRules.length === 0 ? (
                <p className="rounded-[var(--radius-control)] border border-line bg-canvas p-5 text-center type-body text-ink-muted">
                  {rules.length === 0 ? copy.table.emptyAll : copy.table.emptyFiltered}
                </p>
              ) : (
                filteredRules.map((rule) => (
                  <article
                    key={`mob-${rule.safeKey}`}
                    data-slot="redirect-mobile-card"
                    data-rule-key={rule.safeKey}
                    className="min-w-0 space-y-3 rounded-[var(--radius-control)] border border-line bg-canvas p-4"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-mono text-xs font-semibold text-ink">{rule.shortRef}</span>
                      <span
                        className={`inline-flex rounded-[var(--radius-pill)] px-2.5 py-0.5 text-xs font-medium ${
                          rule.statusCode === 301 ? 'bg-brand-soft text-brand' : 'bg-info-soft text-info'
                        }`}
                      >
                        {rule.statusCode === 301 ? copy.table.badge301 : copy.table.badge302}
                      </span>
                    </div>

                    <dl className="divide-y divide-line border-t border-line pt-2 text-xs">
                      <div className="min-w-0 space-y-0.5 py-1.5">
                        <dt className="font-semibold text-ink-muted">{copy.table.colFrom}</dt>
                        <dd className="font-mono text-ink [overflow-wrap:anywhere]">{rule.from}</dd>
                      </div>
                      <div className="min-w-0 space-y-0.5 py-1.5">
                        <dt className="font-semibold text-ink-muted">{copy.table.colTo}</dt>
                        <dd className="font-mono text-ink [overflow-wrap:anywhere]">{rule.to}</dd>
                      </div>
                      <div className="min-w-0 space-y-1 py-1.5">
                        <dt className="font-semibold text-ink-muted">{copy.table.colResolution}</dt>
                        <dd className="space-y-1">
                          {rule.isMultiHop ? (
                            <span className="inline-flex rounded-[var(--radius-pill)] bg-warn-soft px-2 py-0.5 font-medium text-warn">
                              {copy.table.multiHopBadge.replace('{hops}', String(rule.hops))}
                            </span>
                          ) : (
                            <span className="inline-flex rounded-[var(--radius-pill)] bg-ok-soft px-2 py-0.5 font-medium text-ok">{copy.table.directHop}</span>
                          )}
                          <p className="font-mono text-ink [overflow-wrap:anywhere]">
                            {copy.table.finalTargetPrefix}
                            {rule.finalTarget}
                          </p>
                        </dd>
                      </div>
                    </dl>

                    <div className="flex flex-wrap items-center gap-2 border-t border-line pt-3">
                      {rule.isMultiHop ? (
                        <Button
                          type="button"
                          variant="outline"
                          disabled={submitting}
                          aria-label={`${copy.table.flattenAction} ${rule.from}`}
                          onClick={() => void handleFlattenRule(rule)}
                          className="min-h-11"
                        >
                          {copy.table.flattenAction}
                        </Button>
                      ) : null}
                      <Button
                        type="button"
                        variant="outline"
                        disabled={submitting}
                        aria-label={`${copy.table.editAction} ${rule.from}`}
                        onClick={() => startEditingRule(rule)}
                        className="min-h-11"
                      >
                        {copy.table.editAction}
                      </Button>
                      <Button
                        type="button"
                        variant="outline"
                        disabled={submitting}
                        aria-label={`${copy.table.deleteAction} ${rule.from}`}
                        onClick={() => {
                          setDeleteError(null)
                          setDeleteTarget(rule)
                        }}
                        className="min-h-11 text-danger"
                      >
                        {copy.table.deleteAction}
                      </Button>
                    </div>
                  </article>
                ))
              )}
            </div>
          </section>

          {/* 批量 CSV 导入预检 + 在线路径解析测试模拟器 */}
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
            <RedirectsBatchPanel
              copy={copy.batch}
              errorsCopy={copy.errors}
              existingRules={rules}
              allowedHosts={allowedHosts}
              committing={batchCommitting}
              onCommitAccepted={handleCommitBatch}
            />
            <RedirectsSimulatorPanel copy={copy.simulator} rules={rules} allowedHosts={allowedHosts} />
          </div>
        </>
      ) : null}

      {/* 结构化数据与爬虫边界只读说明 */}
      <section className="min-w-0 space-y-1.5 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
        <h2 className="type-h3 text-ink [overflow-wrap:anywhere]">{copy.readonlyPolicy.title}</h2>
        <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.readonlyPolicy.note}</p>
      </section>

      {/* 原生 <dialog> 删除二次确认 */}
      <RedirectsDeleteDialog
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
