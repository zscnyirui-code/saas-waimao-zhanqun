'use client'

import type { ValidatedBillingTaxProfile } from './wallet-billing-model'
import { WalletBillingWorkbench, type WalletBillingWorkbenchProps } from './wallet-billing-workbench'

// The same record /wallet/budget-invoice edits
async function saveTaxProfile(profile: ValidatedBillingTaxProfile): Promise<void> {
  const res = await fetch('/api/wallet/invoices/profile', {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      legalName: profile.legalTitle,
      taxId: profile.taxId,
      registeredAddress: profile.addressPhone,
      billingEmail: profile.billingEmail,
    }),
  })
  if (!res.ok) throw new Error('tax profile not saved')
}

export function BillingLiveWorkbench(props: WalletBillingWorkbenchProps) {
  return <WalletBillingWorkbench {...props} onSaveTaxProfile={saveTaxProfile} serverProfile />
}
