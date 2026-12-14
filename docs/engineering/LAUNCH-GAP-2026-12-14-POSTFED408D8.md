# 上线差距复盘：买家表单已能提交，商户能否在数据库收件箱看到原文？

**还不能据此确认。** 买家表单已能交给 Worker，数据库也已有独立的询盘写入方法，但这条表单处理路径没有调用该方法。商户收件、分配和回复还缺同一次提交的关联证据。测试服后台健康，不能替代这项验收。

[固定主线区间](https://github.com/zscnyirui-code/saas-waimao-zhanqun/compare/fed408d83e134ae01a7725a717e7746cdcee7cc8...4bb529ed86d082cc5670d553979607f3f00baffa)：2026-12-14 UTC（05:40:20，08:20:15]，从[上期末尾](LAUNCH-GAP-2026-12-14-POST6AA4AE3F.md) `fed408d8` 之后，到 `4bb529ed` 为止。下文最后一节单列截点后的变化，不把它们计入本期。

## 一、询盘在哪一步断开

| 核对对象 | 已有证据 | 还不能说明 |
| --- | --- | --- |
| [#1009 普通表单](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/1009) | [Worker 表单入口](https://github.com/zscnyirui-code/saas-waimao-zhanqun/blob/4bb529ed86d082cc5670d553979607f3f00baffa/apps/storefront-worker/src/api.ts#L363-L372)解析两类表单编码，再交给[现有 CRM 服务](https://github.com/zscnyirui-code/saas-waimao-zhanqun/blob/4bb529ed86d082cc5670d553979607f3f00baffa/apps/storefront-worker/src/api.ts#L205-L208)。这条路径用[进程内集合](https://github.com/zscnyirui-code/saas-waimao-zhanqun/blob/4bb529ed86d082cc5670d553979607f3f00baffa/packages/crm-inquiries/src/store.ts#L68-L76)保存询盘。 | 页面收到受理响应，不代表商户数据库里已有这笔记录。 |
| [#991 只写仓储](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/991) | [acceptPublicInquiryInDb](https://github.com/zscnyirui-code/saas-waimao-zhanqun/blob/4bb529ed86d082cc5670d553979607f3f00baffa/packages/db-repositories/src/public-inquiry-intake.ts#L166-L214)接收上游已核实的站点归属，写入询盘并只返回 `{ accepted: true }`。本截点在应用和包的业务源码中只见定义与导出。 | 不能用没有询盘编号的回执，推定买家页已经获得可追踪编号，或销售已收件。 |
| [#1022 站点归属](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/1022) | 登记了 `D1-PUBLIC-INQUIRY-TARGET-READ-PG`，需按主机名和可信发布版本核对站点。 | 只有任务登记，未接通表单、可信站点与写入仓储。 |

**独立实测的范围。** 在 `d0642e4e` 用 80 份迁移的隔离 PGlite 运行 [#991 两项正向用例](https://github.com/zscnyirui-code/saas-waimao-zhanqun/blob/4bb529ed86d082cc5670d553979607f3f00baffa/packages/db-repositories/tests/d1-public-inquiry-insert-pg.test.ts#L102-L171)，2/2 通过，其余 4 项未选。首次提交得到一条 `WEB_FORM / NEW`、尚未分配的记录。另一个用例中，同租户同键同时发起三次调用，再改文重试一次，四份回执相同，只有一行且原文未被覆盖。两截点间该测试、仓储与迁移无变化。进程内队列不等于原生 PostgreSQL 并发，更不是经页面和商户收件箱的验证。

## 二、三条优先路径

1. **测试服与预发。** [08:09:55 的测试服作业](https://github.com/zscnyirui-code/saas-waimao-zhanqun/actions/runs/49239122180/job/151485454489)核实提交 `fd0d8db1af9f395d39e95dfe4bed016a63aade28`，同步、构建、迁移、重启和健康检查成功。迁移至 1012，无待应用项；后台 200、数据库正常，匿名代理 401。该提交早于 #991。未取得同版预发或生产验收。
2. **商户开通到买家目录。** [#1011](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/1011) 在合成 PGlite 从 1003 的 78 项迁移升级到 80 项。两店相同三语公司故事各有版本，原确认和审计保留，草稿确认重放不重复写；使用替代的连接工厂和合成会话。[#1026](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/1026) 验证第二版发布的审计写入在**事务内**明确失败时，站点、两条数据库路由和质检报告保留旧版，恢复后可重试。它不覆盖数据库提交后的对象上传或边缘路由。下一步应在同一部署上确认商品事实、显式发布，再把版本、目录、详情和搜索正文逐一对齐。
3. **买家询盘到商户回复。** 用该版本的实际买家页提交合成询盘并重试。核对持久记录仅一条、站点及原文一致，正确销售能在商户端读取；用同一记录关联受控回复与沙盒回执。不要把沙盒当作真实邮件送达。

[原盘点](agents/dot-fleet-briefs.md)前台 57.5%、后台 39%、上线工程 48.8% 仅为 `e414f4a2` 的历史基准。三条路径没有同版全程证据，未重算现值。B-017 在截点台账仍为 open。

## 三、主线变更与台账核算

沿第一父链将每个提交与其第一父提交比较，共 **47 笔：38 个 PR、9 次台账归并**。以主要改动计一次，不把随附的测试或登记重复计数。

| 主要改动 | 数量 | PR |
| --- | ---: | --- |
| 产品 | 5 | #1009 表单传输、#1006 官网确认与法律页面、#1073 买家聊天组件、#1080 动效暂停与运营台键盘操作、#991 询盘仓储 |
| 独立验收 | 19 | #999、#1000、#1001、#1002、#1011、#1012、#1014、#1015、#1016、#1018、#1019、#1020、#1021、#1023、#1026、#1029、#1032、#1033、#1040 |
| 仅登记 | 14 | #1013、#1017、#1022、#1024、#1025、#1027、#1030、#1031、#1034、#1035、#1036、#1037、#1038、#1039 |

- **测试文件。** 24 份新锁清单对应 25 个测试文件；逐项核对合入提交及截点内容，SHA-256 全相符。未据此推断全部用例运行通过。
- **本期 38 份分片。** 35 份完整归并；#1009 一份被隔离，第一条笔记已入账（事件 5740），随后 `ready → testing` 不合法，状态未变，变更日志当时没有写入；#1039 和 #1040 两份仍在 inbox。隔离分片并没有撤回已合入的源码。
- **事件对账。** 上期遗留 5 份本期均归并。按动作、作者、编号、标题或笔记原文逐项匹配事件 5722–5813：上期带入 5 个新增、5 条笔记；本期完整归并 46 个新增、35 条笔记；另有 #1009 的 1 条笔记。合计 51 个新增、41 条笔记，任务总数从 1017 到 1068。

## 四、截点后另记：部署已前移，仍需核实买家实际读取的版本

- [3ad95e54](https://github.com/zscnyirui-code/saas-waimao-zhanqun/commit/3ad95e54ee447085119eabc2d19386f02d98cc7a) 归并 #1041（5814–5816）、#1040（5817–5818）与 #1039（5819–5821）。[#1093](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/1093) 后续清理 #1009 的隔离记录、补日志并加强状态校验。以上均不倒算入本期。
- [08:52:13 的测试服回执](https://github.com/zscnyirui-code/saas-waimao-zhanqun/actions/runs/49248142971/job/151511175243)更新至 `58de1c639ea64379fabc8a47dc494d276d73b7a3`。已确认 #991、#1046、#1077 均为祖先；1013 无待迁移，后台 200、数据库正常，匿名代理 401。该版 Worker 的询盘受理入口和询盘写入仓储与本期截点同文。#1077 对 Worker 只改了读取辅助方法的返回类型，未接通两者。
- [#1077](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/1077) 已在窗外合入，合入的发布实现与静态复核头 `2dc96206` 相同。[后台先提交数据库版本](https://github.com/zscnyirui-code/saas-waimao-zhanqun/blob/58de1c639ea64379fabc8a47dc494d276d73b7a3/apps/admin/src/server/editor-publish.ts#L188-L241)，再按可选目标编译上传；[编译器返回的实际目录](https://github.com/zscnyirui-code/saas-waimao-zhanqun/blob/58de1c639ea64379fabc8a47dc494d276d73b7a3/apps/admin/src/server/merchant-site-compile.ts#L782-L800)未用于后台成功回执。测试配置了目标，不能证明正常启动也会配置。应补验：已有 V1 时中断 V2 上传，数据库、边缘指向与买家正文应一致保留 V1，重试成功后按回执目录能读回 V2 原字节。这是源码复核后的验收要求，不是线上故障复现。

本次只核对仓库、既有隔离验收和部署作业回执；未触发部署、访问实际主机、提交真实询盘或外发消息。
