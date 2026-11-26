// 验收测试：JSON Patch 与给模型用的受限补丁。
// 规格出处：RFC 6902（JSON Patch）、RFC 6901（JSON Pointer）；
//           C4-03（模型输出 JSON Patch；程序校验路径、结构、操作数量上限后应用到草稿的副本）、C4-05（不能碰事实值）、
//           C4-08（补丁校验失败要能说明哪里做不到）、C2-11（商户手改过的区块默认锁定，不被覆盖）、
//           共用规范 §1 第 2 条（模型提方案，程序做决定）。

import { type AppError, isAppError } from '@platform/core'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { applyGuardedPatch, applyPatch, type BlockDefinition, coreRegistry, createRegistry, defineBlock, type PageData, type PatchOp, plainText, validatePageData } from '../src/index.ts'
import { deepFreeze, makeBlock, makePage, richText, uuid } from './helpers.ts'

/** 套用补丁。先把文档和补丁都冻结：实现要是直接改它们，会当场抛 TypeError，测试就失败。 */
const apply = (doc: unknown, ops: unknown): unknown => applyPatch(deepFreeze(structuredClone(doc)), deepFreeze(structuredClone(ops)) as PatchOp[])

/** 期望抛出“校验失败”的应用错误；抛别的异常（例如 TypeError）或者不抛，都算测试失败 */
function failure(fn: () => unknown): AppError {
  let thrown: unknown
  try {
    fn()
  } catch (e) {
    thrown = e
  }
  if (thrown === undefined) throw new Error('期望补丁被拒绝，实际却成功了')
  if (!isAppError(thrown)) throw new Error(`期望 validation_failed 的应用错误，实际抛出的是 ${String(thrown)}`)
  expect(thrown.code).toBe('validation_failed')
  return thrown
}

const expectRejected = (doc: unknown, ops: unknown): AppError => failure(() => apply(doc, ops))

describe('RFC 6902 附录 A 的例子', () => {
  it.each([
    ['A.1 给对象加成员', { foo: 'bar' }, [{ op: 'add', path: '/baz', value: 'qux' }], { baz: 'qux', foo: 'bar' }],
    ['A.2 往数组中间插元素', { foo: ['bar', 'baz'] }, [{ op: 'add', path: '/foo/1', value: 'qux' }], { foo: ['bar', 'qux', 'baz'] }],
    ['A.3 删对象成员', { baz: 'qux', foo: 'bar' }, [{ op: 'remove', path: '/baz' }], { foo: 'bar' }],
    ['A.4 删数组元素', { foo: ['bar', 'qux', 'baz'] }, [{ op: 'remove', path: '/foo/1' }], { foo: ['bar', 'baz'] }],
    ['A.5 替换值', { baz: 'qux', foo: 'bar' }, [{ op: 'replace', path: '/baz', value: 'boo' }], { baz: 'boo', foo: 'bar' }],
    [
      'A.6 移动值',
      { foo: { bar: 'baz', waldo: 'fred' }, qux: { corge: 'grault' } },
      [{ op: 'move', from: '/foo/waldo', path: '/qux/thud' }],
      { foo: { bar: 'baz' }, qux: { corge: 'grault', thud: 'fred' } },
    ],
    ['A.7 移动数组元素', { foo: ['all', 'grass', 'cows', 'eat'] }, [{ op: 'move', from: '/foo/1', path: '/foo/3' }], { foo: ['all', 'cows', 'eat', 'grass'] }],
    [
      'A.8 test 成功',
      { baz: 'qux', foo: ['a', 2, 'c'] },
      [
        { op: 'test', path: '/baz', value: 'qux' },
        { op: 'test', path: '/foo/1', value: 2 },
      ],
      { baz: 'qux', foo: ['a', 2, 'c'] },
    ],
    ['A.10 加一个嵌套的对象', { foo: 'bar' }, [{ op: 'add', path: '/child', value: { grandchild: {} } }], { foo: 'bar', child: { grandchild: {} } }],
    ['A.14 转义的先后（~01 是键 "~1"）', { '/': 9, '~1': 10 }, [{ op: 'test', path: '/~01', value: 10 }], { '/': 9, '~1': 10 }],
    ['A.16 把数组当作一个值追加', { foo: ['bar'] }, [{ op: 'add', path: '/foo/-', value: ['abc', 'def'] }], { foo: ['bar', ['abc', 'def']] }],
  ])('%s', (_name, doc, ops, expected) => {
    expect(apply(doc, ops)).toEqual(expected)
  })

  it('A.9 test 失败', () => {
    expectRejected({ baz: 'qux' }, [{ op: 'test', path: '/baz', value: 'bar' }])
  })

  it('A.11 没有定义的成员必须忽略', () => {
    expect(apply({ foo: 'bar' }, [{ op: 'add', path: '/baz', value: 'qux', xyz: 123 }])).toEqual({ foo: 'bar', baz: 'qux' })
  })

  it('A.12 往不存在的目标里加', () => {
    expectRejected({ foo: 'bar' }, [{ op: 'add', path: '/baz/bat', value: 'qux' }])
  })

  it('A.15 字符串和数字不相等', () => {
    expectRejected({ '/': 9, '~1': 10 }, [{ op: 'test', path: '/~01', value: '10' }])
  })
})

describe('RFC 6902 §4：没有为该操作定义的成员一律忽略，六种操作都一样（裁定 R-022）', () => {
  // 操作照常完成，就像那些成员不存在一样——哪怕它们的值类型不对、指向不存在的位置
  it.each([
    ['add 带着 from 和别的成员', { a: 1 }, [{ op: 'add', path: '/b', value: 2, from: 42, xyz: { nested: true } }], { a: 1, b: 2 }],
    ['remove 带着 value 和 from', { a: 1, b: 2 }, [{ op: 'remove', path: '/a', value: 'ignored', from: '/nope', xyz: 1 }], { b: 2 }],
    ['replace 带着 from', { a: 1 }, [{ op: 'replace', path: '/a', value: 2, from: 7, xyz: null }], { a: 2 }],
    ['move 带着 value', { a: 1 }, [{ op: 'move', from: '/a', path: '/b', value: 'ignored', xyz: [] }], { b: 1 }],
    ['copy 带着 value', { a: 1 }, [{ op: 'copy', from: '/a', path: '/b', value: 'ignored', xyz: false }], { a: 1, b: 1 }],
    ['test 带着 from', { a: 1 }, [{ op: 'test', path: '/a', value: 1, from: 42, xyz: 'x' }], { a: 1 }],
  ])('%s：照常套用，多余的成员不影响结果', (_name, doc, ops, expected) => {
    expect(apply(doc, ops)).toEqual(expected)
  })

  it('多余的成员不会被写进文档', () => {
    const result = apply({ list: [] }, [{ op: 'add', path: '/list/-', value: { k: 1 }, extra: { injected: true } }]) as { list: unknown[] }
    expect(result).toEqual({ list: [{ k: 1 }] })
    expect(JSON.stringify(result)).not.toContain('injected')
  })
})

describe('RFC 6901 指针', () => {
  const doc = { foo: ['bar', 'baz'], '': 0, 'a/b': 1, 'c%d': 2, 'e^f': 3, 'g|h': 4, 'i\\j': 5, 'k"l': 6, ' ': 7, 'm~n': 8 }

  it.each([
    ['', doc],
    ['/foo', ['bar', 'baz']],
    ['/foo/0', 'bar'],
    ['/', 0],
    ['/a~1b', 1],
    ['/c%d', 2],
    ['/e^f', 3],
    ['/g|h', 4],
    ['/i\\j', 5],
    ['/k"l', 6],
    ['/ ', 7],
    ['/m~0n', 8],
  ])('指针 "%s" 取到规范第 5 节里写的值', (path, value) => {
    expect(apply(doc, [{ op: 'test', path, value }])).toEqual(doc)
    expectRejected(doc, [{ op: 'test', path, value: 'something else' }])
  })

  it('转义也用在写入上：~1 是斜杠，~0 是波浪号', () => {
    expect(apply({}, [{ op: 'add', path: '/a~1b', value: 1 }])).toEqual({ 'a/b': 1 })
    expect(apply({}, [{ op: 'add', path: '/m~0n', value: 1 }])).toEqual({ 'm~n': 1 })
    expect(apply({ 'a/b': { 'c~d': 1 } }, [{ op: 'remove', path: '/a~1b/c~0d' }])).toEqual({ 'a/b': {} })
  })

  it('对象上的数字键和 "-" 都只是普通的键', () => {
    expect(apply({ 0: 'zero' }, [{ op: 'test', path: '/0', value: 'zero' }])).toEqual({ 0: 'zero' })
    expect(apply({ a: {} }, [{ op: 'add', path: '/a/1', value: 'one' }])).toEqual({ a: { 1: 'one' } })
    expect(apply({ a: {} }, [{ op: 'add', path: '/a/-', value: 'dash' }])).toEqual({ a: { '-': 'dash' } })
  })

  it('不以斜杠开头的指针不合法', () => {
    expectRejected({ a: 1 }, [{ op: 'test', path: 'a', value: 1 }])
    expectRejected({ a: 1 }, [{ op: 'add', path: 'b', value: 1 }])
    expectRejected({ a: { b: 1 } }, [{ op: 'remove', path: 'a/b' }])
  })
})

describe('add', () => {
  it('成员已存在时替换它的值', () => {
    expect(apply({ a: 1, b: 2 }, [{ op: 'add', path: '/a', value: 'new' }])).toEqual({ a: 'new', b: 2 })
  })

  it('数组下标：插在头、中间、等于长度时追加', () => {
    expect(apply({ a: [1, 2] }, [{ op: 'add', path: '/a/0', value: 0 }])).toEqual({ a: [0, 1, 2] })
    expect(apply({ a: [1, 2] }, [{ op: 'add', path: '/a/1', value: 9 }])).toEqual({ a: [1, 9, 2] })
    expect(apply({ a: [1, 2] }, [{ op: 'add', path: '/a/2', value: 3 }])).toEqual({ a: [1, 2, 3] })
    expect(apply({ a: [] }, [{ op: 'add', path: '/a/0', value: 1 }])).toEqual({ a: [1] })
  })

  it('"-" 追加到数组末尾', () => {
    expect(apply({ a: [1, 2] }, [{ op: 'add', path: '/a/-', value: 3 }])).toEqual({ a: [1, 2, 3] })
    expect(apply({ a: [] }, [{ op: 'add', path: '/a/-', value: 1 }])).toEqual({ a: [1] })
    expect(apply([[1], [2]], [{ op: 'add', path: '/1/-', value: 3 }])).toEqual([[1], [2, 3]])
  })

  it('下标比数组长度还大被拒绝', () => {
    expectRejected({ a: [1, 2] }, [{ op: 'add', path: '/a/3', value: 9 }])
    expectRejected({ a: [] }, [{ op: 'add', path: '/a/1', value: 9 }])
  })

  it.each([['01'], ['-1'], ['1.0'], ['1e0'], ['+1'], [' 1'], ['one'], ['length'], ['']])('数组下标 "%s" 不合法', (index) => {
    expectRejected({ a: [1, 2, 3] }, [{ op: 'add', path: `/a/${index}`, value: 9 }])
    expectRejected({ a: [1, 2, 3] }, [{ op: 'replace', path: `/a/${index}`, value: 9 }])
    expectRejected({ a: [1, 2, 3] }, [{ op: 'remove', path: `/a/${index}` }])
  })

  it('上一级不存在、或者上一级不是对象也不是数组，被拒绝', () => {
    expectRejected({ a: 1 }, [{ op: 'add', path: '/b/c', value: 1 }])
    expectRejected({ a: 'text' }, [{ op: 'add', path: '/a/b', value: 1 }])
    expectRejected({ a: 'text' }, [{ op: 'add', path: '/a/0', value: 1 }])
    expectRejected({ a: null }, [{ op: 'add', path: '/a/b', value: 1 }])
    expectRejected({ a: 5 }, [{ op: 'add', path: '/a/-', value: 1 }])
  })

  it('指向根时，整个文档换成给的值', () => {
    expect(apply({ a: 1 }, [{ op: 'add', path: '', value: ['fresh'] }])).toEqual(['fresh'])
  })

  it('空值、false、0、空字符串都是正经的值', () => {
    const ops = [
      { op: 'add', path: '/n', value: null },
      { op: 'add', path: '/f', value: false },
      { op: 'add', path: '/z', value: 0 },
      { op: 'add', path: '/s', value: '' },
      { op: 'add', path: '/list/-', value: null },
    ]
    expect(apply({ list: [] }, ops)).toEqual({ list: [null], n: null, f: false, z: 0, s: '' })
  })
})

describe('remove', () => {
  it('删掉数组元素后，后面的元素前移', () => {
    expect(apply({ a: [1, 2, 3] }, [{ op: 'remove', path: '/a/0' }])).toEqual({ a: [2, 3] })
    expect(apply({ a: [1, 2, 3] }, [{ op: 'remove', path: '/a/2' }])).toEqual({ a: [1, 2] })
  })

  it('目标不存在被拒绝', () => {
    expectRejected({ a: 1 }, [{ op: 'remove', path: '/b' }])
    expectRejected({ a: [1, 2] }, [{ op: 'remove', path: '/a/2' }])
    expectRejected({ a: { b: 1 } }, [{ op: 'remove', path: '/a/c' }])
    expectRejected({ a: 1 }, [{ op: 'remove', path: '/a/b' }])
  })

  it('"-" 指的是数组末尾之后，不存在，不能删', () => {
    expectRejected({ a: [1, 2] }, [{ op: 'remove', path: '/a/-' }])
  })

  it('值是空值的成员照样存在，可以删', () => {
    expect(apply({ a: null, b: 1 }, [{ op: 'remove', path: '/a' }])).toEqual({ b: 1 })
  })

  it('原型上继承来的名字不算存在的成员', () => {
    expectRejected({ a: {} }, [{ op: 'remove', path: '/a/toString' }])
    expectRejected({ a: {} }, [{ op: 'replace', path: '/a/hasOwnProperty', value: 1 }])
    expectRejected({ a: {} }, [{ op: 'test', path: '/a/valueOf', value: 1 }])
  })
})

describe('replace', () => {
  it('替换对象成员和数组元素', () => {
    expect(apply({ a: { b: 1 } }, [{ op: 'replace', path: '/a/b', value: [2] }])).toEqual({ a: { b: [2] } })
    expect(apply({ a: [1, 2, 3] }, [{ op: 'replace', path: '/a/1', value: 'two' }])).toEqual({ a: [1, 'two', 3] })
    expect(apply({ a: 1 }, [{ op: 'replace', path: '/a', value: null }])).toEqual({ a: null })
  })

  it('目标必须已经存在', () => {
    expectRejected({ a: 1 }, [{ op: 'replace', path: '/b', value: 2 }])
    expectRejected({ a: [1, 2] }, [{ op: 'replace', path: '/a/2', value: 3 }])
    expectRejected({ a: [1, 2] }, [{ op: 'replace', path: '/a/-', value: 3 }])
    expectRejected({ a: {} }, [{ op: 'replace', path: '/a/b/c', value: 3 }])
  })

  it('指向根时，整个文档换成给的值（包括 0 这样的值）', () => {
    expect(apply({ a: 1 }, [{ op: 'replace', path: '', value: { b: 2 } }])).toEqual({ b: 2 })
    expect(apply({ a: 1 }, [{ op: 'replace', path: '', value: 0 }])).toBe(0)
  })
})

describe('move', () => {
  it('先取走再放下：数组里的下标按取走之后的算', () => {
    expect(apply({ a: [0, 1, 2, 3] }, [{ op: 'move', from: '/a/0', path: '/a/3' }])).toEqual({ a: [1, 2, 3, 0] })
    expect(apply({ a: [0, 1, 2, 3] }, [{ op: 'move', from: '/a/3', path: '/a/0' }])).toEqual({ a: [3, 0, 1, 2] })
    expect(apply({ a: [0, 1, 2] }, [{ op: 'move', from: '/a/0', path: '/a/-' }])).toEqual({ a: [1, 2, 0] })
    expectRejected({ a: [0, 1, 2, 3] }, [{ op: 'move', from: '/a/0', path: '/a/4' }])
  })

  it('在对象之间、对象和数组之间移动', () => {
    expect(apply({ a: { x: 1 }, b: {} }, [{ op: 'move', from: '/a/x', path: '/b/y' }])).toEqual({ a: {}, b: { y: 1 } })
    expect(apply({ a: { x: 1 }, list: [0] }, [{ op: 'move', from: '/a/x', path: '/list/0' }])).toEqual({ a: {}, list: [1, 0] })
    expect(apply({ a: 1, b: 2 }, [{ op: 'move', from: '/a', path: '/b' }])).toEqual({ b: 1 })
  })

  it('不能把值移进它自己内部', () => {
    expectRejected({ a: { b: {} } }, [{ op: 'move', from: '/a', path: '/a/b/c' }])
    expectRejected({ a: { b: {} } }, [{ op: 'move', from: '/a', path: '/a/x' }])
    expectRejected({ a: [[1]] }, [{ op: 'move', from: '/a/0', path: '/a/0/0' }])
    expectRejected({ a: {} }, [{ op: 'move', from: '', path: '/a/x' }])
  })

  it('数组里也一样：取走之后后面的元素补到了原来的下标上，目标看似又存在了，仍然算移进自己内部', () => {
    // 如果先删后加而不查这一条，[1] 会被塞进原本排在它后面的 [2] 里
    expectRejected({ a: [[1], [2]] }, [{ op: 'move', from: '/a/0', path: '/a/0/0' }])
    expectRejected({ a: [[1], [2]] }, [{ op: 'move', from: '/a/0', path: '/a/0/-' }])
    expectRejected({ list: [{ items: ['x'] }, { items: ['y'] }] }, [{ op: 'move', from: '/list/0', path: '/list/0/items/0' }])
  })

  it('只是名字有相同的开头，不算“自己内部”', () => {
    expect(apply({ a: 1 }, [{ op: 'move', from: '/a', path: '/ab' }])).toEqual({ ab: 1 })
    expect(apply({ a: { x: 1 }, ab: {} }, [{ op: 'move', from: '/a', path: '/ab/c' }])).toEqual({ ab: { c: { x: 1 } } })
  })

  it('把子成员移到上一级的位置上是允许的', () => {
    expect(apply({ a: { b: 'inner' } }, [{ op: 'move', from: '/a/b', path: '/a' }])).toEqual({ a: 'inner' })
  })

  it('移到原地等于什么都没做', () => {
    expect(apply({ a: [1, 2], b: 3 }, [{ op: 'move', from: '/a/1', path: '/a/1' }])).toEqual({ a: [1, 2], b: 3 })
    expect(apply({ a: 1 }, [{ op: 'move', from: '/a', path: '/a' }])).toEqual({ a: 1 })
  })

  it('from 必须存在', () => {
    expectRejected({ a: 1 }, [{ op: 'move', from: '/nope', path: '/b' }])
    expectRejected({ a: [1] }, [{ op: 'move', from: '/a/1', path: '/b' }])
    expectRejected({ a: [1] }, [{ op: 'move', from: '/a/-', path: '/b' }])
  })

  it('from 必须存在，即使它和 path 是同一个位置', () => {
    expectRejected({ a: 1 }, [{ op: 'move', from: '/nope', path: '/nope' }])
  })
})

describe('copy', () => {
  it('复制出来的是独立的一份', () => {
    const result = apply({ a: { list: [1, { deep: true }] } }, [{ op: 'copy', from: '/a', path: '/b' }]) as { a: { list: unknown[] }; b: { list: unknown[] } }
    expect(result).toEqual({ a: { list: [1, { deep: true }] }, b: { list: [1, { deep: true }] } })
    expect(result.b).not.toBe(result.a)
    expect(result.b.list).not.toBe(result.a.list)
    expect(result.b.list[1]).not.toBe(result.a.list[1])
  })

  it('复制之后再改其中一份，另一份不变', () => {
    const ops = [
      { op: 'copy', from: '/a', path: '/b' },
      { op: 'add', path: '/b/list/-', value: 2 },
    ]
    expect(apply({ a: { list: [1] } }, ops)).toEqual({ a: { list: [1] }, b: { list: [1, 2] } })
  })

  it('可以复制进数组、复制到自己内部', () => {
    expect(apply({ a: [1, 2] }, [{ op: 'copy', from: '/a/0', path: '/a/-' }])).toEqual({ a: [1, 2, 1] })
    expect(apply({ a: { x: 1 } }, [{ op: 'copy', from: '/a', path: '/a/self' }])).toEqual({ a: { x: 1, self: { x: 1 } } })
  })

  it('from 必须存在', () => {
    expectRejected({ a: 1 }, [{ op: 'copy', from: '/nope', path: '/b' }])
    expectRejected({ a: [1] }, [{ op: 'copy', from: '/a/-', path: '/b' }])
  })

  it('目标的上一级必须存在', () => {
    expectRejected({ a: 1 }, [{ op: 'copy', from: '/a', path: '/b/c' }])
  })
})

describe('test', () => {
  it('对象比较不看成员的顺序，数组比较看顺序', () => {
    expect(apply({ a: { x: 1, y: [1, { p: 1, q: 2 }] } }, [{ op: 'test', path: '/a', value: { y: [1, { q: 2, p: 1 }], x: 1 } }])).toEqual({ a: { x: 1, y: [1, { p: 1, q: 2 }] } })
    expectRejected({ a: [1, 2] }, [{ op: 'test', path: '/a', value: [2, 1] }])
  })

  it.each([
    ['数字和字符串', 1, '1'],
    ['空值和 0', null, 0],
    ['空值和 false', null, false],
    ['空值和空字符串', null, ''],
    ['0 和 false', 0, false],
    ['空数组和空对象', [], {}],
    ['多一个成员', { a: 1 }, { a: 1, b: 2 }],
    ['少一个成员', { a: 1, b: 2 }, { a: 1 }],
    ['数组长度不同', [1, 2], [1, 2, 3]],
    ['大小写不同的字符串', 'Abc', 'abc'],
  ])('类型或内容不同就失败：%s', (_name, actual, expected) => {
    expectRejected({ v: actual }, [{ op: 'test', path: '/v', value: expected }])
    expectRejected({ v: expected }, [{ op: 'test', path: '/v', value: actual }])
  })

  it.each([
    ['空值', null],
    ['false', false],
    ['0', 0],
    ['空字符串', ''],
    ['空数组', []],
    ['空对象', {}],
    ['小数', 1.5],
  ])('相等时成功：%s', (_name, value) => {
    expect(apply({ v: value }, [{ op: 'test', path: '/v', value }])).toEqual({ v: value })
  })

  it('路径不存在算失败', () => {
    expectRejected({ a: 1 }, [{ op: 'test', path: '/b', value: null }])
    expectRejected({ a: [1] }, [{ op: 'test', path: '/a/1', value: null }])
    expectRejected({ a: [1] }, [{ op: 'test', path: '/a/-', value: null }])
  })

  it('test 不改文档', () => {
    const doc = { a: { b: [1, 2] } }
    expect(apply(doc, [{ op: 'test', path: '/a/b', value: [1, 2] }])).toEqual(doc)
  })
})

describe('整组补丁按顺序套用，要么全生效，要么全不生效', () => {
  it('后一步在前一步的结果上进行', () => {
    const ops = [
      { op: 'remove', path: '/a/0' },
      { op: 'add', path: '/a/0', value: 9 },
      { op: 'replace', path: '/a/2', value: 7 },
      { op: 'test', path: '/a', value: [9, 2, 7] },
      { op: 'add', path: '/b', value: { list: [] } },
      { op: 'add', path: '/b/list/-', value: 'x' },
      { op: 'copy', from: '/b/list', path: '/c' },
      { op: 'move', from: '/a', path: '/b/numbers' },
    ]
    expect(apply({ a: [1, 2, 3] }, ops)).toEqual({ b: { list: ['x'], numbers: [9, 2, 7] }, c: ['x'] })
  })

  it('最后一步失败，前面几步也不生效：原文档一个字都不变', () => {
    const doc = { a: 1, list: [1, 2], nested: { keep: true } }
    const snapshot = structuredClone(doc)
    const ops: PatchOp[] = [
      { op: 'add', path: '/b', value: 2 },
      { op: 'remove', path: '/list/0' },
      { op: 'replace', path: '/nested/keep', value: false },
      { op: 'test', path: '/a', value: 999 },
    ]
    const error = failure(() => applyPatch(doc, ops))
    expect(doc).toEqual(snapshot)
    expect((error.details as { opIndex?: number }).opIndex).toBe(3)
  })

  it('中间一步失败，后面的步骤不再执行', () => {
    const doc = { a: 1 }
    const ops: PatchOp[] = [
      { op: 'add', path: '/b', value: 2 },
      { op: 'remove', path: '/nope' },
      { op: 'add', path: '/c', value: 3 },
    ]
    const error = failure(() => applyPatch(doc, ops))
    expect(doc).toEqual({ a: 1 })
    expect((error.details as { opIndex?: number }).opIndex).toBe(1)
  })

  it('成功时也不改原文档，返回的是新文档', () => {
    const doc = { a: { list: [1] } }
    const snapshot = structuredClone(doc)
    const result = applyPatch(doc, [
      { op: 'add', path: '/a/list/-', value: 2 },
      { op: 'add', path: '/b', value: true },
    ])
    expect(result).toEqual({ a: { list: [1, 2] }, b: true })
    expect(doc).toEqual(snapshot)
    expect(result).not.toBe(doc)
  })

  it('补丁里的值是复制进去的：同一个值用两次得到两份，之后改补丁不影响结果', () => {
    const shared = { list: [] as number[] }
    const ops: PatchOp[] = [
      { op: 'add', path: '/a', value: shared },
      { op: 'add', path: '/b', value: shared },
      { op: 'add', path: '/a/list/-', value: 1 },
    ]
    const result = applyPatch({}, ops) as { a: { list: number[] }; b: { list: number[] } }
    expect(result).toEqual({ a: { list: [1] }, b: { list: [] } })
    expect(shared).toEqual({ list: [] })
    shared.list.push(42)
    expect(result).toEqual({ a: { list: [1] }, b: { list: [] } })
  })
})

describe('补丁文档自身的结构（C4-03）', () => {
  it.each([
    ['不认识的操作', [{ op: 'merge', path: '/a', value: 1 }]],
    ['操作名大小写不对', [{ op: 'ADD', path: '/b', value: 1 }]],
    ['没有 op', [{ path: '/a', value: 1 }]],
    ['没有 path', [{ op: 'add', value: 1 }]],
    ['path 不是字符串', [{ op: 'add', path: 5, value: 1 }]],
    ['path 是数组', [{ op: 'add', path: ['a'], value: 1 }]],
    ['add 没有 value', [{ op: 'add', path: '/b' }]],
    ['replace 没有 value', [{ op: 'replace', path: '/a' }]],
    ['test 没有 value', [{ op: 'test', path: '/a' }]],
    ['move 没有 from', [{ op: 'move', path: '/b' }]],
    ['copy 没有 from', [{ op: 'copy', path: '/b' }]],
    ['from 不是指针', [{ op: 'copy', from: 'a', path: '/b' }]],
    ['操作是空值', [null]],
    ['操作是字符串', ['add /b 1']],
    ['补丁不是数组', { op: 'add', path: '/b', value: 1 }],
    ['补丁是字符串', '[{"op":"add","path":"/b","value":1}]'],
    ['补丁是空值', null],
  ])('%s被拒绝', (_name, ops) => {
    const doc = { a: 1 }
    failure(() => applyPatch(doc, ops as unknown as PatchOp[]))
    expect(doc).toEqual({ a: 1 })
  })

  it('空补丁是合法的补丁：一条操作都没有，文档原样返回（RFC 6902 只说补丁是操作的数组，没有要求至少一条）', () => {
    const doc = { foo: 1, list: [1, 2] }
    expect(applyPatch(doc, [])).toEqual({ foo: 1, list: [1, 2] })
    expect(applyPatch({}, [])).toEqual({})
    expect(doc).toEqual({ foo: 1, list: [1, 2] })
  })

  it('一组里有一条不合结构，整组都不套用', () => {
    const doc = { a: 1 }
    failure(() => applyPatch(doc, [{ op: 'add', path: '/b', value: 2 }, { op: 'explode', path: '/a' }] as unknown as PatchOp[]))
    expect(doc).toEqual({ a: 1 })
  })

  it('操作数量有上限：几千条操作的补丁被拒绝，二十条的照常套用', () => {
    const many = Array.from({ length: 5000 }, () => ({ op: 'test', path: '/a', value: 1 }))
    expectRejected({ a: 1 }, many)
    const some = Array.from({ length: 20 }, (_, i) => ({ op: 'add', path: `/k${i}`, value: i }))
    expect(Object.keys(apply({}, some) as object)).toHaveLength(20)
  })
})

describe('防原型污染', () => {
  const clean = (): void => {
    expect(({} as Record<string, unknown>).polluted).toBeUndefined()
    expect(([] as unknown as Record<string, unknown>).polluted).toBeUndefined()
    expect(Object.keys(Object.prototype)).toEqual([])
  }

  it.each([
    ['往 __proto__ 下面加成员', {}, [{ op: 'add', path: '/__proto__/polluted', value: true }]],
    ['往嵌套对象的 __proto__ 下面加成员', { a: {} }, [{ op: 'add', path: '/a/__proto__/polluted', value: true }]],
    ['把 __proto__ 整个换掉', { a: {} }, [{ op: 'add', path: '/a/__proto__', value: { polluted: true } }]],
    ['替换 __proto__', { a: {} }, [{ op: 'replace', path: '/a/__proto__', value: { polluted: true } }]],
    ['经 constructor.prototype', {}, [{ op: 'add', path: '/constructor/prototype/polluted', value: true }]],
    ['经嵌套对象的 constructor.prototype', { a: {} }, [{ op: 'add', path: '/a/constructor/prototype/polluted', value: true }]],
    ['数组的 __proto__', { a: [] }, [{ op: 'add', path: '/a/__proto__/polluted', value: true }]],
    ['把值移进 __proto__', { a: {}, b: { polluted: true } }, [{ op: 'move', from: '/b', path: '/a/__proto__' }]],
    ['把值复制进 __proto__', { a: {}, b: { polluted: true } }, [{ op: 'copy', from: '/b', path: '/a/__proto__' }]],
    ['从 __proto__ 往外复制', { a: {} }, [{ op: 'copy', from: '/a/__proto__', path: '/b' }]],
    ['删 __proto__ 上的东西', { a: {} }, [{ op: 'remove', path: '/a/__proto__/toString' }]],
  ])('%s：被拒绝，而且没有任何对象被污染', (_name, doc, ops) => {
    expectRejected(doc, ops)
    clean()
  })

  it('值里带着名叫 __proto__ 的键（JSON 里它只是普通的键）也不会污染任何东西', () => {
    const value: unknown = JSON.parse('{"__proto__":{"polluted":true},"ok":1}')
    let result: unknown
    try {
      result = applyPatch({ a: {} }, [{ op: 'add', path: '/a/b', value }])
    } catch (e) {
      expect(isAppError(e)).toBe(true)
    }
    clean()
    const added = (result as { a?: { b?: Record<string, unknown> } } | undefined)?.a?.b
    expect(added?.polluted).toBeUndefined()
  })

  it('不能借数组的 length 截断数组', () => {
    expectRejected({ a: [1, 2, 3] }, [{ op: 'replace', path: '/a/length', value: 0 }])
    expectRejected({ a: [1, 2, 3] }, [{ op: 'add', path: '/a/length', value: 0 }])
  })
})

describe('给模型用的受限补丁（C4-03、C2-11）', () => {
  const basePage = (): PageData =>
    makePage([
      makeBlock('主视觉', 'hero1'),
      makeBlock('区段', 'sec1', {
        children: [makeBlock('富文本', 'rt1'), makeBlock('规格表', 'st1', { source: { kind: 'rows', rows: [{ label: 'Rated power', value: { $fact: uuid(1) } }] } })],
      }),
      makeBlock('询价表单', 'form1'),
    ]) as PageData

  const guarded = (ops: unknown, lockedBlockIds?: readonly string[], page: PageData = basePage()) =>
    applyGuardedPatch(deepFreeze(page), ops as PatchOp[], coreRegistry, lockedBlockIds ? { lockedBlockIds } : {})
  const propsOf = (data: PageData, index: number): Record<string, unknown> => (data.content[index]?.props ?? {}) as Record<string, unknown>
  const childrenOf = (data: PageData, index: number): { type: string; props: Record<string, unknown> }[] => propsOf(data, index).children as { type: string; props: Record<string, unknown> }[]

  describe('合法的修改', () => {
    it('基准页面本身是合法的', () => {
      expect(validatePageData(basePage(), coreRegistry).issues).toEqual([])
    })

    it('改文案：结果里是新文案，校验通过，传入的页面不变', () => {
      const page = basePage()
      const snapshot = structuredClone(page)
      const { data, validation } = applyGuardedPatch(page, [{ op: 'replace', path: '/content/0/props/headline', value: 'Brighter warehouses' }], coreRegistry)
      expect(propsOf(data, 0).headline).toBe('Brighter warehouses')
      expect(validation.ok).toBe(true)
      expect(validation.issues).toEqual([])
      expect(validatePageData(data, coreRegistry).ok).toBe(true)
      expect(page).toEqual(snapshot)
      expect(propsOf(page, 0).headline).not.toBe('Brighter warehouses')
    })

    it('增删区块：区块数和询盘入口数跟着变', () => {
      const added = guarded([{ op: 'add', path: '/content/-', value: makeBlock('底部询盘条', 'bar1') }])
      expect(added.data.content.map((b) => b.props.id)).toEqual(['hero1', 'sec1', 'form1', 'bar1'])
      expect(added.validation.blockCount).toBe(6)
      expect(added.validation.inquiryEntries).toBe(2)

      const removed = guarded([{ op: 'remove', path: '/content/2' }])
      expect(removed.data.content.map((b) => b.props.id)).toEqual(['hero1', 'sec1'])
      expect(removed.validation.inquiryEntries).toBe(0)
    })

    it('调整顺序', () => {
      const { data } = guarded([{ op: 'move', from: '/content/2', path: '/content/0' }])
      expect(data.content.map((b) => b.props.id)).toEqual(['form1', 'hero1', 'sec1'])
    })

    it('改插槽里的区块', () => {
      const { data } = guarded([{ op: 'replace', path: '/content/1/props/children/0/props/content', value: richText({ text: 'Updated copy.' }) }])
      expect(childrenOf(data, 1)[0]?.props.content).toEqual(richText({ text: 'Updated copy.' }))
    })

    it('改搜索信息：页面标题和描述', () => {
      const { data } = guarded([
        { op: 'replace', path: '/root/props/title', value: 'LED high bay lights' },
        { op: 'add', path: '/root/props/description', value: 'High bay lights for warehouses.' },
      ])
      expect(data.root.props.title).toBe('LED high bay lights')
      expect(data.root.props.description).toBe('High bay lights for warehouses.')
    })

    it('整体替换 /content 也在允许范围内', () => {
      const { data, validation } = guarded([{ op: 'replace', path: '/content', value: [makeBlock('询价表单', 'only1')] }])
      expect(data.content.map((b) => b.props.id)).toEqual(['only1'])
      expect(validation.blockCount).toBe(1)
    })

    it('整体替换 /root/props 也在允许范围内', () => {
      const { data } = guarded([{ op: 'replace', path: '/root/props', value: { title: 'LED high bay lights', description: 'High bay lights for warehouses.' } }])
      expect(data.root.props).toEqual({ title: 'LED high bay lights', description: 'High bay lights for warehouses.' })
    })

    it('事实引用可以换成另一条事实的引用（事实是否已确认由发布质检去查）', () => {
      const { data, validation } = guarded([{ op: 'replace', path: '/content/1/props/children/1/props/source/rows/0/value', value: { $fact: uuid(2) } }])
      expect(validation.factRefs.map((f) => f.factId)).toEqual([uuid(2)])
      expect(validatePageData(data, coreRegistry).ok).toBe(true)
    })

    // 裁定 R-022：受限补丁同样按 RFC 6902 忽略没有为该操作定义的成员——
    // 即使多余的 from 指向范围之外（/zones、/root/readOnly），也只是被忽略，不影响这条操作
    it.each([
      ['add 带着 from', [{ op: 'add', path: '/root/props/description', value: 'High bay lights.', from: '/zones', xyz: 1 }], (d: PageData) => expect(d.root.props.description).toBe('High bay lights.')],
      ['remove 带着 value 和 from', [{ op: 'remove', path: '/content/2', value: 'ignored', from: '/zones' }], (d: PageData) => expect(d.content.map((b) => b.props.id)).toEqual(['hero1', 'sec1'])],
      ['replace 带着 from', [{ op: 'replace', path: '/content/0/props/headline', value: 'Brighter warehouses', from: '/root/readOnly' }], (d: PageData) => expect(propsOf(d, 0).headline).toBe('Brighter warehouses')],
      ['move 带着 value', [{ op: 'move', from: '/content/2', path: '/content/0', value: { type: 'RawHtml', props: { id: 'x1' } } }], (d: PageData) => expect(d.content.map((b) => b.props.id)).toEqual(['form1', 'hero1', 'sec1'])],
      ['copy 带着 value', [{ op: 'copy', from: '/root/props/title', path: '/root/props/description', value: '<script>alert(1)</script>' }], (d: PageData) => expect(d.root.props.description).toBe(d.root.props.title)],
      ['test 带着 from', [{ op: 'test', path: '/content/0/props/id', value: 'hero1', from: '/zones' }], (d: PageData) => expect(d).toEqual(basePage())],
    ])('%s：照常套用（多余的成员一律忽略）', (_name, ops, check) => {
      const { data, validation } = guarded(ops)
      expect(validation.ok).toBe(true)
      check(data)
      expect(JSON.stringify(data)).not.toContain('RawHtml')
      expect(JSON.stringify(data)).not.toContain('<script>')
    })
  })

  describe('只许动 /content 与 /root/props', () => {
    it.each([
      ['整个文档', [{ op: 'replace', path: '', value: { root: { props: { title: 'Hijacked' } }, content: [] } }]],
      ['root 这一层', [{ op: 'replace', path: '/root', value: { props: { title: 'Hijacked' } } }]],
      ['root 下面别的键', [{ op: 'add', path: '/root/readOnly', value: true }]],
      ['zones', [{ op: 'add', path: '/zones', value: {} }]],
      ['zones 里面', [{ op: 'add', path: '/zones/sec1:children', value: [] }]],
      ['页面上别的键', [{ op: 'add', path: '/scripts', value: [] }]],
      ['名字只是以 content 开头的键', [{ op: 'add', path: '/contents', value: [] }]],
      ['合法操作后面跟一条越界的', [{ op: 'replace', path: '/content/0/props/headline', value: 'Fine' }, { op: 'add', path: '/zones', value: {} }]],
      ['把整个文档复制进内容里', [{ op: 'copy', from: '', path: '/content/0/props/eyebrow' }]],
    ])('动%s被拒绝', (_name, ops) => {
      const page = basePage()
      const snapshot = structuredClone(page)
      failure(() => applyGuardedPatch(page, ops as PatchOp[], coreRegistry))
      expect(page).toEqual(snapshot)
    })

    it.each([
      ['/contents', [{ op: 'add', path: '/contents', value: [] }]],
      ['/content-x', [{ op: 'add', path: '/content-x', value: [] }]],
      ['/contentx', [{ op: 'add', path: '/contentx', value: [] }]],
      ['/root/propsX', [{ op: 'add', path: '/root/propsX', value: { title: 'x' } }]],
      ['/root/props-x', [{ op: 'add', path: '/root/props-x', value: 'x' }]],
      ['/root/propsX 下面', [{ op: 'replace', path: '/root/propsX/title', value: 'x' }]],
      ['从 /contents 复制', [{ op: 'copy', from: '/contents', path: '/content/-' }]],
      ['从 /root/propsX 移动', [{ op: 'move', from: '/root/propsX', path: '/root/props/description' }]],
    ])('名字只是和允许的位置前缀相同（%s）：被拒绝，并指出是第几条操作越界（C4-08）', (_name, ops) => {
      const page = basePage()
      const snapshot = structuredClone(page)
      const error = failure(() => applyGuardedPatch(page, ops as PatchOp[], coreRegistry))
      // 拦在套用之前、指出越界的那条操作；而不是先套上去、再靠套用后的整页校验碰巧拦下
      expect((error.details as { opIndex?: number }).opIndex).toBe(0)
      expect(page).toEqual(snapshot)
    })

    // 下面几条的页面带着结构之外的键（例如旧数据），补丁把它删掉或移走以后，页面本身是合法的——
    // 所以拦下它们的只能是“只许动 /content 与 /root/props”这条规矩，而不是套用后的校验
    const withStray = (stray: Record<string, unknown>, rootStray: Record<string, unknown> = {}): PageData => {
      const page = basePage() as unknown as Record<string, unknown>
      return { ...page, ...stray, root: { ...(page.root as Record<string, unknown>), ...rootStray } } as unknown as PageData
    }
    it.each([
      ['删掉页面上多出来的 /contents', withStray({ contents: [] }), [{ op: 'remove', path: '/contents' }]],
      ['删掉页面上多出来的 /content-x', withStray({ 'content-x': 'junk' }), [{ op: 'remove', path: '/content-x' }]],
      ['删掉 root 下面多出来的 /root/propsX', withStray({}, { propsX: { title: 'x' } }), [{ op: 'remove', path: '/root/propsX' }]],
      ['把 /root/propsX 移进页面属性', withStray({}, { propsX: 'High bay lights for warehouses.' }), [{ op: 'move', from: '/root/propsX', path: '/root/props/description' }]],
      ['把 /contents 整个移进插槽', withStray({ contents: [makeBlock('富文本', 'rt9')] }), [{ op: 'move', from: '/contents', path: '/content/1/props/children' }]],
    ])('%s：套用后的页面虽然合法，动的却是范围之外的位置，照样被拒绝', (_name, page, ops) => {
      const snapshot = structuredClone(page)
      // 先确认：不经过受限补丁、直接套用的话，结果是一张合法的页面
      expect(validatePageData(applyPatch(page, ops as PatchOp[]), coreRegistry).issues).toEqual([])
      failure(() => applyGuardedPatch(page, ops as PatchOp[], coreRegistry))
      expect(page).toEqual(snapshot)
    })

    it('把范围之外的东西移进来也不行：移走本身就改动了那里', () => {
      // zones 里只允许有空的区域；把它移进插槽，结果在结构上是合法的，但 zones 被动过了
      const page = { ...basePage(), zones: { 'sec1:children': [] } } as PageData
      expect(validatePageData(page, coreRegistry).issues).toEqual([])
      const snapshot = structuredClone(page)
      failure(() => applyGuardedPatch(page, [{ op: 'move', from: '/zones/sec1:children', path: '/content/1/props/children' }], coreRegistry))
      failure(() => applyGuardedPatch(page, [{ op: 'remove', path: '/zones/sec1:children' }], coreRegistry))
      expect(page).toEqual(snapshot)
    })
  })

  describe('套用后必须通过校验', () => {
    it.each([
      ['加一个不认识的区块', [{ op: 'add', path: '/content/-', value: { type: 'RawHtml', props: { id: 'x1', html: '<script>alert(1)</script>' } } }]],
      ['文案改成带 HTML 的', [{ op: 'replace', path: '/content/0/props/headline', value: '<b>Best</b> lights' }]],
      ['删掉必填属性', [{ op: 'remove', path: '/content/0/props/headline' }]],
      ['加结构之外的属性', [{ op: 'add', path: '/content/0/props/onclick', value: 'alert(1)' }]],
      ['加一个编号重复的区块', [{ op: 'add', path: '/content/-', value: makeBlock('富文本', 'hero1') }]],
      ['删掉区块的编号', [{ op: 'remove', path: '/content/0/props/id' }]],
      ['按钮链接改成 javascript:', [{ op: 'add', path: '/content/0/props/primaryAction', value: { label: 'Go', link: { kind: 'url', href: 'javascript:alert(1)' } } }]],
      ['把绑定事实的值改成字面量（C4-05：不能碰事实值）', [{ op: 'replace', path: '/content/1/props/children/1/props/source/rows/0/value', value: '50 W' }]],
      ['把绑定事实的值改成数字', [{ op: 'replace', path: '/content/1/props/children/1/props/source/rows/0/value', value: 50 }]],
      ['事实引用里夹带字面量', [{ op: 'add', path: '/content/1/props/children/1/props/source/rows/0/value/text', value: '50 W' }]],
      ['页面标题清空', [{ op: 'replace', path: '/root/props/title', value: '' }]],
      ['删掉页面标题', [{ op: 'remove', path: '/root/props/title' }]],
      ['页面属性里加自定义代码', [{ op: 'add', path: '/root/props/customHead', value: '<script>alert(1)</script>' }]],
      ['插槽里塞一段文字', [{ op: 'add', path: '/content/1/props/children/-', value: 'stray text' }]],
      ['删掉整个 content', [{ op: 'remove', path: '/content' }]],
    ])('%s：被拒绝，说明哪里不合格，传入的页面不变', (_name, ops) => {
      const page = basePage()
      const snapshot = structuredClone(page)
      const error = failure(() => applyGuardedPatch(page, ops as PatchOp[], coreRegistry))
      const issues = (error.details as { issues?: { level: string; pointer: string }[] }).issues ?? []
      expect(issues.length).toBeGreaterThan(0)
      expect(issues.every((i) => i.level === 'error')).toBe(true)
      expect(page).toEqual(snapshot)
    })

    it('补丁本身套不上（路径不存在）：被拒绝，指出是第几条操作', () => {
      const error = failure(() =>
        guarded([
          { op: 'replace', path: '/content/0/props/headline', value: 'Fine' },
          { op: 'replace', path: '/content/9/props/headline', value: 'No such block' },
        ]),
      )
      expect((error.details as { opIndex?: number }).opIndex).toBe(1)
    })

    it('test 不通过：整组不生效', () => {
      const page = basePage()
      const snapshot = structuredClone(page)
      failure(() =>
        applyGuardedPatch(
          page,
          [
            { op: 'replace', path: '/content/0/props/headline', value: 'Changed' },
            { op: 'test', path: '/content/2/type', value: 'SomethingElse' },
          ],
          coreRegistry,
        ),
      )
      expect(page).toEqual(snapshot)
    })

    it('操作数量超过上限被拒绝', () => {
      const many = Array.from({ length: 5000 }, () => ({ op: 'test', path: '/content/0/props/id', value: 'hero1' }))
      failure(() => guarded(many))
    })

    it('模型给出的补丁不合结构时，一律按校验失败处理，而不是抛出别的异常', () => {
      const malformed: readonly (readonly [string, unknown])[] = [
        ['没有 path', [{ op: 'add', value: 1 }]],
        ['path 是数字', [{ op: 'add', path: 5, value: 1 }]],
        ['操作是空值', [null]],
        ['补丁不是数组', { op: 'add', path: '/content/-', value: 1 }],
        ['补丁是空值', null],
        ['不认识的操作', [{ op: 'merge', path: '/content/0', value: {} }]],
        ['move 没有 from', [{ op: 'move', path: '/content/0' }]],
      ]
      const wrong: string[] = []
      for (const [name, ops] of malformed) {
        try {
          guarded(ops)
          wrong.push(`${name}：没有被拒绝`)
        } catch (e) {
          if (!isAppError(e) || e.code !== 'validation_failed') wrong.push(`${name}：抛出的是 ${e instanceof Error ? e.name : typeof e}`)
        }
      }
      expect(wrong).toEqual([])
    })

    it('经 __proto__ 的路径被拒绝，没有任何对象被污染', () => {
      failure(() => guarded([{ op: 'add', path: '/content/0/props/__proto__/polluted', value: true }]))
      failure(() => guarded([{ op: 'add', path: '/content/__proto__/polluted', value: true }]))
      expect(({} as Record<string, unknown>).polluted).toBeUndefined()
    })
  })

  describe('锁定的区块内容不许变（C2-11）', () => {
    const lockedIds = (error: AppError): string[] => [...((error.details as { lockedBlockIds?: string[] }).lockedBlockIds ?? [])].sort()

    it('没有锁定时可以改', () => {
      expect(propsOf(guarded([{ op: 'replace', path: '/content/0/props/headline', value: 'Changed' }]).data, 0).headline).toBe('Changed')
    })

    it('改锁定区块的属性被拒绝，并指出是哪个区块', () => {
      const error = failure(() => guarded([{ op: 'replace', path: '/content/0/props/headline', value: 'Changed' }], ['hero1']))
      expect(lockedIds(error)).toEqual(['hero1'])
    })

    it.each([
      ['给锁定区块加可选属性', [{ op: 'add', path: '/content/0/props/subheadline', value: 'Added by AI' }]],
      ['删掉锁定区块', [{ op: 'remove', path: '/content/0' }]],
      ['把锁定区块整个换成另一个内容', [{ op: 'replace', path: '/content/0', value: makeBlock('主视觉', 'hero1', { headline: 'Rewritten' }) }]],
      ['把锁定区块换成同编号的另一种区块', [{ op: 'replace', path: '/content/0', value: makeBlock('富文本', 'hero1') }]],
      ['改锁定区块的编号', [{ op: 'replace', path: '/content/0/props/id', value: 'hero2' }]],
      ['整体替换 content，没带上锁定区块', [{ op: 'replace', path: '/content', value: [makeBlock('询价表单', 'form1')] }]],
      ['整体替换 content，锁定区块的内容被改了', [{ op: 'replace', path: '/content', value: [makeBlock('主视觉', 'hero1', { headline: 'Rewritten' }), makeBlock('询价表单', 'form1')] }]],
    ])('%s：被拒绝', (_name, ops) => {
      const page = basePage()
      const snapshot = structuredClone(page)
      const error = failure(() => applyGuardedPatch(page, ops as PatchOp[], coreRegistry, { lockedBlockIds: ['hero1'] }))
      expect(lockedIds(error)).toEqual(['hero1'])
      expect(page).toEqual(snapshot)
    })

    it('改别的区块不受影响，锁定区块原样保留', () => {
      const before = basePage()
      const { data } = guarded(
        [
          { op: 'replace', path: '/content/2/props/title', value: 'Ask for a quote' },
          { op: 'add', path: '/content/-', value: makeBlock('底部询盘条', 'bar1') },
        ],
        ['hero1', 'rt1'],
      )
      expect(propsOf(data, 2).title).toBe('Ask for a quote')
      expect(data.content[0]).toEqual(before.content[0])
      expect(childrenOf(data, 1)[0]).toEqual(childrenOf(before, 1)[0])
    })

    it('锁定的是插槽里的区块：改它被拒绝', () => {
      const error = failure(() => guarded([{ op: 'replace', path: '/content/1/props/children/0/props/width', value: 'narrow' }], ['rt1']))
      expect(lockedIds(error)).toEqual(['rt1'])
    })

    it('锁定的是插槽里的区块：把它所在的容器整个删掉或换掉也被拒绝', () => {
      expect(lockedIds(failure(() => guarded([{ op: 'remove', path: '/content/1' }], ['rt1'])))).toEqual(['rt1'])
      expect(lockedIds(failure(() => guarded([{ op: 'replace', path: '/content/1/props/children', value: [] }], ['rt1'])))).toEqual(['rt1'])
      expect(lockedIds(failure(() => guarded([{ op: 'replace', path: '/content/1', value: makeBlock('区段', 'sec1', { children: [makeBlock('富文本', 'rt1', { width: 'narrow' })] }) }], ['rt1'])))).toEqual(['rt1'])
    })

    it('锁定的是插槽里的区块：改容器自己的属性、改它的兄弟区块是允许的', () => {
      const { data } = guarded(
        [
          { op: 'replace', path: '/content/1/props/background', value: 'surface' },
          { op: 'replace', path: '/content/1/props/children/1/props/striped', value: false },
        ],
        ['rt1'],
      )
      expect(propsOf(data, 1).background).toBe('surface')
      expect(childrenOf(data, 1)[1]?.props.striped).toBe(false)
    })

    it('锁定的是容器：改它里面的区块也算改了它', () => {
      const error = failure(() => guarded([{ op: 'replace', path: '/content/1/props/children/0/props/width', value: 'narrow' }], ['sec1']))
      expect(lockedIds(error)).toEqual(['sec1'])
      expect(lockedIds(failure(() => guarded([{ op: 'add', path: '/content/1/props/children/-', value: makeBlock('富文本', 'rt9') }], ['sec1'])))).toEqual(['sec1'])
    })

    it('同时锁了几个区块，只报被动到的那些', () => {
      const error = failure(() =>
        guarded(
          [
            { op: 'replace', path: '/content/2/props/title', value: 'Changed' },
            { op: 'replace', path: '/content/1/props/children/0/props/width', value: 'narrow' },
          ],
          ['hero1', 'rt1', 'form1'],
        ),
      )
      expect(lockedIds(error)).toEqual(['form1', 'rt1'])
    })

    it('整体替换 content 时把锁定区块原样带上（成员顺序不同也算原样），允许', () => {
      const hero = basePage().content[0] as { type: string; props: Record<string, unknown> }
      const reordered = { props: Object.fromEntries(Object.entries(hero.props).reverse()), type: hero.type }
      const { data } = guarded([{ op: 'replace', path: '/content', value: [makeBlock('询价表单', 'form2'), reordered] }], ['hero1'])
      expect(data.content.map((b) => b.props.id)).toEqual(['form2', 'hero1'])
      expect(data.content[1]).toEqual(hero)
    })

    it('锁定区块的属性一字未改、只是类型被换掉，也算改了', () => {
      // 两种属性结构完全相同的区块：换类型不用动任何属性
      const note = (type: string, zh: string) =>
        defineBlock({ type, version: 1, group: 'content', label: { 'zh-CN': zh, en: type }, props: z.strictObject({ text: plainText(200) }), defaults: { text: '' } }) as unknown as BlockDefinition
      const registry = createRegistry([note('NoteA', '便签甲'), note('NoteB', '便签乙')])
      const page = makePage([{ type: 'NoteA', props: { id: 'n1', _v: 1, text: 'Written by the merchant' } }]) as PageData
      const swap: PatchOp[] = [{ op: 'replace', path: '/content/0/type', value: 'NoteB' }]
      // 没锁定时这是一次合法的修改
      expect(applyGuardedPatch(page, swap, registry).data.content[0]?.type).toBe('NoteB')
      const error = failure(() => applyGuardedPatch(page, swap, registry, { lockedBlockIds: ['n1'] }))
      expect(lockedIds(error)).toEqual(['n1'])
    })

    it('只读不改（test）锁定区块是允许的', () => {
      const { data } = guarded(
        [
          { op: 'test', path: '/content/0/props/id', value: 'hero1' },
          { op: 'replace', path: '/content/2/props/title', value: 'Changed' },
        ],
        ['hero1'],
      )
      expect(propsOf(data, 2).title).toBe('Changed')
    })

    it('锁定清单里有页面上不存在的编号，不影响别的修改', () => {
      const { data } = guarded([{ op: 'replace', path: '/content/0/props/headline', value: 'Changed' }], ['ghost-block'])
      expect(propsOf(data, 0).headline).toBe('Changed')
    })

    it('先改锁定区块、再校验失败：仍然是被拒绝，页面不变', () => {
      const page = basePage()
      const snapshot = structuredClone(page)
      failure(() =>
        applyGuardedPatch(
          page,
          [
            { op: 'replace', path: '/content/0/props/headline', value: 'Changed' },
            { op: 'add', path: '/content/-', value: { type: 'Mystery', props: { id: 'm1' } } },
          ],
          coreRegistry,
          { lockedBlockIds: ['hero1'] },
        ),
      )
      expect(page).toEqual(snapshot)
    })
  })
})
