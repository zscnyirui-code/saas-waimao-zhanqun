import type { EnabledAdminLocale } from '@platform/i18n'
import Link from 'next/link'
import { Button } from '@/components/ui/button'

/** In place of a form that counts in the wallet currency, while none has been chosen: nothing is saved in an assumed one */
export function NoWalletNotice({ locale }: { locale: EnabledAdminLocale }) {
  const en = locale === 'en'
  return (
    <section data-wallet-not-opened="" className="space-y-3 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
      <p className="type-body text-ink [overflow-wrap:anywhere]">
        {en
          ? 'No wallet currency has been chosen yet, so there are no amounts here and no limit can be saved. Choose the currency on the top-up page first.'
          : '还没有选定钱包币种，所以这里没有金额，也不能保存上限。请先到充值页选定币种。'}
      </p>
      <Button asChild className="min-h-11">
        <Link href="/wallet/topup">{en ? 'Go to the top-up page' : '前往充值页'}</Link>
      </Button>
    </section>
  )
}
