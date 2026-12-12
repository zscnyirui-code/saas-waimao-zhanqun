import type { Actor, AuditEntry } from '@platform/core'
import { expect, it } from 'vitest'
import { type CompanyContactsConfig, createBrandAndCatalogStudio, createCatalogFactsService } from '../src/index.ts'

const owner: Actor = { type: 'USER', id: 'synthetic-owner' }

it.each(['false', 1, null, undefined])('B3-03 rejects non-boolean contact visibility (%s) without replacing the saved profile', async (visibility) => {
  const entries: AuditEntry[] = []
  const audit = {
    async record(entry: AuditEntry) {
      entries.push(entry)
    },
  }
  const studio = createBrandAndCatalogStudio({ catalogFacts: createCatalogFactsService({ audit }), audit })
  await studio.setCompanyContacts('tenant-a', owner, {
    email: { value: 'sales@example.test', publicOnSite: true },
    address: { value: 'Synthetic private address', publicOnSite: false },
  })
  // An untyped integration sends a whole profile update, but its visibility value is not a boolean.
  const input = {
    email: { value: 'new@example.test', publicOnSite: true },
    address: { value: 'Synthetic private address', publicOnSite: visibility },
  } as unknown as CompanyContactsConfig
  await expect(studio.setCompanyContacts('tenant-a', owner, input)).rejects.toMatchObject({ code: 'invalid_input' })
  expect(studio.getStorefrontPublicContacts('tenant-a')).toEqual({ email: 'sales@example.test' })
  expect(entries.filter((entry) => entry.action === 'brand.contacts.set')).toHaveLength(1)
})
