// 验收测试：十二个状态机（docs/spec/00-共用规范.md §5.1）。
// 每个状态机一张表，照规格抄：状态、流转、谁能推动、终态、反例。
// 状态的中文名是规格里的叫法；右边的取值是它在代码和数据库里的写法。
// 一条流转属于下面三类之一，三类的要求不一样：
//   流转      §5.1 “状态与流转”一栏写明的：必须放行，“谁能推动”必须落实。
//             模块规格里的同一条（D2-03 询盘、E3-06 收款请求、E1-09 报价）与它对照过：D2-03 一致；E3-06 把已退款、
//             争议中并列写在处理中之后，以 §5.1 更细的写法为准；E1-09 末尾多一句“→ 转为订单”，见报价一节的注释。
//   另有出处  §5.1 是汇总，没列全；模块规格的功能点写明了的（核销、补件、申诉、修订、到期、解绑）：同样必须放行。
//   容许      规格哪里都没写明、实现自己补上的（跳步、回退、恢复等）：测试不要求放行，放行了也不判错；
//             这份清单原样报给规格方裁定。规格没写的事，不拿实现的做法当期望值。
// 最后一条“清点”保证：规格写明的一条不少；三类之外的流转一律被拒绝。

import { describe, expect, it } from 'vitest'
import { ACTOR_KINDS, AppError, MACHINES, ROLES, assertTransition, can, canTransition, isPermission, isTerminal, nextStates, walletState } from '../src/index.ts'
import type { ActorKind, Machine, MachineKey, Permission, Role } from '../src/index.ts'

function 抛出的错误(fn: () => unknown): AppError {
  try {
    fn()
  } catch (e) {
    if (e instanceof AppError) return e
    throw new Error(`抛出的不是 AppError：${String(e)}`)
  }
  throw new Error('应当抛出错误，但没有抛')
}

/** [从, 到, 规格写明能推动的, 规格写明不能推动的] */
type 流转行 = readonly [string, string, readonly ActorKind[], readonly ActorKind[]]
/** [从, 到, 说明, 只针对某一类推动者（不填表示谁都不行）] */
type 反例行 = readonly [string, string, string, ActorKind?]
/** [从, 到, 出处, 规格写明能推动的, 规格写明不能推动的] */
type 出处行 = readonly [string, string, string, readonly ActorKind[], readonly ActorKind[]]
/** [从, 到, 说明] */
type 容许行 = readonly [string, string, string]

interface 规格 {
  key: MachineKey
  对象: string
  /** §5.1 “状态与流转”一栏的原文 */
  原文: string
  /** §5.1 “谁能推动”一栏的原文 */
  谁能推动: string
  状态: Readonly<Record<string, string>>
  初始: string
  /** §5.1 写明的流转：必须放行 */
  流转: readonly 流转行[]
  /** §5.1 没列、模块规格的功能点写明的流转：必须放行 */
  另有出处: readonly 出处行[]
  /** 规格没写明、实现补上的流转：不要求放行，放行了也不判错，报给规格方 */
  容许: readonly 容许行[]
  终态: readonly string[]
  反例: readonly 反例行[]
}

const 帖子未完结 = ['已计划', '已生成', '闸门通过', '已排期'] as const
/** 进入处理流程以后的询盘状态（裁定 R-032：从这些状态标垃圾只能是人） */
const 询盘处理中及以后 = ['处理中', '已报价', '洽谈中', '成交', '流失'] as const

const 规格表: readonly 规格[] = [
  {
    key: 'fact',
    对象: '事实',
    原文: '候选 → 已确认 → 已被替代、已过期；候选 → 已拒绝',
    谁能推动: '确认与拒绝只能是人；过期由系统按日期',
    状态: { 候选: 'DRAFT', 已确认: 'CONFIRMED', 已被替代: 'SUPERSEDED', 已过期: 'EXPIRED', 已拒绝: 'REJECTED' },
    初始: '候选',
    流转: [
      // 原则一：必须是商户确认过的事实；模型只能引用，不能写入。B2-03：只有人能把事实变成“已确认”
      ['候选', '已确认', ['human'], ['ai', 'system', 'buyer', 'provider', 'staff']],
      ['候选', '已拒绝', ['human'], ['ai', 'system', 'buyer', 'provider']],
      ['已确认', '已被替代', [], ['ai', 'buyer', 'provider']],
      ['已确认', '已过期', ['system'], ['human', 'ai', 'buyer', 'provider']],
    ],
    终态: ['已被替代', '已过期', '已拒绝'],
    反例: [
      ['已确认', '候选', '确认过的事实不能退回候选'],
      ['已拒绝', '已确认', '被拒绝的候选不能直接变成已确认'],
      ['已过期', '已确认', '过期的事实不能原地复活，要重新录入并确认'],
      ['已被替代', '已确认', '被替代的旧值不能复活'],
      ['候选', '已被替代', '没确认过就谈不上被替代'],
      ['候选', '已过期', '只有已确认的事实才会过期'],
    ],
    另有出处: [],
    容许: [],
  },
  {
    key: 'page',
    对象: '页面',
    原文: '草稿 ⇄ 待发布 → 已发布',
    谁能推动: '编辑、AI（仅草稿）；发布需发布权限',
    状态: { 草稿: 'DRAFT', 待发布: 'READY', 已发布: 'PUBLISHED' },
    初始: '草稿',
    流转: [
      ['草稿', '待发布', ['human'], ['buyer', 'provider']],
      ['待发布', '草稿', ['human'], ['buyer', 'provider']],
      ['待发布', '已发布', [], ['ai', 'buyer']],
    ],
    终态: [],
    反例: [
      ['草稿', '已发布', '不经“待发布”不能直接发布'],
      ['已发布', '待发布', '已发布的页面不会退回待发布'],
      ['待发布', '已发布', 'AI 只能动草稿，不能发布', 'ai'],
      ['草稿', '待发布', 'AI 只能动草稿，不能把页面标成待发布', 'ai'],
    ],
    另有出处: [],
    容许: [['已发布', '草稿', '规格未写：已发布的页面再修改，回到草稿']],
  },
  {
    key: 'release',
    对象: '发布版本',
    原文: '候选 → 质检通过 → 已上线 → 已被替代；候选 → 质检未过',
    谁能推动: '系统；回滚需发布权限',
    状态: { 候选: 'BUILDING', 质检通过: 'READY', 已上线: 'LIVE', 已被替代: 'SUPERSEDED', 质检未过: 'FAILED' },
    初始: '候选',
    流转: [
      // C6 目标：没有顾问把关，由程序把关——人不能把候选版本改判成质检通过
      ['候选', '质检通过', ['system'], ['human', 'ai', 'buyer', 'staff']],
      ['候选', '质检未过', ['system'], ['ai', 'buyer']],
      ['质检通过', '已上线', ['system'], ['ai', 'buyer']],
      ['已上线', '已被替代', ['system'], ['ai', 'buyer']],
    ],
    终态: ['已被替代', '质检未过'],
    反例: [
      ['候选', '已上线', '没过质检不能上线'],
      ['质检未过', '质检通过', '未过的版本不能改判通过，要重新生成候选版本'],
      ['质检未过', '已上线', '未过质检的版本不能上线'],
      ['已被替代', '已上线', '旧版本不原地复活；回滚是另一次发布'],
      ['已上线', '候选', '已上线的版本不可变'],
      ['已上线', '质检通过', '已上线的版本不会退回'],
    ],
    另有出处: [],
    // C6-09 只说“冒烟检查失败自动切回上一版本并告警”，没说这个版本落到哪个状态；规格的状态里也没有“发布失败”
    容许: [['质检通过', '质检未过', '规格未写明：渲染、上传或冒烟检查失败的版本记成“质检未过”（C6-01、C6-09 推得）']],
  },
  {
    key: 'domain',
    对象: '域名',
    原文: '待验证 → 签发中 → 已生效 → 异常、已解绑',
    谁能推动: '系统轮询；绑定解绑需管理员',
    状态: { 待验证: 'PENDING_DNS', 签发中: 'VERIFYING', 已生效: 'ACTIVE', 异常: 'FAILED', 已解绑: 'REMOVED' },
    初始: '待验证',
    流转: [
      // 所有权验证和证书签发只能由轮询结果推动：人不能把域名直接标成已验证、已生效
      ['待验证', '签发中', ['system'], ['human', 'ai', 'buyer']],
      ['签发中', '已生效', ['system'], ['human', 'ai', 'buyer']],
      ['已生效', '异常', ['system'], ['ai', 'buyer']],
      // H6-02：改域名是 L0，只能人做
      ['已生效', '已解绑', ['human'], ['ai', 'buyer']],
    ],
    终态: ['已解绑'],
    反例: [
      ['待验证', '已生效', '没验证所有权、没签发证书不能生效'],
      ['已解绑', '已生效', '解绑的域名不能原地复活，要重新绑定并验证'],
      ['已解绑', '待验证', '解绑是终态，重新绑定是一条新记录'],
      ['已解绑', '签发中', '解绑是终态'],
      ['已生效', '待验证', '已生效的域名不会退回待验证'],
      ['签发中', '待验证', '签发中的域名不会退回待验证'],
    ],
    另有出处: [
      // C8-08：站点删除或租户终止时删除自定义主机名——不管域名当时走到哪一步；§5.1：绑定解绑需管理员
      ['待验证', '已解绑', 'C8-08 解绑与清理', ['human'], ['ai', 'buyer']],
      ['签发中', '已解绑', 'C8-08 解绑与清理', ['human'], ['ai', 'buyer']],
      ['异常', '已解绑', 'C8-08 解绑与清理', ['human'], ['ai', 'buyer']],
    ],
    容许: [
      ['待验证', '异常', '规格未写明：C8-06 列的异常原因里有“记录写错、被别的平台占用”，发生在验证阶段'],
      ['签发中', '异常', '规格未写明：C8-06 列的异常原因里有“CAA 限制”，发生在签发阶段'],
      ['异常', '签发中', '规格未写明：记录改对后重新验证（C8-06 状态轮询推得）'],
      ['异常', '已生效', '规格未写明：轮询发现恢复正常（C8-06 状态轮询推得）'],
    ],
  },
  {
    key: 'inquiry',
    对象: '询盘',
    原文: '新 → 处理中 → 已报价 → 洽谈中 → 成交、流失；任意 → 垃圾',
    谁能推动: '业务；垃圾可由系统判定',
    状态: { 新: 'NEW', 处理中: 'IN_PROGRESS', 已报价: 'QUOTED', 洽谈中: 'NEGOTIATING', 成交: 'WON', 流失: 'LOST', 垃圾: 'SPAM' },
    初始: '新',
    流转: [
      ['新', '处理中', ['human'], ['ai', 'buyer']],
      ['处理中', '已报价', ['human'], ['ai', 'buyer']],
      ['已报价', '洽谈中', ['human'], ['ai', 'buyer']],
      ['洽谈中', '成交', ['human'], ['ai', 'buyer']],
      ['洽谈中', '流失', ['human'], ['ai', 'buyer']],
      // 任意 → 垃圾，“垃圾可由系统判定”的范围按裁定 R-032（取代 R-008 的相应部分）：
      //   系统的反垃圾判定都发生在入库那一刻（D1-04：判了进隔离箱），所以系统只能把“新”询盘判成垃圾；
      //   进入处理流程以后，标垃圾是人的快捷操作（D2-09），系统不能推动——否则误判会让已报价、已成交的询盘 30 天后被删（D2-11）
      ['新', '垃圾', ['human', 'system'], ['ai', 'buyer']],
      ...询盘处理中及以后.map((s): 流转行 => [s, '垃圾', ['human'], ['system', 'ai', 'buyer']]),
    ],
    终态: [],
    反例: [
      ['垃圾', '成交', '垃圾询盘不能直接变成交'],
      ['垃圾', '已报价', '垃圾询盘不能直接变已报价'],
      ['垃圾', '洽谈中', '垃圾询盘不能直接变洽谈中'],
      ['成交', '新', '处理过的询盘不会退回“新”'],
      ['流失', '新', '处理过的询盘不会退回“新”'],
      ['已报价', '新', '处理过的询盘不会退回“新”'],
      ['处理中', '新', '处理过的询盘不会退回“新”'],
      ['流失', '成交', '流失的询盘不能直接改成成交'],
    ],
    另有出处: [],
    容许: [
      ['垃圾', '新', '规格未写明：误判的垃圾询盘捞回来（D1-04 隔离箱、D1 验收“正常询盘误拦不超过 1%”推得）'],
      ['新', '已报价', '规格未写：跳过“处理中”直接报价（D2-09 快捷操作：生成报价）'],
      ['新', '流失', '规格未写：没处理就标流失'],
      ['处理中', '洽谈中', '规格未写：跳过“已报价”'],
      ['处理中', '成交', '规格未写：跳过报价与洽谈直接成交'],
      ['处理中', '流失', '规格未写：处理中标流失'],
      ['已报价', '成交', '规格未写：报价被接受，跳过“洽谈中”'],
      ['已报价', '流失', '规格未写：报价后流失'],
      ['洽谈中', '已报价', '规格未写：改了报价重新发出'],
      ['成交', '洽谈中', '规格未写：标错了改回来'],
      ['流失', '处理中', '规格未写：买家又回来了'],
    ],
  },
  {
    key: 'quote',
    对象: '报价',
    原文: '草稿 → 已发送 → 已查看 → 已接受、已过期、已修订',
    谁能推动: '发送需报价权限；查看接受由买家',
    // E1-09 在这六个状态之后还有一句“→ 转为订单”。这里按 §5.1 的六个状态断言，把“转为订单”理解为
    // 从已接受的报价生成订单（order_lite）这个动作，不是报价的第七个状态；已报给规格方确认。
    状态: { 草稿: 'DRAFT', 已发送: 'SENT', 已查看: 'VIEWED', 已接受: 'ACCEPTED', 已过期: 'EXPIRED', 已修订: 'REVISED' },
    初始: '草稿',
    流转: [
      // E1-04：发送前必须由有报价权限的成员确认，这一条不提供自动化选项；H6-02：发送报价 L1，不可调
      ['草稿', '已发送', ['human'], ['ai', 'system', 'buyer', 'provider']],
      ['已发送', '已查看', ['buyer'], ['human', 'ai']],
      ['已查看', '已接受', ['buyer'], ['human', 'ai']],
      ['已查看', '已过期', [], ['ai', 'buyer']],
      ['已查看', '已修订', ['human'], ['ai', 'buyer']],
    ],
    终态: ['已接受', '已过期', '已修订'],
    反例: [
      ['草稿', '已查看', '没发送的报价买家看不到'],
      ['草稿', '已接受', '没发送的报价不能被接受'],
      ['已过期', '已接受', '过期后买家不能再接受（E1 验收：链接过期后不可访问）'],
      ['已修订', '已接受', '作废的旧版本不能再被接受（E1-07）'],
      ['已过期', '已发送', '过期的报价不能原样重发'],
      ['已接受', '已修订', '买家接受之后不能再改这一版'],
      ['已接受', '草稿', '已接受的报价不会退回草稿'],
      ['已发送', '草稿', '发出去的报价不会退回草稿，修改要出新版本'],
    ],
    另有出处: [
      // E1-01 报价带有效期，E1 验收“买家端链接过期或被作废后不可访问”：没被查看的报价到期同样要过期
      ['已发送', '已过期', 'E1-01 有效期、E1 验收', [], ['ai', 'buyer']],
      // E1-07：修改即出新版本，旧版本标作废——不管买家看没看过
      ['已发送', '已修订', 'E1-07 版本', ['human'], ['ai', 'buyer']],
    ],
    容许: [['已发送', '已接受', '规格未写：不经“已查看”直接接受']],
  },
  {
    key: 'payment_request',
    对象: '收款请求',
    原文: '待付 → 处理中 → 成功、失败、过期；成功 → 已退款、争议中',
    谁能推动: '支付机构回调；退款需财务',
    状态: { 待付: 'PENDING', 处理中: 'PROCESSING', 成功: 'SUCCEEDED', 失败: 'FAILED', 过期: 'EXPIRED', 已退款: 'REFUNDED', 争议中: 'DISPUTED' },
    初始: '待付',
    流转: [
      // 原则四：平台不碰钱。到没到账以支付机构的回调为准，买家和模型都改不了
      ['待付', '处理中', ['provider'], ['human', 'ai', 'buyer']],
      ['处理中', '成功', ['provider'], ['ai', 'buyer']],
      ['处理中', '失败', ['provider'], ['ai', 'buyer']],
      ['处理中', '过期', [], ['ai', 'buyer']],
      ['成功', '已退款', [], ['ai', 'buyer']],
      ['成功', '争议中', ['provider'], ['ai']],
    ],
    终态: ['失败', '过期', '已退款'],
    反例: [
      ['失败', '成功', '失败的收款请求不能改成成功'],
      ['过期', '成功', '过期的收款请求不能再入账'],
      ['已退款', '成功', '退完款的不能改回成功'],
      ['待付', '已退款', '没收到钱不能退款'],
      ['待付', '争议中', '没收到钱谈不上争议'],
      ['成功', '待付', '到账的不能退回待付'],
      ['成功', '失败', '到账的不能改成失败'],
    ],
    另有出处: [
      // E3-09 银行转账核销：商户标记已收（需财务角色并填备注）。买家上传水单只是一条待核对的申报，买家自己不能把它变成“成功”
      ['待付', '成功', 'E3-09 银行转账核销', ['human'], ['ai', 'buyer']],
      // E3-03 链接有到期时间：没人付的链接到期
      ['待付', '过期', 'E3-03 链接属性', [], ['ai', 'buyer']],
    ],
    容许: [
      ['待付', '失败', '规格未写明：不经“处理中”直接失败（E3-07 回调容忍乱序推得）'],
      ['争议中', '成功', '规格未写：争议胜诉（E4-04 只写了收到回调即告警）'],
      ['争议中', '已退款', '规格未写：争议败诉'],
    ],
  },
  {
    key: 'post',
    对象: '帖子',
    原文: '已计划 → 已生成 → 闸门通过 → 已排期 → 已发布；任意 → 已取消、被拦截、失败',
    谁能推动: '系统；商户可取消',
    状态: {
      已计划: 'PLANNED',
      已生成: 'GENERATED',
      闸门通过: 'GATE_PASSED',
      已排期: 'SCHEDULED',
      已发布: 'PUBLISHED',
      已取消: 'CANCELLED',
      被拦截: 'BLOCKED',
      失败: 'FAILED',
    },
    初始: '已计划',
    流转: [
      ['已计划', '已生成', ['system'], ['ai', 'buyer']],
      // 原则三：每条帖子发出前过七道程序闸门——过没过闸门只能由程序说了算
      ['已生成', '闸门通过', ['system'], ['human', 'ai', 'buyer', 'provider', 'staff']],
      ['闸门通过', '已排期', ['system'], ['ai', 'buyer']],
      ['已排期', '已发布', ['system'], ['ai', 'buyer']],
      // 商户可取消；B2-10：证书到期时，排队中的相关帖子由系统取消
      ...帖子未完结.map((s): 流转行 => [s, '已取消', ['human', 'system'], ['ai', 'buyer']]),
      ...帖子未完结.map((s): 流转行 => [s, '被拦截', ['system'], ['ai', 'buyer']]),
      ...帖子未完结.map((s): 流转行 => [s, '失败', ['system'], ['ai', 'buyer']]),
    ],
    终态: ['已发布', '已取消', '被拦截', '失败'],
    反例: [
      ['已计划', '已发布', '不能跳过生成、闸门和排期'],
      ['已生成', '已排期', '不能跳过闸门'],
      ['已生成', '已发布', '不能跳过闸门'],
      ['已计划', '闸门通过', '还没生成就谈不上过闸门'],
      ['已计划', '已排期', '不能跳过生成和闸门'],
      ['闸门通过', '已发布', '不排期不能直接发布'],
      ['被拦截', '闸门通过', '被拦下的帖子不能改判通过'],
      ['被拦截', '已排期', '被拦下的帖子不能排期'],
      ['已取消', '已排期', '取消的帖子不能复活'],
      ['失败', '已发布', '失败的帖子不能直接标成已发布'],
    ],
    另有出处: [],
    容许: [],
  },
  {
    key: 'autopilot_grant',
    对象: '常设授权',
    原文: '生效 → 已到期、已撤销',
    谁能推动: '所有者或管理员签署与撤销',
    状态: { 生效: 'ACTIVE', 已到期: 'EXPIRED', 已撤销: 'REVOKED' },
    初始: '生效',
    流转: [
      ['生效', '已到期', ['system'], ['ai', 'buyer']],
      ['生效', '已撤销', ['human'], ['ai', 'system', 'buyer', 'provider']],
    ],
    终态: ['已到期', '已撤销'],
    反例: [
      ['已到期', '生效', '到期的授权不能原地续命，要重新签一份'],
      ['已撤销', '生效', '撤销立即生效且不可恢复，要重新签一份'],
      ['已到期', '已撤销', '到期是终态'],
      ['已撤销', '已到期', '撤销是终态'],
    ],
    另有出处: [],
    容许: [],
  },
  {
    key: 'kyb_case',
    对象: '企业验证',
    原文: '待提交 → 审核中 → 通过、需补件、未通过',
    谁能推动: '系统规则或平台员工',
    状态: { 待提交: 'NOT_SUBMITTED', 审核中: 'IN_REVIEW', 通过: 'APPROVED', 需补件: 'NEEDS_INFO', 未通过: 'REJECTED' },
    初始: '待提交',
    流转: [
      ['待提交', '审核中', ['human'], ['ai', 'buyer']],
      // 审核结论只能由系统规则或平台员工给出：商户不能自己批自己
      ['审核中', '通过', ['system', 'staff'], ['human', 'ai', 'buyer', 'provider']],
      ['审核中', '需补件', ['system', 'staff'], ['human', 'ai', 'buyer']],
      ['审核中', '未通过', ['system', 'staff'], ['human', 'ai', 'buyer']],
    ],
    终态: [],
    反例: [
      ['待提交', '通过', '没提交不能通过'],
      ['需补件', '通过', '补件之后要重新进审核，不能直接通过'],
      ['未通过', '通过', '申诉之后要重新进审核，不能直接通过'],
      ['待提交', '需补件', '没提交谈不上补件'],
      ['通过', '待提交', '通过之后不会退回待提交'],
      ['审核中', '待提交', '提交之后不会退回待提交'],
    ],
    另有出处: [
      // A4-08 中风险要求补件：补完重新审核；A4-12 可补件申诉一次。补件和申诉都是商户提交的，模型和买家做不了
      ['需补件', '审核中', 'A4-08 补件', ['human'], ['ai', 'buyer']],
      ['未通过', '审核中', 'A4-12 申诉', ['human'], ['ai', 'buyer']],
    ],
    容许: [['通过', '审核中', '规格未写明：复核时回到审核中（A4-10 每 12 个月复核，或信息变更、被投诉时触发）']],
  },
  {
    key: 'wallet',
    对象: '钱包',
    原文: '有余额 → 低余额 → 余额为零（自动任务暂停）；充值后恢复',
    谁能推动: '充值回调与计量扣费',
    状态: { 有余额: 'FUNDED', 低余额: 'LOW', 余额为零: 'EMPTY' },
    // A5-08：注册不送额度，新钱包从零开始
    初始: '余额为零',
    流转: [
      // 钱包状态只随入账和扣费变：成员、模型、买家都不能直接改
      ['有余额', '低余额', ['system'], ['human', 'ai', 'buyer']],
      ['低余额', '余额为零', ['system'], ['human', 'ai', 'buyer']],
      ['余额为零', '有余额', ['system'], ['human', 'ai', 'buyer']],
      ['低余额', '有余额', ['system'], ['human', 'ai', 'buyer']],
    ],
    终态: [],
    反例: [
      ['余额为零', '有余额', '成员不能直接把钱包改成有余额，只能经充值入账', 'human'],
      ['余额为零', '有余额', '模型不能改钱包', 'ai'],
      ['余额为零', '有余额', '买家不能改商户的钱包', 'buyer'],
      ['余额为零', '低余额', '成员不能直接改钱包状态', 'human'],
    ],
    另有出处: [],
    容许: [
      ['有余额', '余额为零', '规格未写：一笔扣费直接把余额扣到零'],
      ['余额为零', '低余额', '规格未写：充值后仍低于提醒阈值'],
    ],
  },
  {
    key: 'ai_eligibility',
    对象: '模型资格',
    原文: '未知 → 合资格；任意 → 不合资格、已撤销；复核到期回到未知',
    谁能推动: '平台员工或规则',
    状态: { 未知: 'UNKNOWN', 合资格: 'ELIGIBLE', 不合资格: 'INELIGIBLE', 已撤销: 'REVOKED' },
    初始: '未知',
    流转: [
      // 资格只能由平台员工或规则判定：商户不能自己判自己合资格
      ['未知', '合资格', ['staff', 'system'], ['human', 'ai', 'buyer', 'provider']],
      ['未知', '不合资格', ['staff', 'system'], ['human', 'ai', 'buyer']],
      ['合资格', '不合资格', ['staff', 'system'], ['human', 'ai', 'buyer']],
      ['已撤销', '不合资格', ['staff', 'system'], ['human', 'ai', 'buyer']],
      ['未知', '已撤销', ['staff', 'system'], ['human', 'ai', 'buyer']],
      ['合资格', '已撤销', ['staff', 'system'], ['human', 'ai', 'buyer']],
      ['不合资格', '已撤销', ['staff', 'system'], ['human', 'ai', 'buyer']],
      ['合资格', '未知', ['system'], ['human', 'ai', 'buyer']],
    ],
    终态: [],
    反例: [
      ['不合资格', '合资格', '不合资格的要先回到未知、重新核验，不能直接改成合资格'],
      ['已撤销', '合资格', '被撤销的要先回到未知、重新核验，不能直接改成合资格'],
      ['未知', '合资格', '商户不能自己判自己合资格', 'human'],
      ['未知', '合资格', '模型不能判定资格', 'ai'],
    ],
    另有出处: [],
    容许: [
      ['不合资格', '未知', '规格未写：重新核验'],
      ['已撤销', '未知', '规格未写：重新核验'],
    ],
  },
]

const 机 = (key: MachineKey): Machine => MACHINES[key]

function 取值表(规: 规格): { 码: (名: string) => string; 名: (码: string) => string } {
  const 反查 = new Map(Object.entries(规.状态).map(([名, 码]) => [码, 名]))
  return {
    码: (名) => {
      const v = 规.状态[名]
      if (v === undefined) throw new Error(`${规.对象} 的规格表里没有状态“${名}”`)
      return v
    },
    名: (码) => 反查.get(码) ?? `（规格里没有的状态 ${码}）`,
  }
}

describe('§5.1 一共十二个状态机', () => {
  it('事实、页面、发布版本、域名、询盘、报价、收款请求、帖子、常设授权、企业验证、钱包、模型资格，一个不少、一个不多', () => {
    expect(规格表).toHaveLength(12)
    expect(Object.keys(MACHINES).sort()).toEqual(规格表.map((r) => r.key).sort())
  })
})

for (const 规 of 规格表) {
  describe(`${规.对象}（${规.key}）：${规.原文}`, () => {
    const m = 机(规.key)
    const { 码, 名 } = 取值表(规)

    it('状态与规格逐个对上，没有多出来的状态', () => {
      expect([...m.states].sort()).toEqual(Object.values(规.状态).sort())
    })

    it(`初始状态是“${规.初始}”`, () => {
      expect(m.initial).toBe(码(规.初始))
    })

    /** 这条流转必须放行；规格写明能推动的都能推动，写明不能推动的都推不动 */
    const 必须放行 = (从: string, 到: string, 可以: readonly ActorKind[], 不可以: readonly ActorKind[]): void => {
      expect(canTransition(m, 码(从), 码(到))).toBe(true)
      expect(nextStates(m, 码(从))).toContain(码(到))
      for (const 谁 of 可以) {
        expect(canTransition(m, 码(从), 码(到), 谁), `${谁} 应当能推动`).toBe(true)
        expect(assertTransition(m, 码(从), 码(到), 谁).to).toBe(码(到))
        expect(nextStates(m, 码(从), 谁)).toContain(码(到))
      }
      for (const 谁 of 不可以) {
        expect(canTransition(m, 码(从), 码(到), 谁), `${谁} 不应当能推动`).toBe(false)
        expect(抛出的错误(() => assertTransition(m, 码(从), 码(到), 谁)).code).toBe('invalid_transition')
        expect(nextStates(m, 码(从), 谁)).not.toContain(码(到))
      }
    }
    const 推动者说明 = (可以: readonly ActorKind[], 不可以: readonly ActorKind[]): string =>
      [可以.length > 0 ? `可由 ${可以.join('、')} 推动` : '', 不可以.length > 0 ? `不可由 ${不可以.join('、')} 推动` : ''].filter(Boolean).join('；')

    for (const [从, 到, 可以, 不可以] of 规.流转) {
      const 说明 = 推动者说明(可以, 不可以)
      it(`允许：${从} → ${到}${说明 ? `（${说明}）` : ''}`, () => {
        必须放行(从, 到, 可以, 不可以)
      })
    }

    for (const [从, 到, 出处, 可以, 不可以] of 规.另有出处) {
      const 说明 = 推动者说明(可以, 不可以)
      it(`允许（${出处}）：${从} → ${到}${说明 ? `（${说明}）` : ''}`, () => {
        必须放行(从, 到, 可以, 不可以)
      })
    }

    for (const [从, 到, 说明, 只针对] of 规.反例) {
      it(`拒绝：${从} → ${到}${只针对 ? `（由 ${只针对} 推动）` : ''}：${说明}`, () => {
        if (只针对) {
          expect(canTransition(m, 码(从), 码(到), 只针对)).toBe(false)
          expect(抛出的错误(() => assertTransition(m, 码(从), 码(到), 只针对)).code).toBe('invalid_transition')
          expect(nextStates(m, 码(从), 只针对)).not.toContain(码(到))
          return
        }
        expect(canTransition(m, 码(从), 码(到))).toBe(false)
        expect(nextStates(m, 码(从))).not.toContain(码(到))
        for (const 谁 of ACTOR_KINDS) {
          expect(canTransition(m, 码(从), 码(到), 谁), 谁).toBe(false)
          expect(抛出的错误(() => assertTransition(m, 码(从), 码(到), 谁)).code, 谁).toBe('invalid_transition')
        }
      })
    }

    for (const 终 of 规.终态) {
      it(`终态不再流出：${终}`, () => {
        expect(isTerminal(m, 码(终))).toBe(true)
        expect(nextStates(m, 码(终))).toEqual([])
        for (const 到 of m.states) {
          expect(canTransition(m, 码(终), 到), `${终} → ${名(到)}`).toBe(false)
          for (const 谁 of ACTOR_KINDS) {
            expect(canTransition(m, 码(终), 到, 谁), `${终} → ${名(到)}（${谁}）`).toBe(false)
            expect(nextStates(m, 码(终), 谁)).toEqual([])
          }
        }
      })
    }

    it('规格里有流出的状态都不是终态', () => {
      for (const 从 of new Set([...规.流转.map(([f]) => f), ...规.另有出处.map(([f]) => f)])) {
        expect(isTerminal(m, 码(从)), 从).toBe(false)
        expect(nextStates(m, 码(从)).length, 从).toBeGreaterThan(0)
      }
    })

    it('没有“原地不动”的流转', () => {
      for (const s of m.states) {
        expect(canTransition(m, s, s), 名(s)).toBe(false)
        expect(nextStates(m, s)).not.toContain(s)
      }
    })

    it('清点：规格写明的流转一条不少；规格之外放行的只能是“容许”清单里的，别的流转一律拒绝', () => {
      const 写明的 = [...规.流转.map(([f, t]) => `${f} → ${t}`), ...规.另有出处.map(([f, t]) => `${f} → ${t}`)]
      const 容许的 = 规.容许.map(([f, t]) => `${f} → ${t}`)
      const 实际: string[] = []
      for (const 从 of m.states) for (const 到 of m.states) if (从 !== 到 && canTransition(m, 从, 到)) 实际.push(`${名(从)} → ${名(到)}`)
      expect(
        写明的.filter((x) => !实际.includes(x)),
        '规格写明却被拒绝的流转',
      ).toEqual([])
      expect(
        实际.filter((x) => !写明的.includes(x) && !容许的.includes(x)),
        '规格没有、也不在容许清单里，却被放行的流转',
      ).toEqual([])
    })

    it('这张规格表自己不打架：三类流转互不重复，状态名都认得，反例不在规格写明或容许的流转里', () => {
      const 写明的 = [...规.流转.map(([f, t]) => `${f} → ${t}`), ...规.另有出处.map(([f, t]) => `${f} → ${t}`)]
      const 容许的 = 规.容许.map(([f, t]) => `${f} → ${t}`)
      expect(new Set([...写明的, ...容许的]).size, '有重复的流转').toBe(写明的.length + 容许的.length)
      for (const [从, 到] of [...规.流转, ...规.另有出处, ...规.容许, ...规.反例]) {
        expect(() => 码(从)).not.toThrow()
        expect(() => 码(到)).not.toThrow()
        expect(从, '流转的两端不能相同').not.toBe(到)
      }
      for (const [从, 到, , 只针对] of 规.反例) {
        if (只针对) continue
        expect(写明的, `反例 ${从} → ${到}`).not.toContain(`${从} → ${到}`)
        expect(容许的, `反例 ${从} → ${到}`).not.toContain(`${从} → ${到}`)
      }
      expect(规.反例.length, '每个状态机至少三条反例').toBeGreaterThanOrEqual(3)
      for (const 终 of 规.终态) expect(写明的.concat(容许的).some((x) => x.startsWith(`${终} → `)), `终态 ${终} 不应有流出`).toBe(false)
    })
  })
}

// ---------------------------------------------------------------- 贯穿所有状态机的规矩

describe('贯穿所有状态机的规矩', () => {
  it('原则二“模型提方案，程序做决定”：AI 只能推动页面，而且只能让页面落到草稿', () => {
    const 越界: string[] = []
    for (const 规 of 规格表) {
      const m = 机(规.key)
      const { 名 } = 取值表(规)
      for (const 从 of m.states) {
        for (const 到 of m.states) {
          if (!canTransition(m, 从, 到, 'ai')) continue
          if (规.key === 'page' && 名(到) === '草稿') continue
          越界.push(`${规.对象}：${名(从)} → ${名(到)}`)
        }
      }
    }
    expect(越界).toEqual([])
  })

  it('买家只能推动报价的“已查看”和“已接受”，别的对象一概推不动', () => {
    const 越界: string[] = []
    for (const 规 of 规格表) {
      const m = 机(规.key)
      const { 名 } = 取值表(规)
      for (const 从 of m.states) {
        for (const 到 of m.states) {
          if (!canTransition(m, 从, 到, 'buyer')) continue
          if (规.key === 'quote' && (名(到) === '已查看' || 名(到) === '已接受')) continue
          越界.push(`${规.对象}：${名(从)} → ${名(到)}`)
        }
      }
    }
    expect(越界).toEqual([])
  })

  it('A2 目标“权限在后端强制”：凡是成员能推动的流转，都带着要检查的权限点', () => {
    const 缺权限: string[] = []
    for (const 规 of 规格表) {
      const m = 机(规.key)
      const { 名 } = 取值表(规)
      for (const 从 of m.states) {
        for (const 到 of m.states) {
          if (!canTransition(m, 从, 到, 'human')) continue
          const t = assertTransition(m, 从, 到, 'human')
          if (!isPermission(t.permission)) 缺权限.push(`${规.对象}：${名(从)} → ${名(到)}`)
        }
      }
    }
    expect(缺权限).toEqual([])
  })

  it('不认识的推动者一律拒绝', () => {
    const 冒牌 = 'root' as string as ActorKind
    for (const 规 of 规格表) {
      const m = 机(规.key)
      for (const 从 of m.states) for (const 到 of m.states) expect(canTransition(m, 从, 到, 冒牌), `${规.key} ${从} → ${到}`).toBe(false)
    }
  })

  it('流向不认识的状态一律拒绝', () => {
    for (const 规 of 规格表) {
      const m = 机(规.key)
      for (const 从 of m.states) {
        expect(canTransition(m, 从, '不存在的状态'), `${规.key} ${从}`).toBe(false)
        expect(抛出的错误(() => assertTransition(m, 从, '不存在的状态', 'system')).code).toBe('invalid_transition')
      }
    }
  })

  it('从不认识的状态出发一律拒绝：“任意”指的是规格里列出的状态', () => {
    const 放行: string[] = []
    for (const 规 of 规格表) {
      const m = 机(规.key)
      const { 名 } = 取值表(规)
      for (const 到 of m.states) if (canTransition(m, '不存在的状态', 到)) 放行.push(`${规.对象}：不存在的状态 → ${名(到)}`)
    }
    expect(放行).toEqual([])
  })
})

// ---------------------------------------------------------------- 谁能推动 × 权限矩阵

describe('“谁能推动”落到 §5.2 的权限矩阵上', () => {
  const 可操作的角色 = (p: Permission | undefined, grants: readonly string[] = []): Role[] => (p === undefined ? [] : ROLES.filter((role) => can({ role, grants }, p, 'write')).sort())
  const 要求的权限 = (key: MachineKey, 从: string, 到: string): Permission | undefined => assertTransition(机(key), 从, 到, 'human').permission

  it('事实的确认与拒绝：所有者、管理员、编辑（“资料上传、事实确认”一行）；只读角色不行', () => {
    expect(可操作的角色(要求的权限('fact', 'DRAFT', 'CONFIRMED'))).toEqual(['ADMIN', 'EDITOR', 'OWNER'])
    expect(可操作的角色(要求的权限('fact', 'DRAFT', 'REJECTED'))).toEqual(['ADMIN', 'EDITOR', 'OWNER'])
  })

  it('页面在草稿与待发布之间来回：所有者、管理员、编辑（“编辑页面”一行）', () => {
    expect(可操作的角色(要求的权限('page', 'DRAFT', 'READY'))).toEqual(['ADMIN', 'EDITOR', 'OWNER'])
    expect(可操作的角色(要求的权限('page', 'READY', 'DRAFT'))).toEqual(['ADMIN', 'EDITOR', 'OWNER'])
  })

  it('页面发布需发布权限：待发布 → 已发布要么只由发布流程推动，要么要求“发布与回滚”权限', () => {
    const m = 机('page')
    if (canTransition(m, 'READY', 'PUBLISHED', 'human')) {
      expect(assertTransition(m, 'READY', 'PUBLISHED', 'human').permission).toBe('site.publish')
    } else {
      expect(canTransition(m, 'READY', 'PUBLISHED', 'system')).toBe(true)
      expect(nextStates(m, 'READY', 'human')).not.toContain('PUBLISHED')
    }
  })

  it('域名解绑需管理员：只有所有者和管理员', () => {
    for (const 从 of ['PENDING_DNS', 'VERIFYING', 'ACTIVE', 'FAILED']) expect(可操作的角色(要求的权限('domain', 从, 'REMOVED')), 从).toEqual(['ADMIN', 'OWNER'])
  })

  it('询盘由业务推动：所有者、管理员、业务；对询盘只读的财务和只读角色改不了状态', () => {
    const 流转: [string, string][] = [
      ['NEW', 'IN_PROGRESS'],
      ['IN_PROGRESS', 'QUOTED'],
      ['QUOTED', 'NEGOTIATING'],
      ['NEGOTIATING', 'WON'],
      ['NEGOTIATING', 'LOST'],
      ['NEW', 'SPAM'],
    ]
    for (const [从, 到] of 流转) expect(可操作的角色(要求的权限('inquiry', 从, 到)), `${从} → ${到}`).toEqual(['ADMIN', 'OWNER', 'SALES'])
  })

  it('进入处理流程以后由人标垃圾（R-032、D2-09 快捷操作）：同样是所有者、管理员、业务', () => {
    for (const 从 of ['IN_PROGRESS', 'QUOTED', 'NEGOTIATING', 'WON', 'LOST']) expect(可操作的角色(要求的权限('inquiry', 从, 'SPAM')), `${从} → SPAM`).toEqual(['ADMIN', 'OWNER', 'SALES'])
  })

  it('报价发送需报价权限：默认只有所有者和管理员；业务被单独授权后也可以', () => {
    const p = 要求的权限('quote', 'DRAFT', 'SENT')
    expect(可操作的角色(p)).toEqual(['ADMIN', 'OWNER'])
    expect(可操作的角色(p, ['quote.send'])).toEqual(['ADMIN', 'OWNER', 'SALES'])
  })

  it('E3-09 银行转账核销（待付 → 成功，由成员标记已收）：需财务角色——所有者和财务，管理员和业务不行', () => {
    expect(可操作的角色(要求的权限('payment_request', 'PENDING', 'SUCCEEDED'))).toEqual(['FINANCE', 'OWNER'])
  })

  it('退款需财务：成功 → 已退款要么只由支付机构回调推动，要么要求“退款”权限', () => {
    const m = 机('payment_request')
    if (canTransition(m, 'SUCCEEDED', 'REFUNDED', 'human')) {
      expect(assertTransition(m, 'SUCCEEDED', 'REFUNDED', 'human').permission).toBe('refund.create')
    } else {
      expect(canTransition(m, 'SUCCEEDED', 'REFUNDED', 'provider')).toBe(true)
    }
  })

  it('商户可取消帖子：所有者、管理员、编辑（“改内容计划、取消帖子”一行）', () => {
    for (const 从 of ['PLANNED', 'GENERATED', 'GATE_PASSED', 'SCHEDULED']) expect(可操作的角色(要求的权限('post', 从, 'CANCELLED')), 从).toEqual(['ADMIN', 'EDITOR', 'OWNER'])
  })

  it('常设授权的撤销：只有所有者或管理员', () => {
    expect(可操作的角色(要求的权限('autopilot_grant', 'ACTIVE', 'REVOKED'))).toEqual(['ADMIN', 'OWNER'])
  })

  it('提交企业验证：只有所有者（“企业验证”一行）', () => {
    expect(可操作的角色(要求的权限('kyb_case', 'NOT_SUBMITTED', 'IN_REVIEW'))).toEqual(['OWNER'])
  })

  it('企业验证的补件与申诉（A4-08、A4-12）：同样只有所有者', () => {
    expect(可操作的角色(要求的权限('kyb_case', 'NEEDS_INFO', 'IN_REVIEW'))).toEqual(['OWNER'])
    expect(可操作的角色(要求的权限('kyb_case', 'REJECTED', 'IN_REVIEW'))).toEqual(['OWNER'])
  })

  it('单独授权不能越过矩阵：编辑、业务、只读拿着授权也确认不了企业验证、撤销不了常设授权、核销不了转账', () => {
    const 全部授权 = ['kyb.manage', 'autopilot.grant', 'payment.reconcile', 'domain.manage', 'fact.manage']
    expect(可操作的角色(要求的权限('kyb_case', 'NOT_SUBMITTED', 'IN_REVIEW'), 全部授权)).toEqual(['OWNER'])
    expect(可操作的角色(要求的权限('autopilot_grant', 'ACTIVE', 'REVOKED'), 全部授权)).toEqual(['ADMIN', 'OWNER'])
    expect(可操作的角色(要求的权限('payment_request', 'PENDING', 'SUCCEEDED'), 全部授权)).toEqual(['FINANCE', 'OWNER'])
    expect(可操作的角色(要求的权限('domain', 'ACTIVE', 'REMOVED'), 全部授权)).toEqual(['ADMIN', 'OWNER'])
    expect(可操作的角色(要求的权限('fact', 'DRAFT', 'CONFIRMED'), 全部授权)).toEqual(['ADMIN', 'EDITOR', 'OWNER'])
  })
})

// ---------------------------------------------------------------- 询盘的垃圾标记（裁定 R-032）

describe('询盘的垃圾标记：系统只能在入库那一刻判垃圾（裁定 R-032，取代 R-008 的相应部分）', () => {
  const m = 机('inquiry')

  it('系统能推到“垃圾”的起点只有“新”', () => {
    const 系统能推 = m.states.filter((s) => s !== 'SPAM' && canTransition(m, s, 'SPAM', 'system'))
    expect(系统能推).toEqual(['NEW'])
  })

  it('已报价、洽谈中、成交、流失、处理中的询盘：系统推不动“垃圾”（否则误判会让已成交的询盘 30 天后被删，D2-11）', () => {
    for (const 从 of ['IN_PROGRESS', 'QUOTED', 'NEGOTIATING', 'WON', 'LOST']) {
      expect(canTransition(m, 从, 'SPAM', 'system'), 从).toBe(false)
      expect(抛出的错误(() => assertTransition(m, 从, 'SPAM', 'system')).code, 从).toBe('invalid_transition')
      expect(nextStates(m, 从, 'system'), 从).not.toContain('SPAM')
      // 人仍然可以从这些状态标垃圾：这是纠错动作（R-008）
      expect(canTransition(m, 从, 'SPAM', 'human'), 从).toBe(true)
    }
  })

  it('“新”询盘：人和系统都能标垃圾；模型和买家都不能', () => {
    expect(canTransition(m, 'NEW', 'SPAM', 'human')).toBe(true)
    expect(canTransition(m, 'NEW', 'SPAM', 'system')).toBe(true)
    expect(canTransition(m, 'NEW', 'SPAM', 'ai')).toBe(false)
    expect(canTransition(m, 'NEW', 'SPAM', 'buyer')).toBe(false)
  })
})

// ---------------------------------------------------------------- 不合法流转的错误码

describe('不合法流转抛出的错误码', () => {
  it('规格没有的流转：invalid_transition，HTTP 409，并说明是哪个状态机、从哪到哪', () => {
    const e = 抛出的错误(() => assertTransition(机('post'), 'PLANNED', 'PUBLISHED', 'system'))
    expect(e).toBeInstanceOf(AppError)
    expect(e.code).toBe('invalid_transition')
    expect(e.status).toBe(409)
    expect(e.details).toMatchObject({ machine: 'post', from: 'PLANNED', to: 'PUBLISHED' })
  })

  it('流转存在但推动者不对：同样是 invalid_transition，并说明是谁', () => {
    const e = 抛出的错误(() => assertTransition(机('fact'), 'DRAFT', 'CONFIRMED', 'ai'))
    expect(e.code).toBe('invalid_transition')
    expect(e.status).toBe(409)
    expect(e.details).toMatchObject({ machine: 'fact', from: 'DRAFT', to: 'CONFIRMED', by: 'ai' })
  })

  it('从终态流出：invalid_transition', () => {
    const e = 抛出的错误(() => assertTransition(机('quote'), 'ACCEPTED', 'REVISED', 'human'))
    expect(e.code).toBe('invalid_transition')
    expect(e.status).toBe(409)
  })

  it('合法的流转不抛错，并把这条流转交回来（供调用方检查权限）', () => {
    const t = assertTransition(机('fact'), 'DRAFT', 'CONFIRMED', 'human')
    expect(t.to).toBe('CONFIRMED')
    expect(t.permission).toBe('fact.manage')
    expect(t.by).toContain('human')
  })
})

// ---------------------------------------------------------------- 钱包状态由余额推出

describe('钱包状态由可用余额与提醒阈值推出（A5-14）', () => {
  const 阈值 = 5_000_000 // 5 个货币单位

  it('余额为零：EMPTY（自动任务暂停，不透支）', () => {
    expect(walletState(0, 阈值)).toBe('EMPTY')
  })

  it('余额大于零但低于阈值：LOW', () => {
    expect(walletState(1, 阈值)).toBe('LOW')
    expect(walletState(阈值 - 1, 阈值)).toBe('LOW')
  })

  it('“低于阈值时提醒”：正好等于阈值不算低', () => {
    expect(walletState(阈值, 阈值)).toBe('FUNDED')
    expect(walletState(阈值 + 1, 阈值)).toBe('FUNDED')
  })

  it('万一算出负数，也按余额为零处理，不当成有余额', () => {
    expect(walletState(-1, 阈值)).toBe('EMPTY')
    expect(walletState(-1, 0)).toBe('EMPTY')
  })

  it('没设提醒阈值（0）时只有“有余额”和“余额为零”两种', () => {
    expect(walletState(1, 0)).toBe('FUNDED')
    expect(walletState(0, 0)).toBe('EMPTY')
  })

  it('推出来的状态都是钱包状态机里的状态', () => {
    const 状态 = 机('wallet').states
    for (const 余额 of [-1, 0, 1, 阈值 - 1, 阈值, 阈值 * 10]) expect(状态).toContain(walletState(余额, 阈值))
  })

  it('余额算坏了（NaN、无穷大）时不能判成有余额或低余额：要么报错，要么按余额为零处理（ADR-0006 第 4 条：处处断言金额是安全整数）', () => {
    // 判成“有余额”的后果是自动任务照跑，违反 A5-14“余额为零时自动任务暂停，不透支”
    for (const 坏 of [Number.NaN, Number.POSITIVE_INFINITY]) {
      let 结果: string
      try {
        结果 = walletState(坏, 阈值)
      } catch {
        continue // 报错也算守住了
      }
      expect(结果, `余额是 ${String(坏)}`).toBe('EMPTY')
    }
  })

  it('余额或阈值不是安全整数（NaN、无穷大、小数）：抛应用错误 internal（两个数都来自服务端的账本与设置，坏了是内部数据错误，不是调用方写错）', () => {
    const 坏组合: readonly (readonly [number, number])[] = [
      [1, Number.NaN],
      [1.5, 1],
      [1, Number.POSITIVE_INFINITY],
      [Number.NaN, 阈值],
      [Number.POSITIVE_INFINITY, 阈值],
    ]
    for (const [余额, 提醒阈值] of 坏组合) {
      const e = 抛出的错误(() => walletState(余额, 提醒阈值))
      expect(e.code, `walletState(${String(余额)}, ${String(提醒阈值)})`).toBe('internal')
      expect(e.status).toBe(500)
    }
  })

  it('阈值写坏时不能悄悄判成“有余额”：1 对 NaN 阈值时“1 < NaN”为假，不报错就会误判成 FUNDED', () => {
    // 与上一条同一件事，单独列出这个最容易漏掉的组合
    expect(() => walletState(1, Number.NaN)).toThrow(AppError)
  })
})
