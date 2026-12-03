'use client'
// 询盘详情的操作区（客户端组件）：改状态、分配、标签、备注、快捷操作。每个都是独立的表单，提交走 server action，
// 结果用 aria-live 播报（mwg: forms、accessible-error-announcement）。
import { FileText, MessageSquareReply, Send, ShieldAlert } from 'lucide-react'
import { useTranslations } from 'next-intl'
import { useActionState, useId } from 'react'
import { Button } from '@/components/ui/button'
import { Input, Label, Select, Textarea } from '@/components/ui/field'
import { assignAction, type ActionState, changeStatusAction, markSpamAction, noteAction, tagsAction } from './actions'

type Member = { userId: string; displayName: string }

function Result({ state }: { state: ActionState }) {
  const t = useTranslations()
  return (
    <p role="status" aria-live="polite" className="min-h-4 text-xs">
      {state.error ? (
        <span className="text-danger">{t(`errors.${state.error === 'unknown' ? 'internal' : state.error}`)}</span>
      ) : state.ok ? (
        <span className="text-ok">{t('inquiries.saved')}</span>
      ) : null}
    </p>
  )
}

export function ActionsPanel({
  id,
  status,
  allowed,
  assigneeId,
  members,
  tags,
}: {
  id: string
  status: string
  allowed: string[]
  assigneeId: string | null
  members: Member[]
  tags: string[]
}) {
  const t = useTranslations('inquiries')
  const tc = useTranslations('common')
  const uid = useId()
  const [statusState, statusAction, statusPending] = useActionState(changeStatusAction, {})
  const [assignState, assignFormAction, assignPending] = useActionState(assignAction, {})
  const [tagsState, tagsFormAction, tagsPending] = useActionState(tagsAction, {})
  const [noteState, noteFormAction, notePending] = useActionState(noteAction, {})
  const [spamState, spamAction, spamPending] = useActionState(markSpamAction, {})

  return (
    <div className="grid gap-4">
      {/* 快捷操作（D2-09）：起草回复与生成报价在 D3、E1 接入前禁用并写明原因 */}
      <section aria-labelledby={`${uid}-quick`}>
        <h3 id={`${uid}-quick`} className="sr-only">
          {t('quick')}
        </h3>
        <div className="flex flex-wrap gap-2">
          <Button type="button" disabled aria-describedby={`${uid}-nc`}>
            <Send aria-hidden="true" size={16} />
            {t('draftReply')}
          </Button>
          <Button type="button" variant="outline" disabled aria-describedby={`${uid}-nc`}>
            <FileText aria-hidden="true" size={16} />
            {t('createQuote')}
          </Button>
          {allowed.includes('SPAM') ? (
            <form action={spamAction}>
              <input type="hidden" name="id" value={id} />
              <Button type="submit" variant="outline" disabled={spamPending}>
                <ShieldAlert aria-hidden="true" size={16} />
                {t('markSpam')}
              </Button>
            </form>
          ) : null}
        </div>
        <p id={`${uid}-nc`} className="mt-1.5 text-xs text-ink-subtle">
          {t('notConnectedYet')}
        </p>
        <Result state={spamState} />
      </section>

      <div className="grid gap-x-4 gap-y-2 sm:grid-cols-2">
        <form action={statusAction} aria-labelledby={`${uid}-status`} className="grid gap-1">
          <input type="hidden" name="id" value={id} />
          <Label id={`${uid}-status`} htmlFor={`${uid}-status-sel`}>
            {t('changeStatus')}
          </Label>
          {allowed.length === 0 ? (
            <p className="text-sm text-ink-muted">{t('noTransitions')}</p>
          ) : (
            <div className="flex gap-2">
              <Select id={`${uid}-status-sel`} name="status" defaultValue={allowed[0]} required>
                {allowed.map((s) => (
                  <option key={s} value={s}>
                    {t(`status.${s}` as 'status.NEW')}
                  </option>
                ))}
              </Select>
              <Button type="submit" variant="outline" disabled={statusPending}>
                {t('apply')}
              </Button>
            </div>
          )}
          <span className="sr-only">{t(`status.${status}` as 'status.NEW')}</span>
          <Result state={statusState} />
        </form>

        <form action={assignFormAction} className="grid gap-1">
          <input type="hidden" name="id" value={id} />
          <Label htmlFor={`${uid}-assignee`}>{t('assign')}</Label>
          <div className="flex gap-2">
            <Select id={`${uid}-assignee`} name="assignee" defaultValue={assigneeId ?? ''}>
              <option value="">{t('unassigned')}</option>
              {members.map((m) => (
                <option key={m.userId} value={m.userId}>
                  {m.displayName}
                </option>
              ))}
            </Select>
            <Button type="submit" variant="outline" disabled={assignPending}>
              {tc('save')}
            </Button>
          </div>
          <Result state={assignState} />
        </form>
      </div>

      <form action={tagsFormAction} className="grid gap-1">
        <input type="hidden" name="id" value={id} />
        <Label htmlFor={`${uid}-tags`}>{t('tags')}</Label>
        <div className="flex gap-2">
          <Input id={`${uid}-tags`} name="tags" defaultValue={tags.join(', ')} aria-describedby={`${uid}-tags-hint`} autoComplete="off" />
          <Button type="submit" variant="outline" disabled={tagsPending}>
            {tc('save')}
          </Button>
        </div>
        <span id={`${uid}-tags-hint`} className="text-xs text-ink-subtle">
          {t('tagsHint')}
        </span>
        <Result state={tagsState} />
      </form>

      <form action={noteFormAction} className="grid gap-2" aria-labelledby={`${uid}-notes`}>
        <input type="hidden" name="id" value={id} />
        <h3 id={`${uid}-notes`} className="text-sm font-semibold text-ink">
          {t('notes')}
        </h3>
        <Label htmlFor={`${uid}-note`} className="sr-only">
          {t('notes')}
        </Label>
        <Textarea id={`${uid}-note`} name="text" required maxLength={4000} placeholder={t('notePlaceholder')} />
        {members.length > 0 ? (
          <fieldset className="grid gap-1">
            <legend className="mb-1 text-xs font-medium text-ink-muted">{t('noteMentions')}</legend>
            <div className="flex flex-wrap gap-x-4 gap-y-1">
              {members.map((m) => (
                <label key={m.userId} className="inline-flex min-h-8 items-center gap-2 text-sm text-ink">
                  <input type="checkbox" name="mentions" value={m.userId} />
                  {m.displayName}
                </label>
              ))}
            </div>
          </fieldset>
        ) : null}
        <div>
          <Button type="submit" variant="outline" disabled={notePending}>
            <MessageSquareReply aria-hidden="true" size={16} />
            {t('noteAdd')}
          </Button>
        </div>
        <Result state={noteState} />
      </form>
    </div>
  )
}
