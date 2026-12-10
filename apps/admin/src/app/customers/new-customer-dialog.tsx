'use client'
// 新增客户（Figma D03 右上“新增客户”）：公司必填，可同时填主要联系人。成功后服务端跳到详情页。
import { Plus } from 'lucide-react'
import { useTranslations } from 'next-intl'
import { useActionState, useId } from 'react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from '@/components/ui/dialog'
import { Input, Label } from '@/components/ui/field'
import { createCustomerAction, type FormState } from './actions'

export function NewCustomerDialog() {
  const t = useTranslations('customers')
  const tAll = useTranslations()
  const uid = useId()
  const [state, action, pending] = useActionState<FormState, FormData>(createCustomerAction, {})
  return (
    <Dialog>
      <DialogTrigger asChild>
        <Button>
          <Plus aria-hidden="true" size={16} />
          {t('newCustomer')}
        </Button>
      </DialogTrigger>
      <DialogContent closeLabel={tAll('common.close')}>
        <DialogTitle>{t('newCustomer')}</DialogTitle>
        <DialogDescription className="sr-only">{t('subtitle')}</DialogDescription>
        <form action={action} className="grid gap-3">
          <div>
            <Label htmlFor={`${uid}-name`}>
              {t('companyName')} <span aria-hidden="true">*</span>
            </Label>
            <Input id={`${uid}-name`} name="name" required maxLength={300} autoComplete="organization" />
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <Label htmlFor={`${uid}-domain`}>{t('emailDomain')}</Label>
              <Input id={`${uid}-domain`} name="emailDomain" aria-describedby={`${uid}-domain-hint`} autoCapitalize="none" spellCheck={false} />
            </div>
            <div>
              <Label htmlFor={`${uid}-country`}>{t('country')}</Label>
              <Input id={`${uid}-country`} name="country" maxLength={2} pattern="[A-Za-z]{2}" autoCapitalize="characters" autoComplete="off" />
            </div>
          </div>
          <p id={`${uid}-domain-hint`} className="-mt-2 text-xs text-ink-subtle">
            {t('emailDomainHint')}
          </p>
          <div>
            <Label htmlFor={`${uid}-tags`}>{t('tags')}</Label>
            <Input id={`${uid}-tags`} name="tags" placeholder={t('tagsHint')} autoComplete="off" />
          </div>
          <fieldset className="grid gap-3 rounded-[var(--radius-control)] border border-line p-3">
            <legend className="px-1 text-xs font-medium text-ink-muted">{t('primaryContactOptional')}</legend>
            <div>
              <Label htmlFor={`${uid}-cname`}>{t('contactName')}</Label>
              <Input id={`${uid}-cname`} name="contactName" maxLength={200} autoComplete="off" />
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <Label htmlFor={`${uid}-cemail`}>{t('contactEmail')}</Label>
                <Input id={`${uid}-cemail`} name="contactEmail" type="email" autoComplete="off" autoCapitalize="none" spellCheck={false} />
              </div>
              <div>
                <Label htmlFor={`${uid}-cphone`}>{t('contactPhone')}</Label>
                <Input id={`${uid}-cphone`} name="contactPhone" type="tel" placeholder="+4930123456" autoComplete="off" />
              </div>
            </div>
          </fieldset>
          <p role="status" aria-live="polite" className="min-h-4 text-xs text-danger">
            {state.error ? tAll(`errors.${state.error === 'unknown' ? 'internal' : state.error}`) : null}
          </p>
          <div className="flex justify-end">
            <Button type="submit" disabled={pending}>
              {t('create')}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  )
}
