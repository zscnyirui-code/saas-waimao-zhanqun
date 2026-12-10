'use client'
// 客户详情里的写操作表单（客户端组件）：备注、联系人、商机、改阶段、任务、编辑公司。结果用 aria-live 播报。
import { Pencil, Plus } from 'lucide-react'
import { useTranslations } from 'next-intl'
import { type ReactNode, useActionState, useId, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from '@/components/ui/dialog'
import { Input, Label, Select, Textarea } from '@/components/ui/field'
import { addContactAction, addNoteAction, createDealAction, createTaskAction, dealStageAction, type FormState, updateCompanyAction } from './actions'

type Member = { userId: string; displayName: string }

function Result({ state }: { state: FormState }) {
  const t = useTranslations()
  return (
    <p role="status" aria-live="polite" className="min-h-4 text-xs">
      {state.error ? (
        <span className="text-danger">{t(`errors.${state.error === 'unknown' ? 'internal' : state.error}`)}</span>
      ) : state.ok ? (
        <span className="text-ok">{t('customers.saved')}</span>
      ) : null}
    </p>
  )
}

/** 打开一个对话框放表单；提交成功后自动关上 */
function FormDialog({ trigger, title, children }: { trigger: ReactNode; title: string; children: (close: () => void) => ReactNode }) {
  const tc = useTranslations('common')
  const [open, setOpen] = useState(false)
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>{trigger}</DialogTrigger>
      <DialogContent closeLabel={tc('close')}>
        <DialogTitle>{title}</DialogTitle>
        <DialogDescription className="sr-only">{title}</DialogDescription>
        {children(() => setOpen(false))}
      </DialogContent>
    </Dialog>
  )
}

export function NoteForm({ companyId }: { companyId: string }) {
  const t = useTranslations('customers')
  const uid = useId()
  const [state, action, pending] = useActionState(addNoteAction, {})
  return (
    <form action={action} className="grid gap-2" key={state.ok ? state.at : 'note'}>
      <input type="hidden" name="companyId" value={companyId} />
      <Label htmlFor={`${uid}-note`} className="sr-only">
        {t('addNote')}
      </Label>
      <Textarea id={`${uid}-note`} name="note" required maxLength={5000} placeholder={t('notePlaceholder')} />
      <div className="flex items-center justify-between gap-2">
        <Result state={state} />
        <Button type="submit" variant="outline" size="sm" disabled={pending}>
          {t('addNote')}
        </Button>
      </div>
    </form>
  )
}

export function AddContactDialog({ companyId }: { companyId: string }) {
  const t = useTranslations('customers')
  const uid = useId()
  const [state, action, pending] = useActionState(addContactAction, {})
  return (
    <FormDialog
      title={t('addContact')}
      trigger={
        <Button variant="ghost" size="sm">
          <Plus aria-hidden="true" size={14} />
          {t('addContact')}
        </Button>
      }
    >
      {() => (
        <form action={action} className="grid gap-3">
          <input type="hidden" name="companyId" value={companyId} />
          <div>
            <Label htmlFor={`${uid}-n`}>{t('contactName')}</Label>
            <Input id={`${uid}-n`} name="name" maxLength={200} autoComplete="off" />
          </div>
          <div>
            <Label htmlFor={`${uid}-e`}>{t('contactEmail')}</Label>
            <Input id={`${uid}-e`} name="email" type="email" autoComplete="off" autoCapitalize="none" spellCheck={false} />
          </div>
          <div>
            <Label htmlFor={`${uid}-p`}>{t('contactPhone')}</Label>
            <Input id={`${uid}-p`} name="phone" type="tel" aria-describedby={`${uid}-ph`} autoComplete="off" />
            <p id={`${uid}-ph`} className="mt-1 text-xs text-ink-subtle">
              {t('contactPhoneHint')}
            </p>
          </div>
          <Result state={state} />
          <div className="flex justify-end">
            <Button type="submit" disabled={pending}>
              {t('create')}
            </Button>
          </div>
        </form>
      )}
    </FormDialog>
  )
}

export function EditCompanyDialog({
  company,
}: {
  company: { id: string; name: string; emailDomain: string | null; website: string | null; country: string | null; tags: string[] }
}) {
  const t = useTranslations('customers')
  const tc = useTranslations('common')
  const uid = useId()
  const [state, action, pending] = useActionState(updateCompanyAction, {})
  return (
    <FormDialog
      title={t('editCompany')}
      trigger={
        <Button variant="ghost" size="sm">
          <Pencil aria-hidden="true" size={14} />
          {tc('edit')}
          <span className="sr-only">{t('companyInfo')}</span>
        </Button>
      }
    >
      {() => (
        <form action={action} className="grid gap-3">
          <input type="hidden" name="id" value={company.id} />
          <div>
            <Label htmlFor={`${uid}-n`}>{t('companyName')}</Label>
            <Input id={`${uid}-n`} name="name" required maxLength={300} defaultValue={company.name} />
          </div>
          <div>
            <Label htmlFor={`${uid}-d`}>{t('emailDomain')}</Label>
            <Input id={`${uid}-d`} name="emailDomain" defaultValue={company.emailDomain ?? ''} autoCapitalize="none" spellCheck={false} />
          </div>
          <div>
            <Label htmlFor={`${uid}-w`}>{t('website')}</Label>
            <Input id={`${uid}-w`} name="website" type="url" defaultValue={company.website ?? ''} placeholder="https://" />
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <Label htmlFor={`${uid}-c`}>{t('country')}</Label>
              <Input id={`${uid}-c`} name="country" maxLength={2} pattern="[A-Za-z]{2}" defaultValue={company.country ?? ''} />
            </div>
            <div>
              <Label htmlFor={`${uid}-t`}>{t('tags')}</Label>
              <Input id={`${uid}-t`} name="tags" defaultValue={company.tags.join(', ')} placeholder={t('tagsHint')} />
            </div>
          </div>
          <Result state={state} />
          <div className="flex justify-end">
            <Button type="submit" disabled={pending}>
              {tc('save')}
            </Button>
          </div>
        </form>
      )}
    </FormDialog>
  )
}

export function NewDealDialog({ companyId, members, me }: { companyId: string; members: Member[]; me: string }) {
  const t = useTranslations('customers')
  const uid = useId()
  const [state, action, pending] = useActionState(createDealAction, {})
  return (
    <FormDialog
      title={t('newDeal')}
      trigger={
        <Button variant="ghost" size="sm">
          <Plus aria-hidden="true" size={14} />
          {t('newDeal')}
        </Button>
      }
    >
      {() => (
        <form action={action} className="grid gap-3">
          <input type="hidden" name="companyId" value={companyId} />
          <div>
            <Label htmlFor={`${uid}-t`}>
              {t('dealTitle')} <span aria-hidden="true">*</span>
            </Label>
            <Input id={`${uid}-t`} name="title" required maxLength={200} aria-describedby={`${uid}-th`} />
            <p id={`${uid}-th`} className="mt-1 text-xs text-ink-subtle">
              {t('dealTitleHint')}
            </p>
          </div>
          <div className="grid grid-cols-[1fr_6rem] gap-3">
            <div>
              <Label htmlFor={`${uid}-a`}>{t('amount')}</Label>
              <Input
                id={`${uid}-a`}
                name="amount"
                inputMode="decimal"
                pattern="[0-9,]+(\.[0-9]+)?"
                aria-invalid={state.field === 'amount' ? true : undefined}
              />
            </div>
            <div>
              <Label htmlFor={`${uid}-c`}>{t('currency')}</Label>
              <Select id={`${uid}-c`} name="currency" defaultValue="USD">
                {['USD', 'EUR', 'GBP', 'CNY', 'JPY', 'AED', 'VND'].map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </Select>
            </div>
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <Label htmlFor={`${uid}-f`}>{t('followUp')}</Label>
              <Input id={`${uid}-f`} name="nextFollowUpOn" type="date" />
            </div>
            <div>
              <Label htmlFor={`${uid}-o`}>{t('owner')}</Label>
              <Select id={`${uid}-o`} name="ownerUserId" defaultValue={me}>
                {members.map((m) => (
                  <option key={m.userId} value={m.userId}>
                    {m.displayName}
                  </option>
                ))}
              </Select>
            </div>
          </div>
          <Result state={state} />
          <div className="flex justify-end">
            <Button type="submit" disabled={pending}>
              {t('create')}
            </Button>
          </div>
        </form>
      )}
    </FormDialog>
  )
}

export function StageForm({ companyId, dealId, stage }: { companyId: string; dealId: string; stage: string }) {
  const t = useTranslations('customers')
  const uid = useId()
  const [state, action, pending] = useActionState(dealStageAction, {})
  const [next, setNext] = useState(stage)
  const closing = next !== stage && (next === 'WON' || next === 'LOST')
  return (
    <form action={action} className="mt-2 grid gap-2">
      <input type="hidden" name="companyId" value={companyId} />
      <input type="hidden" name="dealId" value={dealId} />
      <div className="flex gap-2">
        <Label htmlFor={`${uid}-s`} className="sr-only">
          {t('changeStage')}
        </Label>
        <Select id={`${uid}-s`} name="stage" value={next} onChange={(e) => setNext(e.target.value)} className="min-h-9 py-1">
          {['NEW', 'IN_PROGRESS', 'QUOTED', 'NEGOTIATING', 'WON', 'LOST'].map((s) => (
            <option key={s} value={s}>
              {t(`stage.${s}` as 'stage.NEW')}
            </option>
          ))}
        </Select>
        <Button type="submit" variant="outline" size="sm" disabled={pending || next === stage}>
          {t('apply')}
        </Button>
      </div>
      {closing ? (
        <div>
          <Label htmlFor={`${uid}-r`}>{t('closeReason')}</Label>
          <Input id={`${uid}-r`} name="closeReason" maxLength={1000} required={next === 'LOST'} aria-describedby={`${uid}-rh`} />
          <p id={`${uid}-rh`} className="mt-1 text-xs text-ink-subtle">
            {t('closeReasonHint')}
          </p>
        </div>
      ) : null}
      <Result state={state} />
    </form>
  )
}

export function NewTaskDialog({
  companyId,
  members,
  me,
  contacts,
  deals,
}: {
  companyId: string
  members: Member[]
  me: string
  contacts: { id: string; label: string }[]
  deals: { id: string; label: string }[]
}) {
  const t = useTranslations('customers')
  const uid = useId()
  const [state, action, pending] = useActionState(createTaskAction, {})
  // 任务挂在联系人或商机上，详情页才能看到它
  const targets = [
    ...deals.map((d) => ({ value: `deal:${d.id}`, label: `${t('deals')} · ${d.label}` })),
    ...contacts.map((c) => ({ value: `contact:${c.id}`, label: `${t('contacts')} · ${c.label}` })),
  ]
  const [target, setTarget] = useState(targets[0]?.value ?? '')
  const [kind, id] = target.split(':')
  if (targets.length === 0) return null
  return (
    <FormDialog
      title={t('newTask')}
      trigger={
        <Button variant="ghost" size="sm">
          <Plus aria-hidden="true" size={14} />
          {t('newTask')}
        </Button>
      }
    >
      {() => (
        <form action={action} className="grid gap-3">
          <input type="hidden" name="companyId" value={companyId} />
          <input type="hidden" name={kind === 'deal' ? 'dealId' : 'contactId'} value={id ?? ''} />
          <div>
            <Label htmlFor={`${uid}-t`}>
              {t('taskTitle')} <span aria-hidden="true">*</span>
            </Label>
            <Input id={`${uid}-t`} name="title" required maxLength={300} />
          </div>
          <div>
            <Label htmlFor={`${uid}-g`}>{t('companyInfo')}</Label>
            <Select id={`${uid}-g`} value={target} onChange={(e) => setTarget(e.target.value)}>
              {targets.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </Select>
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <Label htmlFor={`${uid}-d`}>{t('due')}</Label>
              <Input id={`${uid}-d`} name="dueAt" type="date" />
            </div>
            <div>
              <Label htmlFor={`${uid}-a`}>{t('assignee')}</Label>
              <Select id={`${uid}-a`} name="assigneeUserId" defaultValue={me}>
                {members.map((m) => (
                  <option key={m.userId} value={m.userId}>
                    {m.displayName}
                  </option>
                ))}
              </Select>
            </div>
          </div>
          <Result state={state} />
          <div className="flex justify-end">
            <Button type="submit" disabled={pending}>
              {t('create')}
            </Button>
          </div>
        </form>
      )}
    </FormDialog>
  )
}
