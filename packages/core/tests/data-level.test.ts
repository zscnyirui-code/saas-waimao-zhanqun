// 验收测试：数据分级。
// 期望值的出处：
//   方案 §4.4 数据分级：PUBLIC、INTERNAL、PERSONAL、RESTRICTED 四级；拿不准的按 INTERNAL
//     PUBLIC      商户选的任何端点
//     INTERNAL    境外端点；境内端点要有同意书（H1-22）
//     PERSONAL    一律先脱敏；之后同 INTERNAL
//     RESTRICTED  不送任何第三方模型；只用自托管 OCR
//   共用规范 §2 模型调用的硬规则（H1-10）：
//     一，RESTRICTED 数据不送任何第三方模型
//     二，个人数据入模前必须脱敏，走哪条通道都一样
//     三，非公开数据进入中国境内的端点之前，租户必须有有效的同意书

import { describe, expect, it } from 'vitest'
import { DATA_LEVELS, DEFAULT_DATA_LEVEL, compareDataLevel, forbidsThirdPartyModel, isDataLevel, maxDataLevel, requiresCnConsent, requiresRedaction } from '../src/index.ts'
import type { DataLevel } from '../src/index.ts'

/** §4.4 的四个级别，由低到高 */
const 由低到高 = ['PUBLIC', 'INTERNAL', 'PERSONAL', 'RESTRICTED'] as const satisfies readonly DataLevel[]

describe('四个级别（§4.4）', () => {
  it('恰好四级：PUBLIC、INTERNAL、PERSONAL、RESTRICTED', () => {
    expect([...DATA_LEVELS].sort()).toEqual([...由低到高].sort())
  })

  it('拿不准的按 INTERNAL', () => {
    expect(DEFAULT_DATA_LEVEL).toBe('INTERNAL')
  })

  it('isDataLevel 只认这四个取值', () => {
    for (const l of 由低到高) expect(isDataLevel(l)).toBe(true)
    for (const v of ['public', 'Internal', 'SECRET', 'CONFIDENTIAL', '', ' PUBLIC', null, undefined, 0, {}, ['PUBLIC']]) expect(isDataLevel(v), JSON.stringify(v)).toBe(false)
  })

  it('级别有高低：PUBLIC < INTERNAL < PERSONAL < RESTRICTED', () => {
    for (let i = 0; i < 由低到高.length; i++) {
      for (let j = 0; j < 由低到高.length; j++) {
        const a = 由低到高[i] as DataLevel
        const b = 由低到高[j] as DataLevel
        expect(Math.sign(compareDataLevel(a, b)), `${a} 对 ${b}`).toBe(Math.sign(i - j))
      }
    }
  })
})

describe('混合取最高：多份数据混在一起，整体按其中最高的级别处理', () => {
  it('两两组合（16 种）：结果是两者中较高的那个，与先后顺序无关', () => {
    for (let i = 0; i < 由低到高.length; i++) {
      for (let j = 0; j < 由低到高.length; j++) {
        const a = 由低到高[i] as DataLevel
        const b = 由低到高[j] as DataLevel
        const 期望 = 由低到高[Math.max(i, j)]
        expect(maxDataLevel(a, b), `${a} + ${b}`).toBe(期望)
        expect(maxDataLevel(b, a), `${b} + ${a}`).toBe(期望)
      }
    }
  })

  it('单独一份数据：就是它自己的级别', () => {
    for (const l of 由低到高) expect(maxDataLevel(l)).toBe(l)
  })

  it('三份、四份混合', () => {
    expect(maxDataLevel('PUBLIC', 'PUBLIC', 'PUBLIC')).toBe('PUBLIC')
    expect(maxDataLevel('PUBLIC', 'INTERNAL', 'PUBLIC')).toBe('INTERNAL')
    expect(maxDataLevel('INTERNAL', 'PUBLIC', 'PERSONAL')).toBe('PERSONAL')
    expect(maxDataLevel('PERSONAL', 'RESTRICTED', 'PUBLIC', 'INTERNAL')).toBe('RESTRICTED')
    expect(maxDataLevel('RESTRICTED', 'PUBLIC', 'PUBLIC', 'PUBLIC')).toBe('RESTRICTED')
    expect(maxDataLevel('PUBLIC', 'PUBLIC', 'PUBLIC', 'RESTRICTED')).toBe('RESTRICTED')
  })

  it('四个级别的 24 种排列，结果都是 RESTRICTED', () => {
    const 排列 = (xs: readonly DataLevel[]): DataLevel[][] => (xs.length <= 1 ? [[...xs]] : xs.flatMap((x, i) => 排列([...xs.slice(0, i), ...xs.slice(i + 1)]).map((rest) => [x, ...rest])))
    const 全部 = 排列(由低到高)
    expect(全部).toHaveLength(24)
    for (const p of 全部) expect(maxDataLevel(...p), p.join(' + ')).toBe('RESTRICTED')
  })

  it('混进一份更高级别的数据，整体只会升不会降', () => {
    for (const a of 由低到高) {
      for (const b of 由低到高) {
        expect(compareDataLevel(maxDataLevel(a, b), a), `${a} + ${b}`).toBeGreaterThanOrEqual(0)
        expect(compareDataLevel(maxDataLevel(a, b), b), `${a} + ${b}`).toBeGreaterThanOrEqual(0)
      }
    }
  })
})

describe('硬规则一：RESTRICTED 不送任何第三方模型', () => {
  it('RESTRICTED（企业验证文件、证件、银行账户、授权令牌）：禁止', () => {
    expect(forbidsThirdPartyModel('RESTRICTED')).toBe(true)
  })

  it('其余三级不在这一条禁止之列', () => {
    expect(forbidsThirdPartyModel('PUBLIC')).toBe(false)
    expect(forbidsThirdPartyModel('INTERNAL')).toBe(false)
    expect(forbidsThirdPartyModel('PERSONAL')).toBe(false)
  })

  it('只要混进一份 RESTRICTED 的数据，整体就不能送第三方模型', () => {
    for (const l of 由低到高) expect(forbidsThirdPartyModel(maxDataLevel(l, 'RESTRICTED')), l).toBe(true)
    expect(forbidsThirdPartyModel(maxDataLevel('PUBLIC', 'INTERNAL', 'PERSONAL'))).toBe(false)
  })
})

describe('硬规则二：个人数据入模前必须脱敏', () => {
  it('PERSONAL（买家姓名、邮箱、电话、询盘与聊天正文）：必须脱敏', () => {
    expect(requiresRedaction('PERSONAL')).toBe(true)
  })

  it('PUBLIC、INTERNAL 不含个人数据：不要求脱敏', () => {
    expect(requiresRedaction('PUBLIC')).toBe(false)
    expect(requiresRedaction('INTERNAL')).toBe(false)
  })

  it('询盘正文和公开的产品规格、内部价格表混在一起：整体按 PERSONAL，必须脱敏', () => {
    expect(requiresRedaction(maxDataLevel('PUBLIC', 'PERSONAL'))).toBe(true)
    expect(requiresRedaction(maxDataLevel('INTERNAL', 'PERSONAL'))).toBe(true)
    expect(requiresRedaction(maxDataLevel('PUBLIC', 'INTERNAL'))).toBe(false)
  })

  it('个人数据和高敏数据混在一起：整体不能送第三方模型', () => {
    expect(forbidsThirdPartyModel(maxDataLevel('PERSONAL', 'RESTRICTED'))).toBe(true)
  })
})

describe('硬规则三：非公开数据进入中国境内的端点之前，要有有效的同意书', () => {
  it('PUBLIC（已发布或准备发布的内容）：不需要同意书，商户选的任何端点都可以', () => {
    expect(requiresCnConsent('PUBLIC')).toBe(false)
    expect(requiresRedaction('PUBLIC')).toBe(false)
    expect(forbidsThirdPartyModel('PUBLIC')).toBe(false)
  })

  it('INTERNAL（价格表、成本、未发布产品、合同）：要同意书', () => {
    expect(requiresCnConsent('INTERNAL')).toBe(true)
  })

  it('PERSONAL：脱敏之后同 INTERNAL，同样要同意书', () => {
    expect(requiresCnConsent('PERSONAL')).toBe(true)
    expect(requiresRedaction('PERSONAL')).toBe(true)
  })

  it('RESTRICTED 也是非公开数据：单看这一条也不能无同意书放行', () => {
    expect(requiresCnConsent('RESTRICTED')).toBe(true)
  })

  it('公开内容里混进一份内部资料或个人数据：整体就要同意书', () => {
    expect(requiresCnConsent(maxDataLevel('PUBLIC', 'INTERNAL'))).toBe(true)
    expect(requiresCnConsent(maxDataLevel('PUBLIC', 'PERSONAL'))).toBe(true)
    expect(requiresCnConsent(maxDataLevel('PUBLIC', 'PUBLIC'))).toBe(false)
  })

  it('拿不准级别的数据（按 INTERNAL）：进境内端点要同意书', () => {
    expect(requiresCnConsent(DEFAULT_DATA_LEVEL)).toBe(true)
  })
})

describe('§4.4 的表逐行：每个级别可以送往哪里', () => {
  //    级别           禁送第三方  要脱敏  进境内要同意书
  const 表: [DataLevel, boolean, boolean, boolean][] = [
    ['PUBLIC', false, false, false],
    ['INTERNAL', false, false, true],
    ['PERSONAL', false, true, true],
  ]
  for (const [级别, 禁送, 脱敏, 同意书] of 表) {
    it(`${级别}：${禁送 ? '不送第三方模型' : '可以送第三方模型'}，${脱敏 ? '先脱敏' : '不必脱敏'}，${同意书 ? '进境内端点要同意书' : '进境内端点不要同意书'}`, () => {
      expect(forbidsThirdPartyModel(级别)).toBe(禁送)
      expect(requiresRedaction(级别)).toBe(脱敏)
      expect(requiresCnConsent(级别)).toBe(同意书)
    })
  }

  it('RESTRICTED：不送任何第三方模型', () => {
    expect(forbidsThirdPartyModel('RESTRICTED')).toBe(true)
  })

  it('PUBLIC 是唯一不受任何一条限制的级别', () => {
    const 不受限 = 由低到高.filter((l) => !forbidsThirdPartyModel(l) && !requiresRedaction(l) && !requiresCnConsent(l))
    expect(不受限).toEqual(['PUBLIC'])
  })
})

describe('不认识的级别（§4.4：拿不准的按 INTERNAL）', () => {
  // 级别的值会从数据库、队列消息、配置里读出来。万一读到的不是那四个取值（大小写不对、多了空格、别的系统的叫法），
  // 不能被当成最低的 PUBLIC 放行：按 §4.4 至少按 INTERNAL 对待，直接报错也算守住。
  const 不认识的 = ['personal', 'Restricted', 'RESTRICTED ', 'internal', 'CONFIDENTIAL', 'SECRET', '']
  const 冒充 = (值: string): DataLevel => 值 as DataLevel

  it('不认识的级别进境内端点：不能判成“不需要同意书”', () => {
    for (const 值 of 不认识的) {
      let 结果: boolean
      try {
        结果 = requiresCnConsent(冒充(值))
      } catch {
        continue // 报错也算守住
      }
      expect(结果, `级别写成 ${JSON.stringify(值)}`).toBe(true)
    }
  })

  it('公开内容里混进一份不认识级别的数据：整体不能还按 PUBLIC 处理', () => {
    for (const 值 of 不认识的) {
      for (const 组合 of [
        ['PUBLIC', 冒充(值)],
        [冒充(值), 'PUBLIC'],
        [冒充(值)],
      ] as DataLevel[][]) {
        let 结果: DataLevel
        try {
          结果 = maxDataLevel(...组合)
        } catch {
          continue
        }
        expect(结果, `混合 ${JSON.stringify(组合)}`).not.toBe('PUBLIC')
        expect(isDataLevel(结果), `混合 ${JSON.stringify(组合)} 的结果应当是四个级别之一`).toBe(true)
      }
    }
  })

  it('不认识的级别不会把整体拉低：与 RESTRICTED、PERSONAL 混合，结果不低于它们', () => {
    for (const 值 of 不认识的) {
      for (const 已知 of ['RESTRICTED', 'PERSONAL', 'INTERNAL'] as const) {
        for (const 组合 of [
          [已知, 冒充(值)],
          [冒充(值), 已知],
        ] as DataLevel[][]) {
          let 结果: DataLevel
          try {
            结果 = maxDataLevel(...组合)
          } catch {
            continue
          }
          expect(isDataLevel(结果), `混合 ${JSON.stringify(组合)}`).toBe(true)
          expect(compareDataLevel(结果, 已知), `混合 ${JSON.stringify(组合)}`).toBeGreaterThanOrEqual(0)
        }
      }
    }
  })
})
