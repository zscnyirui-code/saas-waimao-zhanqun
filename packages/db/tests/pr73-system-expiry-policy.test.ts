import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'

// Preserve literal values and zero-argument calls while ignoring layout and SQL keyword case.
const normalize = (sql: string) => sql.replace(/'[^']*'|[^']+/g, (s) => (s.startsWith("'") ? s : s.toLowerCase().replace(/\s+/g, '')))
const tenantManagerOrProgram = /^\(tenant_id=app_tenant_id\(\)and\(app_can_manage_members\(\)or\((.+)\)\)\)$/

function programTerms(expression: string) {
  const match = normalize(expression).match(tenantManagerOrProgram)
  if (!match?.[1]) return []
  // Only AND is allowed in this branch. Parentheses and order do not change a conjunction.
  return match[1].replace(/\(\)/g, '@').replace(/[()]/g, '').split('and').sort()
}

it('1006: only SYSTEM may use the program expiry exception on member invites and support grants', () => {
  const sql = readFileSync(new URL('../migrations/1006_fix_a2_member_rls.sql', import.meta.url), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/--[^\n]*/g, ' ')
  const system = ['app_is_program_session@', "app_initiator@isnotdistinctfrom'SYSTEM'"]
  for (const table of ['member_invite', 'support_access_grant']) {
    const header = String.raw`^\s*CREATE\s+POLICY\s+\w+\s+ON\s+${table}\s+AS\s+RESTRICTIVE\s+FOR\s+UPDATE\s+TO\s+app_user`
    const predicates = String.raw`\s+USING\s*([^;]+?)\s+WITH\s+CHECK\s*([^;]+);`
    const policies = Array.from(sql.matchAll(new RegExp(header + predicates, 'gim')))
    expect(policies, table).toHaveLength(1)
    const [, using = '', withCheck = ''] = policies[0] ?? []
    expect(programTerms(using), `${table} USING`).toEqual([...system].sort())
    expect(programTerms(withCheck), `${table} WITH CHECK`).toEqual([...system, "status='EXPIRED'"].sort())
  }
})
