import { describe, expect, it } from 'vitest'
import { latin1Lower } from '../src/net-safety.ts'

/** 改快之前的写法：逐个字节映射成字符，再整串转小写 */
const reference = (bytes: Uint8Array) =>
  Array.from(bytes, (b) => String.fromCharCode(b))
    .join('')
    .toLowerCase()

describe('latin1Lower 与逐字节映射再转小写结果一致', () => {
  it('256 个字节值全部一致（含 BOM 形状的开头、带偏移的子视图、空输入和超过一个分块的长输入）', () => {
    const all = Uint8Array.from({ length: 256 }, (_, i) => i)
    const long = Uint8Array.from({ length: 70_001 }, (_, i) => (i * 7 + 3) & 0xff)
    for (const bytes of [all, long, long.subarray(1, 8194), new Uint8Array([0xff, 0xfe, 0x41]), new Uint8Array([0xef, 0xbb, 0xbf]), new Uint8Array(0)]) {
      expect(latin1Lower(bytes)).toBe(reference(bytes))
    }
  })
})
