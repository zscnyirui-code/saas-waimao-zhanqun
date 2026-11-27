// 数据层对各模块的书面契约（docs/DATABASE.md）与代码注释里，第四轮审查指出的错误说法必须改掉、缺的说明必须补上（M1、L4、L11）。
// 只核对决定里点名的说法与关键词，不规定具体措辞。
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const HERE = dirname(fileURLToPath(import.meta.url))
const DOC = readFileSync(join(HERE, '..', '..', '..', 'docs', 'DATABASE.md'), 'utf8')
const DRIVER = readFileSync(join(HERE, '..', 'src', 'driver.ts'), 'utf8')

describe('文档与注释里的提交语义（M1）', () => {
  it('M1 DATABASE.md 不再说“提交本身出错则一定没提交”；写明连接中断时结果不明、要靠唯一键或幂等键保证可重试', () => {
    expect(DOC).not.toContain('提交本身出错则一定没提交')
    expect(DOC).toContain('结果不明')
    expect(DOC).toMatch(/幂等键|唯一键/)
  })

  it('M1 driver.ts 的注释不再说“出错就一定是没提交”', () => {
    expect(DRIVER).not.toContain('出错就一定是没提交')
  })
})

describe('文档写明残留检查的范围（L4、L11）', () => {
  it('L4 L11 DATABASE.md 写明只核对 APP_KEYS 列出的 app.* 键，setseed 这类后端状态不在检查范围内，SQL 里不要用 random() 生成安全相关的值', () => {
    expect(DOC).toContain('APP_KEYS')
    expect(DOC).toContain('setseed')
    expect(DOC).toContain('random()')
  })
})
