// Independent retest D-44: one name per member role everywhere, and a permission table that says what the server does.
import { readdirSync, readFileSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { can, PERMISSION_MATRIX, type Permission, ROLES } from '@platform/core'
import { describe, expect, it } from 'vitest'
import switchEn from '@/app/settings/switch-org/messages.en.json'
import switchZh from '@/app/settings/switch-org/messages.zh-CN.json'
import en from '@/app/team/roles-invite/messages.en.json'
import zhCN from '@/app/team/roles-invite/messages.zh-CN.json'
import { ROLE_CAPABILITY_MATRIX } from '@/app/team/roles-invite/team-roles-invite-model'
import { RBAC_ROLES } from '@/components/desktop/ops-model'
import { ROLE_NAMES } from '@/lib/role-names'

const src = resolve(__dirname, '../src')
const messageFiles = readdirSync(src, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.json') && /(zh-CN|\/en\.|\.en\.)/.test(f))

/** Objects keyed by role whose values are short labels, not sentences. */
function roleMaps(value: unknown, path: string, out: [string, Record<string, string>][]) {
  if (!value || typeof value !== 'object') return out
  const entries = Object.entries(value).filter(([key, label]) => (ROLES as readonly string[]).includes(key.toUpperCase()) && typeof label === 'string')
  if (entries.length >= 2 && entries.every(([, label]) => (label as string).length < 30) && !path.includes('cellNotes'))
    out.push([path, Object.fromEntries(entries.map(([key, label]) => [key.toUpperCase(), label as string]))])
  for (const [key, child] of Object.entries(value)) roleMaps(child, `${path}.${key}`, out)
  return out
}

describe('role names', () => {
  it('are the same in every message file', () => {
    const wrong: string[] = []
    let maps = 0
    for (const file of messageFiles) {
      const locale = file.includes('zh-CN') ? 'zh-CN' : 'en'
      for (const [path, labels] of roleMaps(JSON.parse(readFileSync(join(src, file), 'utf8')), relative('.', file), [])) {
        maps += 1
        for (const [role, label] of Object.entries(labels))
          if (label !== ROLE_NAMES[locale][role as keyof (typeof ROLE_NAMES)['en']]) wrong.push(`${path}.${role}=${label}`)
      }
    }
    expect(maps).toBeGreaterThan(30)
    expect(wrong).toEqual([])
  })

  it('are the same in the role tables written in code', () => {
    expect(RBAC_ROLES.map((r) => r.label.en)).toEqual(['Owner', 'Admin', 'Content Editor', 'Sales Specialist', 'Finance Specialist', 'Read-only Viewer'])
    expect(RBAC_ROLES.map((r) => r.label['zh-CN'])).toEqual(['所有者', '管理员', '内容编辑', '外贸业务', '财务专员', '只读成员'])
    const live = readFileSync(join(src, 'components/desktop/settings-live-sections.tsx'), 'utf8')
    expect(live).toContain("from '@/lib/role-names'")
    expect(live).not.toMatch(/SALES: \{ 'zh-CN'/)
  })
})

describe('screens that file a role under another key', () => {
  it('still name it as that role', () => {
    // switch-org keeps an editor under "member"
    expect(switchEn.roles.member).toBe(ROLE_NAMES.en.EDITOR)
    expect(switchZh.roles.member).toBe(ROLE_NAMES['zh-CN'].EDITOR)
  })
})

describe('permission table on team/roles-invite', () => {
  const domains = {
    site_publish: ['page.edit', 'site.publish'],
    inquiry_quote: ['inquiry.view', 'inquiry.reply', 'quote.create', 'quote.send'],
    wallet_invoice: ['wallet.manage'],
  } as const satisfies Record<string, readonly Permission[]>

  it('shows no more and no less than the permission matrix allows', () => {
    for (const role of ROLES) {
      for (const [domain, permissions] of Object.entries(domains)) {
        const shown = ROLE_CAPABILITY_MATRIX[role.toLowerCase() as 'owner'][domain as keyof typeof domains]
        const writes = permissions.filter((p) => can({ role }, p)).length
        const reads = permissions.filter((p) => can({ role }, p, 'read')).length
        const real = writes === permissions.length ? 'full' : writes > 0 ? 'limited' : reads > 0 ? 'readonly' : 'none'
        // An admin only reads the wallet; the table calls that scoped access (statements and invoices)
        expect(`${role}:${domain}=${shown}`).toBe(`${role}:${domain}=${role === 'ADMIN' && domain === 'wallet_invoice' ? 'limited' : real}`)
      }
    }
    expect(PERMISSION_MATRIX['member.manage'].marks.SALES).toBe('-')
  })

  it('notes the editor, finance and viewer rights correctly', () => {
    expect(en.matrix.cellNotes.site_publish.editor).toMatch(/grant/i)
    expect(zhCN.matrix.cellNotes.site_publish.editor).toContain('授权')
    expect(en.matrix.cellNotes.inquiry_quote.editor).toMatch(/^No /)
    expect(en.matrix.cellNotes.inquiry_quote.finance).toMatch(/create quotes/i)
    expect(zhCN.matrix.cellNotes.inquiry_quote.finance).toContain('创建报价')
    expect(en.matrix.cellNotes.inquiry_quote.viewer).toMatch(/contact/i)
    expect(en.matrix.cellNotes.inquiry_quote.sales).toMatch(/grant/i)
  })
})
