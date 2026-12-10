'use client'
// 新建报价单（Figma D04 右上“新建报价单”）：选类型、币种，可关联询盘；建好后进编辑页。
import { Plus } from 'lucide-react'
import { useTranslations } from 'next-intl'
import { useActionState, useId } from 'react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from '@/components/ui/dialog'
import { Label, Select } from '@/components/ui/field'
import { createQuoteAction, type QuoteFormState } from './actions'

const CURRENCIES = ['USD', 'EUR', 'GBP', 'CNY', 'AED', 'JPY', 'AUD', 'CAD']

export function NewQuoteDialog({ inquiries }: { inquiries: { id: string; label: string }[] }) {
  const t = useTranslations('quotes')
  const tAll = useTranslations()
  const uid = useId()
  const [state, action, pending] = useActionState<QuoteFormState, FormData>(createQuoteAction, {})
  return (
    <Dialog>
      <DialogTrigger asChild>
        <Button>
          <Plus aria-hidden="true" size={16} />
          {t('newQuote')}
        </Button>
      </DialogTrigger>
      <DialogContent closeLabel={tAll('common.close')}>
        <DialogTitle>{t('newQuote')}</DialogTitle>
        <DialogDescription className="sr-only">{t('subtitle')}</DialogDescription>
        <form action={action} className="grid gap-3">
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <Label htmlFor={`${uid}-kind`}>{t('kindLabel')}</Label>
              <Select id={`${uid}-kind`} name="kind" defaultValue="QUOTE">
                {(['QUOTE', 'PROFORMA', 'SAMPLE'] as const).map((k) => (
                  <option key={k} value={k}>
                    {t(`kind.${k}`)}
                  </option>
                ))}
              </Select>
            </div>
            <div>
              <Label htmlFor={`${uid}-cur`}>{t('currency')}</Label>
              <Select id={`${uid}-cur`} name="currency" defaultValue="USD">
                {CURRENCIES.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </Select>
            </div>
          </div>
          <div>
            <Label htmlFor={`${uid}-inq`}>{t('linkInquiry')}</Label>
            <Select id={`${uid}-inq`} name="inquiryId" defaultValue="">
              <option value="">{t('noInquiry')}</option>
              {inquiries.map((i) => (
                <option key={i.id} value={i.id}>
                  {i.label}
                </option>
              ))}
            </Select>
          </div>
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
