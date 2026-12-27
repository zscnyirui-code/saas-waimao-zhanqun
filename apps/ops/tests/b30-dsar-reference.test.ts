// Batch 30: a data request has one number, the merchant's.
import { expect, it } from 'vitest'
import { toDsarShortRef } from '@/app/dsar-workflow/dsar-workflow-model'
import { toShortDsarRef } from '../../admin/src/app/settings/privacy-dsar/privacy-dsar-model'

it('gives staff the number the merchant sees', () => {
  const id = 'a805b1c2-3d4e-4f50-8a9b-0c1d2e3feea5'
  expect(toShortDsarRef(id, 'DSR')).toBe('DSR-A805EEA5')
  expect(toDsarShortRef(id, 'CSR')).toBe('DSR-A805EEA5')
})
