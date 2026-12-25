// 名单里两个字母的姓名或公司名不能当成国家代码，否则会绕过该国的群发授权规则
import { describe, expect, it } from 'vitest'
import { parseDeclaredContactLines } from '@/server/declared-contact-lines'

describe('declared contact country column', () => {
  it('follows the header column', () => {
    const { valid } = parseDeclaredContactLines('email,name,country,company\njo@x.example,Jo,DE,AB')
    expect(valid[0]).toMatchObject({ country: 'DE', name: 'Jo', company: 'AB' })
  })

  it('takes the last two-letter column without a header', () => {
    const { valid } = parseDeclaredContactLines('li@x.example, Li, Lyon SAS, FR\nal@x.example,DE,Al Trading')
    expect(valid.map((v) => [v.name, v.country])).toEqual([
      ['Li', 'FR'],
      ['Al Trading', 'DE'],
    ])
  })
})
