'use client'

import { type FormEvent, type KeyboardEvent, useEffect, useId, useRef, useState } from 'react'
import { Icon } from '@/components/icons'
import { Button } from '@/components/ui/button'
import { SkeletonTable } from '@/components/ui/skeleton'
import { cn } from '@/lib/utils'
import {
  type AssignableMemberItem,
  type AssignmentMode,
  CATEGORY_ROUTE_CODES,
  type CategoryRouteCode,
  classifyHttpFailureStatus,
  createDraftAssignmentRule,
  INQUIRY_RULES_ENDPOINT,
  type InquiryRulesMessages,
  moveRulePriority,
  type NormalizedAssignmentRule,
  parseInquiryRulesPayload,
  REGION_ROUTE_CODES,
  type RegionRouteCode,
  type ResourceSectionState,
  reorderRulesByIndex,
  serializeInquiryRulesPutBody,
  validateAssignmentRuleDraft,
} from './inquiry-rules-model'

// Buyers are matched by country, so single countries are offered next to the model's region codes.
const MORE_COUNTRY_CODES = [
  'CA',
  'MX',
  'BR',
  'AR',
  'CL',
  'CO',
  'PE',
  'FR',
  'IT',
  'ES',
  'NL',
  'BE',
  'PL',
  'SE',
  'DK',
  'NO',
  'FI',
  'CH',
  'AT',
  'PT',
  'IE',
  'CZ',
  'RO',
  'GR',
  'RU',
  'UA',
  'TR',
  'AE',
  'SA',
  'QA',
  'KW',
  'IL',
  'EG',
  'ZA',
  'NG',
  'KE',
  'MA',
  'IN',
  'PK',
  'BD',
  'CN',
  'HK',
  'TW',
  'KR',
  'VN',
  'TH',
  'MY',
  'SG',
  'ID',
  'PH',
  'AU',
  'NZ',
] as const

export interface AssignmentRulesPanelProps {
  readonly copy: InquiryRulesMessages['rules']
  readonly sectionState: ResourceSectionState
  readonly assignmentMode: AssignmentMode
  readonly rules: readonly NormalizedAssignmentRule[]
  readonly members: readonly AssignableMemberItem[]
  readonly fallbackAssigneeSafeKey: string
  readonly isReadOnly: boolean
  readonly onReload: () => void
  readonly onRulesChange: (nextRules: readonly NormalizedAssignmentRule[]) => void
  readonly onFallbackChange: (nextFallbackSafeKey: string) => void
  readonly onForceReadOnly: () => void
  readonly onSavedSnapshot: (params: {
    readonly rules: readonly NormalizedAssignmentRule[]
    readonly fallbackAssigneeSafeKey: string
    readonly members: readonly AssignableMemberItem[]
  }) => void
  readonly onAnnounce: (message: string) => void
}

function resolveRegionLabel(copy: InquiryRulesMessages['rules']['regions'], code: string): string {
  if (Object.hasOwn(copy, code)) {
    return copy[code as RegionRouteCode]
  }
  return code
}

function resolveCategoryLabel(copy: InquiryRulesMessages['rules']['categories'], code: string): string {
  if (Object.hasOwn(copy, code)) {
    return copy[code as CategoryRouteCode]
  }
  return code
}

export function AssignmentRulesPanel({
  copy,
  sectionState,
  assignmentMode,
  rules,
  members,
  fallbackAssigneeSafeKey,
  isReadOnly,
  onReload,
  onRulesChange,
  onFallbackChange,
  onForceReadOnly,
  onSavedSnapshot,
  onAnnounce,
}: AssignmentRulesPanelProps) {
  const headingId = useId()
  const formHeadingId = useId()
  const fallbackSelectId = useId()
  const regionSelectId = useId()
  const categorySelectId = useId()
  const assigneeSelectId = useId()
  const draftCounterRef = useRef(1)

  const [regionDraft, setRegionDraft] = useState<string>('ALL')
  const [categoryDraft, setCategoryDraft] = useState<string>('ALL')
  const [assigneeDraft, setAssigneeDraft] = useState<string>('')
  const [editingSafeKey, setEditingSafeKey] = useState<string | null>(null)
  const [formValidation, setFormValidation] = useState<{
    readonly field: 'assignee' | 'condition'
    readonly message: string
  } | null>(null)

  const dragFromIndexRef = useRef<number | null>(null)
  const [dragFromIndex, setDragFromIndex] = useState<number | null>(null)
  const [dragOverIndex, setDragOverIndex] = useState<number | null>(null)

  const [isDirty, setIsDirty] = useState(false)
  const [saving, setSaving] = useState(false)
  const [saveReceipt, setSaveReceipt] = useState<string | null>(null)
  const [saveNotice, setSaveNotice] = useState<{
    readonly kind: 'not_connected' | 'error'
    readonly message: string
  } | null>(null)

  useEffect(() => {
    if (!assigneeDraft && members.length > 0) {
      const firstMember = members[0]
      if (firstMember) {
        setAssigneeDraft(firstMember.safeKey)
      }
    }
  }, [assigneeDraft, members])

  const regionLabel = (code: string) =>
    Object.hasOwn(copy.regions, code)
      ? resolveRegionLabel(copy.regions, code)
      : `${new Intl.DisplayNames(document.documentElement.lang || 'en', { type: 'region' }).of(code) ?? code} (${code})`

  const clearValidationOnEdit = () => {
    if (formValidation) setFormValidation(null)
  }

  const handleSubmitRule = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (isReadOnly || saving) return

    setSaveReceipt(null)
    setSaveNotice(null)

    const validation = validateAssignmentRuleDraft(
      {
        regionCode: regionDraft,
        categoryCode: categoryDraft,
        assigneeSafeKey: assigneeDraft,
        editingSafeKey,
      },
      rules,
      members,
    )

    if (!validation.ok) {
      const message =
        validation.errorCode === 'ASSIGNEE_REQUIRED'
          ? copy.form.errorAssigneeRequired
          : validation.errorCode === 'INVALID_MEMBER'
            ? copy.form.errorInvalidMember
            : copy.form.errorDuplicateCondition
      setFormValidation({ field: validation.field, message })
      return
    }

    setFormValidation(null)

    if (editingSafeKey) {
      const updated = rules.map((item, idx) =>
        item.safeKey === editingSafeKey
          ? {
              ...item,
              priority: idx + 1,
              regionCode: validation.regionCode,
              categoryCode: validation.categoryCode,
              assigneeRawId: validation.member.rawId,
              assigneeSafeKey: validation.member.safeKey,
              assigneeName: validation.member.displayName,
            }
          : item,
      )
      onRulesChange(updated)
      setEditingSafeKey(null)
    } else {
      draftCounterRef.current += 1
      const created = createDraftAssignmentRule({
        seed: `${validation.regionCode}:${validation.categoryCode}:${validation.member.rawId}:${draftCounterRef.current}`,
        regionCode: validation.regionCode,
        categoryCode: validation.categoryCode,
        member: validation.member,
        priority: rules.length + 1,
      })
      onRulesChange([...rules, created])
    }

    setIsDirty(true)
  }

  const announceRuleMove = (nextRules: readonly NormalizedAssignmentRule[], movedKey: string) => {
    const movedRule = nextRules.find((r) => r.safeKey === movedKey)
    if (!movedRule) return
    const text = copy.reorder.liveMovedTemplate.replace('{ref}', movedRule.shortRef).replace('{priority}', String(movedRule.priority))
    onAnnounce(text)
  }

  const handleMovePriority = (safeKey: string, direction: 'UP' | 'DOWN') => {
    if (isReadOnly || saving) return
    const next = moveRulePriority(rules, safeKey, direction)
    onRulesChange(next)
    setIsDirty(true)
    setSaveReceipt(null)
    announceRuleMove(next, safeKey)
  }

  const handleDragHandleKeyDown = (event: KeyboardEvent<HTMLButtonElement>, safeKey: string) => {
    if (isReadOnly || saving) return
    if (event.key === 'ArrowUp') {
      event.preventDefault()
      handleMovePriority(safeKey, 'UP')
    } else if (event.key === 'ArrowDown') {
      event.preventDefault()
      handleMovePriority(safeKey, 'DOWN')
    }
  }

  const handleDropAt = (targetIndex: number) => {
    const activeFromIndex = dragFromIndexRef.current ?? dragFromIndex
    if (isReadOnly || saving || activeFromIndex === null) {
      dragFromIndexRef.current = null
      setDragFromIndex(null)
      setDragOverIndex(null)
      return
    }
    const sourceRule = rules[activeFromIndex]
    if (activeFromIndex !== targetIndex && sourceRule) {
      const next = reorderRulesByIndex(rules, activeFromIndex, targetIndex)
      onRulesChange(next)
      setIsDirty(true)
      setSaveReceipt(null)
      announceRuleMove(next, sourceRule.safeKey)
    }
    dragFromIndexRef.current = null
    setDragFromIndex(null)
    setDragOverIndex(null)
  }

  const handleStartEdit = (rule: NormalizedAssignmentRule) => {
    if (isReadOnly || saving) return
    setEditingSafeKey(rule.safeKey)
    setRegionDraft(rule.regionCode)
    setCategoryDraft(rule.categoryCode)
    setAssigneeDraft(rule.assigneeSafeKey)
    setFormValidation(null)
  }

  const handleDeleteRule = (safeKey: string) => {
    if (isReadOnly || saving) return
    const filtered = rules
      .filter((r) => r.safeKey !== safeKey)
      .map((r, idx) => ({
        ...r,
        priority: idx + 1,
      }))
    if (editingSafeKey === safeKey) {
      setEditingSafeKey(null)
    }
    onRulesChange(filtered)
    setIsDirty(true)
    setSaveReceipt(null)
  }

  const handleSaveRules = async () => {
    if (isReadOnly || saving) return
    setSaving(true)
    setSaveReceipt(null)
    setSaveNotice(null)

    try {
      const putBody = serializeInquiryRulesPutBody({
        assignmentMode,
        rules,
        fallbackAssigneeSafeKey,
        members,
      })

      const res = await fetch(INQUIRY_RULES_ENDPOINT, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify(putBody),
      })

      if (!res.ok) {
        const failureKind = classifyHttpFailureStatus(res.status)
        if (failureKind === 'forbidden') {
          onForceReadOnly()
          return
        }
        setSaveNotice({
          kind: failureKind,
          message: failureKind === 'not_connected' ? copy.saveNotConnected : copy.saveError,
        })
        return
      }

      try {
        const payload = await res.json()
        const parsed = parseInquiryRulesPayload(payload)
        if (parsed.ok) {
          onSavedSnapshot({
            rules: parsed.snapshot.rules,
            fallbackAssigneeSafeKey: parsed.snapshot.fallbackAssigneeSafeKey,
            members: parsed.snapshot.members.length > 0 ? parsed.snapshot.members : members,
          })
        }
      } catch {
        // 204 或无 JSON 体时保持已序列化顺序
      }

      setIsDirty(false)
      setSaveReceipt(copy.savedReceipt)
      onAnnounce(copy.savedReceipt)
    } catch {
      setSaveNotice({ kind: 'error', message: copy.saveError })
    } finally {
      setSaving(false)
    }
  }

  const conditionInvalid = formValidation?.field === 'condition'
  const assigneeInvalid = formValidation?.field === 'assignee'

  return (
    <section
      data-panel="assignment-rules"
      data-section-state={sectionState}
      data-rules-readonly={isReadOnly ? 'true' : 'false'}
      aria-labelledby={headingId}
      aria-busy={sectionState === 'loading' ? 'true' : undefined}
      className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1 space-y-1">
          <h2 id={headingId} className="type-h2 text-ink [overflow-wrap:anywhere]">
            {copy.sectionTitle}
          </h2>
          <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.sectionSubtitle}</p>
        </div>
        {isDirty && !isReadOnly ? (
          <span className="inline-flex items-center rounded-[var(--radius-pill)] border border-warn/30 bg-warn-soft px-3 py-1 text-xs font-medium text-warn">
            {copy.unsavedBadge}
          </span>
        ) : null}
      </div>

      {isReadOnly ? (
        <div data-readonly-banner="true" role="status" className="space-y-1 rounded-[var(--radius-control)] border border-warn/30 bg-warn-soft p-4">
          <p className="type-body-strong text-ink [overflow-wrap:anywhere]">{copy.readOnlyTitle}</p>
          <p className="type-caption text-ink-muted [overflow-wrap:anywhere]">{copy.readOnlyDescription}</p>
        </div>
      ) : null}

      {saveReceipt ? (
        <div
          data-rules-receipt="saved"
          role="status"
          className="rounded-[var(--radius-control)] border border-ok/30 bg-ok-soft px-4 py-3 type-body-strong text-ok [overflow-wrap:anywhere]"
        >
          {saveReceipt}
        </div>
      ) : null}

      {saveNotice ? (
        <div
          data-rules-save-honest={saveNotice.kind === 'not_connected' ? 'not-connected' : undefined}
          role={saveNotice.kind === 'not_connected' ? 'status' : 'alert'}
          className={cn(
            'rounded-[var(--radius-control)] border px-4 py-3 type-body [overflow-wrap:anywhere]',
            saveNotice.kind === 'not_connected' ? 'border-warn/30 bg-warn-soft text-warn' : 'border-danger/30 bg-danger-soft text-danger',
          )}
        >
          {saveNotice.message}
        </div>
      ) : null}

      {sectionState === 'loading' ? (
        <SkeletonTable rows={3} columns={5} label={copy.loadingLabel} className="min-w-0 motion-reduce:animate-none" />
      ) : sectionState === 'not_connected' ? (
        <div data-honest-state="not-connected" className="space-y-3 rounded-[var(--radius-control)] border border-warn/30 bg-warn-soft p-4">
          <div className="flex items-start gap-3">
            <span aria-hidden="true" className="mt-0.5 shrink-0 text-warn">
              <Icon name="alertTriangle" size={18} />
            </span>
            <div className="min-w-0 flex-1 space-y-1">
              <h3 className="type-h3 text-ink [overflow-wrap:anywhere]">{copy.notConnectedTitle}</h3>
              <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.notConnectedDescription}</p>
            </div>
          </div>
          <Button type="button" variant="outline" data-rules-action="retry" onClick={onReload} className="min-h-11 bg-surface">
            {copy.recheckBtn}
          </Button>
        </div>
      ) : sectionState === 'error' ? (
        <div role="alert" className="space-y-3 rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft p-4">
          <div className="space-y-1">
            <h3 className="type-h3 text-danger [overflow-wrap:anywhere]">{copy.errorTitle}</h3>
            <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.errorDescription}</p>
          </div>
          <Button type="button" variant="default" data-rules-action="retry" onClick={onReload} className="min-h-11">
            {copy.retryBtn}
          </Button>
        </div>
      ) : (
        <div className="min-w-0 space-y-4">
          {/* 默认兜底负责人 */}
          <div className="grid grid-cols-1 items-end gap-3 rounded-[var(--radius-control)] border border-line bg-canvas p-4 md:grid-cols-12">
            <div className="min-w-0 space-y-1 md:col-span-7">
              <label htmlFor={fallbackSelectId} className="block type-body-strong text-ink">
                {copy.fallback.label}
              </label>
              <p className="type-caption text-ink-muted [overflow-wrap:anywhere]">{copy.fallback.hint}</p>
            </div>
            <div className="min-w-0 md:col-span-5">
              <select
                id={fallbackSelectId}
                name="fallbackAssignee"
                value={fallbackAssigneeSafeKey}
                disabled={isReadOnly || saving}
                aria-invalid="false"
                onChange={(event) => {
                  onFallbackChange(event.target.value)
                  setIsDirty(true)
                  setSaveReceipt(null)
                }}
                className="min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 py-2 text-sm text-ink disabled:opacity-50"
              >
                <option value="">{copy.fallback.unassignedOption}</option>
                {members.map((member) => (
                  <option key={member.safeKey} value={member.safeKey}>
                    {member.roleLabel ? `${member.displayName} (${member.roleLabel})` : member.displayName}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {/* 新增 / 编辑规则无障碍表单 */}
          <form
            aria-labelledby={formHeadingId}
            method="POST"
            action={INQUIRY_RULES_ENDPOINT}
            noValidate
            onSubmit={handleSubmitRule}
            className="min-w-0 space-y-3 rounded-[var(--radius-control)] border border-line bg-canvas p-4"
          >
            <h3 id={formHeadingId} className="type-h3 text-ink [overflow-wrap:anywhere]">
              {editingSafeKey ? copy.form.editingHeading : copy.form.heading}
            </h3>

            <div className="grid grid-cols-1 gap-3 md:grid-cols-12">
              <div className="min-w-0 space-y-1 md:col-span-3">
                <label htmlFor={regionSelectId} className="block type-caption font-semibold text-ink">
                  {copy.form.regionLabel}
                </label>
                <select
                  id={regionSelectId}
                  name="regionCode"
                  value={regionDraft}
                  disabled={isReadOnly || saving}
                  aria-invalid={conditionInvalid ? 'true' : 'false'}
                  data-error="rule-form-error"
                  aria-describedby={conditionInvalid ? 'rule-form-error' : undefined}
                  onChange={(event) => {
                    setRegionDraft(event.target.value)
                    clearValidationOnEdit()
                  }}
                  className="min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 py-2 text-sm text-ink disabled:opacity-50"
                >
                  {[...REGION_ROUTE_CODES, ...MORE_COUNTRY_CODES].map((code) => (
                    <option key={code} value={code}>
                      {regionLabel(code)}
                    </option>
                  ))}
                </select>
              </div>

              <div className="min-w-0 space-y-1 md:col-span-4">
                <label htmlFor={categorySelectId} className="block type-caption font-semibold text-ink">
                  {copy.form.categoryLabel}
                </label>
                <select
                  id={categorySelectId}
                  name="categoryCode"
                  value={categoryDraft}
                  disabled={isReadOnly || saving}
                  aria-invalid={conditionInvalid ? 'true' : 'false'}
                  data-error="rule-form-error"
                  aria-describedby={conditionInvalid ? 'rule-form-error' : undefined}
                  onChange={(event) => {
                    setCategoryDraft(event.target.value)
                    clearValidationOnEdit()
                  }}
                  className="min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 py-2 text-sm text-ink disabled:opacity-50"
                >
                  {CATEGORY_ROUTE_CODES.map((code) => (
                    <option key={code} value={code}>
                      {copy.categories[code]}
                    </option>
                  ))}
                </select>
              </div>

              <div className="min-w-0 space-y-1 md:col-span-3">
                <label htmlFor={assigneeSelectId} className="block type-caption font-semibold text-ink">
                  {copy.form.assigneeLabel}
                </label>
                <select
                  id={assigneeSelectId}
                  name="assigneeSafeKey"
                  value={assigneeDraft}
                  disabled={isReadOnly || saving}
                  aria-invalid={assigneeInvalid ? 'true' : 'false'}
                  data-error="rule-form-error"
                  aria-describedby={assigneeInvalid ? 'rule-form-error' : undefined}
                  onChange={(event) => {
                    setAssigneeDraft(event.target.value)
                    clearValidationOnEdit()
                  }}
                  className="min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 py-2 text-sm text-ink disabled:opacity-50"
                >
                  <option value="">{copy.form.assigneePlaceholder}</option>
                  {members.map((member) => (
                    <option key={member.safeKey} value={member.safeKey}>
                      {member.displayName}
                    </option>
                  ))}
                </select>
              </div>

              <div className="flex flex-wrap items-end gap-2 md:col-span-2">
                <Button type="submit" variant="secondary" data-rules-action="submit-rule" disabled={isReadOnly || saving} className="min-h-11 w-full">
                  {editingSafeKey ? copy.form.updateBtn : copy.form.addBtn}
                </Button>
                {editingSafeKey ? (
                  <Button
                    type="button"
                    variant="outline"
                    data-rules-action="cancel-edit"
                    disabled={isReadOnly || saving}
                    onClick={() => {
                      setEditingSafeKey(null)
                      setFormValidation(null)
                    }}
                    className="min-h-11 w-full"
                  >
                    {copy.form.cancelEditBtn}
                  </Button>
                ) : null}
              </div>
            </div>

            {formValidation ? (
              <p
                id="rule-form-error"
                role="alert"
                className="rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft px-3.5 py-2.5 text-xs text-danger [overflow-wrap:anywhere]"
              >
                {formValidation.message}
              </p>
            ) : null}
          </form>

          {/* 规则列表：空态 vs 桌面表格 + 390px 卡片 */}
          {rules.length === 0 ? (
            <div data-empty-state="assignment-rules" className="space-y-1.5 rounded-[var(--radius-control)] border border-line bg-canvas p-6 text-center">
              <h3 className="type-h3 text-ink [overflow-wrap:anywhere]">{copy.emptyTitle}</h3>
              <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.emptyDescription}</p>
            </div>
          ) : (
            <>
              <div data-layout="desktop-table" className="hidden overflow-x-auto rounded-[var(--radius-control)] border border-line md:block">
                <table data-slot="assignment-rules-table" className="w-full border-collapse text-left">
                  <caption className="sr-only">{copy.table.caption}</caption>
                  <thead>
                    <tr className="border-b border-line bg-surface-muted">
                      <th scope="col" className="px-3.5 py-3 type-caption font-semibold text-ink-muted">
                        {copy.table.colPriority}
                      </th>
                      <th scope="col" className="px-3.5 py-3 type-caption font-semibold text-ink-muted">
                        {copy.table.colRegion}
                      </th>
                      <th scope="col" className="px-3.5 py-3 type-caption font-semibold text-ink-muted">
                        {copy.table.colCategory}
                      </th>
                      <th scope="col" className="px-3.5 py-3 type-caption font-semibold text-ink-muted">
                        {copy.table.colAssignee}
                      </th>
                      <th scope="col" className="px-3.5 py-3 type-caption font-semibold text-ink-muted">
                        {copy.table.colActions}
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line">
                    {rules.map((rule, index) => {
                      const isFirst = index === 0
                      const isLast = index === rules.length - 1
                      const isDropHighlight = dragOverIndex === index && dragFromIndex !== null && dragFromIndex !== index
                      return (
                        <tr
                          key={rule.safeKey}
                          data-rule-row={rule.safeKey}
                          data-rule-region={rule.regionCode}
                          data-rule-priority={String(rule.priority)}
                          draggable={!isReadOnly && !saving}
                          onDragStart={() => {
                            if (!isReadOnly && !saving) {
                              dragFromIndexRef.current = index
                              setDragFromIndex(index)
                            }
                          }}
                          onDragOver={(event) => {
                            if (!isReadOnly && !saving) {
                              event.preventDefault()
                              setDragOverIndex(index)
                            }
                          }}
                          onDrop={(event) => {
                            event.preventDefault()
                            handleDropAt(index)
                          }}
                          onDragEnd={() => {
                            dragFromIndexRef.current = null
                            setDragFromIndex(null)
                            setDragOverIndex(null)
                          }}
                          className={cn('hover:bg-surface-hover', isDropHighlight ? 'bg-brand-soft' : undefined)}
                        >
                          <th scope="row" className="px-3.5 py-3 align-middle font-normal">
                            <div className="flex items-center gap-2">
                              <button
                                type="button"
                                data-rules-action="drag-handle"
                                disabled={isReadOnly || saving}
                                aria-label={`${rule.shortRef} · ${copy.reorder.dragHandleLabel}`}
                                onKeyDown={(event) => handleDragHandleKeyDown(event, rule.safeKey)}
                                className="ui-interactive inline-flex min-h-11 items-center gap-1.5 rounded-[var(--radius-control)] border border-line bg-canvas px-2.5 py-1.5 font-mono text-xs font-semibold text-ink cursor-grab touch-none select-none hover:bg-surface-hover disabled:cursor-not-allowed disabled:opacity-45"
                              >
                                <span>P{rule.priority}</span>
                                <span className="text-ink-subtle">⋮⋮</span>
                              </button>
                              <span className="font-mono text-xs text-ink-muted">{rule.shortRef}</span>
                            </div>
                          </th>
                          <td className="px-3.5 py-3 align-middle type-body text-ink [overflow-wrap:anywhere]">{regionLabel(rule.regionCode)}</td>
                          <td className="px-3.5 py-3 align-middle type-body text-ink [overflow-wrap:anywhere]">
                            {resolveCategoryLabel(copy.categories, rule.categoryCode)}
                          </td>
                          <td className="px-3.5 py-3 align-middle type-body-strong text-ink [overflow-wrap:anywhere]">{rule.assigneeName}</td>
                          <td className="px-3.5 py-3 align-middle">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <Button
                                type="button"
                                variant="outline"
                                size="sm"
                                data-rules-action="move-up"
                                disabled={isReadOnly || saving || isFirst}
                                aria-label={`${copy.reorder.moveUpAriaPrefix} ${rule.shortRef}`}
                                onClick={() => handleMovePriority(rule.safeKey, 'UP')}
                                className="min-h-11"
                              >
                                {copy.reorder.moveUpBtn}
                              </Button>
                              <Button
                                type="button"
                                variant="outline"
                                size="sm"
                                data-rules-action="move-down"
                                disabled={isReadOnly || saving || isLast}
                                aria-label={`${copy.reorder.moveDownAriaPrefix} ${rule.shortRef}`}
                                onClick={() => handleMovePriority(rule.safeKey, 'DOWN')}
                                className="min-h-11"
                              >
                                {copy.reorder.moveDownBtn}
                              </Button>
                              <Button
                                type="button"
                                variant="ghost"
                                size="sm"
                                data-rules-action="edit-rule"
                                disabled={isReadOnly || saving}
                                onClick={() => handleStartEdit(rule)}
                                className="min-h-11"
                              >
                                {copy.reorder.editBtn}
                              </Button>
                              <Button
                                type="button"
                                variant="outline"
                                size="sm"
                                data-rules-action="delete-rule"
                                disabled={isReadOnly || saving}
                                onClick={() => handleDeleteRule(rule.safeKey)}
                                className="min-h-11 text-danger"
                              >
                                {copy.reorder.deleteBtn}
                              </Button>
                            </div>
                          </td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              </div>

              <div data-layout="mobile-cards" className="min-w-0 space-y-3 md:hidden">
                {rules.map((rule, index) => {
                  const isFirst = index === 0
                  const isLast = index === rules.length - 1
                  return (
                    <article
                      key={rule.safeKey}
                      data-rule-card={rule.safeKey}
                      className="min-w-0 space-y-3 rounded-[var(--radius-control)] border border-line bg-canvas p-4"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="inline-flex items-center gap-1.5 rounded-[var(--radius-pill)] border border-brand/30 bg-brand-soft px-2.5 py-0.5 font-mono text-xs font-semibold text-brand">
                          P{rule.priority} · {rule.shortRef}
                        </span>
                        <span className="type-body-strong text-ink [overflow-wrap:anywhere]">{rule.assigneeName}</span>
                      </div>

                      <div className="space-y-1">
                        <p className="type-body text-ink [overflow-wrap:anywhere]">{regionLabel(rule.regionCode)}</p>
                        <p className="type-caption text-ink-muted [overflow-wrap:anywhere]">{resolveCategoryLabel(copy.categories, rule.categoryCode)}</p>
                      </div>

                      <div className="grid grid-cols-2 gap-2">
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          data-rules-action="move-up"
                          disabled={isReadOnly || saving || isFirst}
                          aria-label={`${copy.reorder.moveUpAriaPrefix} ${rule.shortRef}`}
                          onClick={() => handleMovePriority(rule.safeKey, 'UP')}
                          className="min-h-11 w-full"
                        >
                          {copy.reorder.moveUpBtn}
                        </Button>
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          data-rules-action="move-down"
                          disabled={isReadOnly || saving || isLast}
                          aria-label={`${copy.reorder.moveDownAriaPrefix} ${rule.shortRef}`}
                          onClick={() => handleMovePriority(rule.safeKey, 'DOWN')}
                          className="min-h-11 w-full"
                        >
                          {copy.reorder.moveDownBtn}
                        </Button>
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          data-rules-action="edit-rule"
                          disabled={isReadOnly || saving}
                          onClick={() => handleStartEdit(rule)}
                          className="min-h-11 w-full"
                        >
                          {copy.reorder.editBtn}
                        </Button>
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          data-rules-action="delete-rule"
                          disabled={isReadOnly || saving}
                          onClick={() => handleDeleteRule(rule.safeKey)}
                          className="min-h-11 w-full text-danger"
                        >
                          {copy.reorder.deleteBtn}
                        </Button>
                      </div>
                    </article>
                  )
                })}
              </div>
            </>
          )}

          <div className="flex flex-wrap items-center justify-end gap-3 border-t border-line pt-4">
            <Button
              type="button"
              variant="default"
              data-rules-action="save-rules"
              disabled={isReadOnly || saving}
              onClick={() => void handleSaveRules()}
              className="ui-press-primary min-h-11"
            >
              {saving ? copy.savingBtn : copy.saveBtn}
            </Button>
          </div>
        </div>
      )}
    </section>
  )
}
