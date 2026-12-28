// Batch 32: the rest of D-44. Role words that were left in merchant screens.
import { readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { MERCHANT_ROLES, parseMerchantRole } from '@/app/search/command-palette/command-palette-model'
import paletteEn from '@/app/search/command-palette/messages.en.json'
import paletteZh from '@/app/search/command-palette/messages.zh-CN.json'
import membersEn from '@/app/settings/members/messages.en.json'
import membersZh from '@/app/settings/members/messages.zh-CN.json'
import rolesEn from '@/app/team/roles-invite/messages.en.json'
import rolesZh from '@/app/team/roles-invite/messages.zh-CN.json'

const src = resolve(__dirname, '../src')
const screens = readdirSync(src, { recursive: true, encoding: 'utf8' }).filter((f) => /\.(json|tsx?)$/.test(f) && !f.startsWith('app/api/'))

describe('role words', () => {
  it('does not promise the content editor publishing without a grant', () => {
    expect(rolesEn.roleSummaries.editor).toMatch(/publishing needs a grant/i)
    expect(rolesZh.roleSummaries.editor).toContain('发布需另行授权')
  })

  it('names the sales role on the members switch', () => {
    expect(membersEn.salesVisibility.label).toBe('Sales Specialists see only the inquiries assigned to them')
    expect(membersZh.salesVisibility.label).toBe('外贸业务只看分配给自己的询盘')
    expect(membersZh.salesVisibility.description).not.toContain('业务员')
  })

  it('offers Finance Specialist as a role perspective', () => {
    expect(MERCHANT_ROLES).toContain('FINANCE')
    expect(parseMerchantRole('FINANCE')).toBe('FINANCE')
    expect((paletteEn.roles as Record<string, string>).FINANCE).toBe('Finance Specialist')
    expect((paletteZh.roles as Record<string, string>).FINANCE).toBe('财务专员')
  })

  it('has no old role names in screen text', () => {
    const found = screens.flatMap((file) =>
      readFileSync(join(src, file), 'utf8')
        .split('\n')
        .filter((line) => !/^\s*(\/\/|\*|\/\*|\{\/\*)/.test(line))
        .filter((line) => /业务员|财务角色|财务人员|运营成员|[Ff]inance roles?\b/.test(line))
        .map((line) => `${file}: ${line.trim().slice(0, 60)}`),
    )
    expect(found).toEqual([])
  })
})
