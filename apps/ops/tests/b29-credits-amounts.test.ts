// Batch 29 credits: the operations console shows a wallet with every digit it has, as the merchant pages do.
import { describe, expect, it } from 'vitest'
import { parseTenantDirectoryPayload } from '@/app/tenant-directory/tenant-directory-model'
import { formatMicrosAmount } from '@/components/workbench/money'

describe('batch 29 credits, operations amounts', () => {
  it('neither rounds nor cuts', () => {
    expect(formatMicrosAmount(219_229)).toBe('0.219229')
    expect(formatMicrosAmount(9_780_771n)).toBe('9.780771')
    expect(formatMicrosAmount('-21000000')).toBe('-21.00')
    const parsed = parseTenantDirectoryPayload({
      tenants: [{ tenantId: 't1', slug: 'a', displayName: 'A', status: 'ACTIVE', wallets: [{ currency: 'USD', balanceMinor: '21', balanceMicros: '219229' }] }],
    })
    expect(JSON.stringify(parsed, (_, v) => (typeof v === 'bigint' ? String(v) : v))).toContain('USD 0.219229')
  })
})
