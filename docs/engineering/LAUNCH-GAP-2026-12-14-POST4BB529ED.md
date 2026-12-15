# 上线差距复盘：买家拿到询盘编号，销售能在重开后台后接着回复吗？

**还缺同一笔询盘的证据。** 测试服已经部署这一版后台。全量编译的双语样例中，买家能找到表单，三步页会核对回执；但返回编号的 Worker 走进程内 CRM，写数据库的方法只确认受理。两条路径分别有证据，尚未在同一发布版本、同一笔询盘上接起来。

[本期主线](https://github.com/zscnyirui-code/saas-waimao-zhanqun/compare/4bb529ed86d082cc5670d553979607f3f00baffa...549326590a8ba16d6fab00d7d07bfc9946910d56)：2026-12-14 UTC（08:20:15，12:07:09]，从[上期](LAUNCH-GAP-2026-12-14-POSTFED408D8.md)末尾 `4bb529ed` 之后到 `54932659`。部署回执按代码版本归属，实际执行时间另列。未合入的验收不计入本期。

## 已经走到哪一步

| 用户动作 | 本期证据 | 仍缺什么 |
| --- | --- | --- |
| 买家从无表单页面发起询盘 | [#1114](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/1114) 按[当前语种及联系页实际路由](https://github.com/zscnyirui-code/saas-waimao-zhanqun/blob/549326590a8ba16d6fab00d7d07bfc9946910d56/apps/renderer/src/compiler.ts#L1604-L1615)生成表单链接。[双语用例](https://github.com/zscnyirui-code/saas-waimao-zhanqun/blob/549326590a8ba16d6fab00d7d07bfc9946910d56/apps/storefront-worker/tests/c1-header-inquiry-target.test.ts#L195-L224)把联系页改到 `/project-desk`，全量编译后经 Worker 逐页核对目标语言、唯一锚点和表单。 | 这只验证站内跳转。截点后在 `54932659` 的本地合成复核中，增量编译仍可留下旧链接，并非线上观测。普通联系表单与三步询盘页是两个入口；前者的受理提示另见 [#1105](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/1105) 登记。 |
| 买家在三步页确认已提交 | [#1049](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/1049) [核验回执](https://github.com/zscnyirui-code/saas-waimao-zhanqun/blob/549326590a8ba16d6fab00d7d07bfc9946910d56/apps/renderer/src/buyer-inquiry-flow.ts#L290-L303)：首次为 201 且未去重，重放为 200 且已去重，两者均需有效编号。缺编号则[保留未确认状态](https://github.com/zscnyirui-code/saas-waimao-zhanqun/blob/549326590a8ba16d6fab00d7d07bfc9946910d56/apps/renderer/src/buyer-inquiry-flow.ts#L364-L380)。 | [Worker](https://github.com/zscnyirui-code/saas-waimao-zhanqun/blob/549326590a8ba16d6fab00d7d07bfc9946910d56/apps/storefront-worker/src/api.ts#L205-L235)能返回这组字段，但调用的是[进程内 CRM](https://github.com/zscnyirui-code/saas-waimao-zhanqun/blob/549326590a8ba16d6fab00d7d07bfc9946910d56/packages/crm-inquiries/src/store.ts#L61-L81)。该编号不能单独证明记录经得起重启。 |
| 销售核对买家公司和数量 | [#1121](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/1121) 在[本地集群用例](https://github.com/zscnyirui-code/saas-waimao-zhanqun/blob/549326590a8ba16d6fab00d7d07bfc9946910d56/packages/local-server/tests/d1-buyer-company-crm.test.ts#L167-L211)按询盘编号核对买家明填的公司名；[#1124](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/1124) 的[摘要处理](https://github.com/zscnyirui-code/saas-waimao-zhanqun/blob/549326590a8ba16d6fab00d7d07bfc9946910d56/packages/crm-inquiries/src/reply-assistant-impl.ts#L66-L78)在已测分组格式下保留完整数量和原单位。 | 截点外的 [#1162](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/1162) 仅登记后续修复。相同源码的本地合成对照中，无单独明填量时，`请报价1,200件` 的摘要可能只剩 `200`，原文不变。尚未证明销售已从数据库读到这笔询盘。 |

**持久收件为何不能靠拼接两份结果来确认？** 上期 [#991](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/991) 的[写入接口](https://github.com/zscnyirui-code/saas-waimao-zhanqun/blob/549326590a8ba16d6fab00d7d07bfc9946910d56/packages/db-repositories/src/public-inquiry-intake.ts#L118-L129)接收上游核实的归属，[首次和重复提交](https://github.com/zscnyirui-code/saas-waimao-zhanqun/blob/549326590a8ba16d6fab00d7d07bfc9946910d56/packages/db-repositories/src/public-inquiry-intake.ts#L166-L214)都返回 `{ accepted: true }`。本截点在应用及包的业务源码中，`acceptPublicInquiryInDb` 仍只有定义和导出。直接把这份结果交给三步页，页面不会显示已确认。[#1120](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/1120) 归并的是验收要求（事件 5995），不是接线实现。保留仅写接口，不用临时编号冒充持久回执。

[店主收件箱](https://github.com/zscnyirui-code/saas-waimao-zhanqun/blob/549326590a8ba16d6fab00d7d07bfc9946910d56/packages/db-repositories/src/inquiry-member-inbox.ts#L15-L38)可读编号、状态、渠道和时间，[销售读原文](https://github.com/zscnyirui-code/saas-waimao-zhanqun/blob/549326590a8ba16d6fab00d7d07bfc9946910d56/apps/admin/src/app/inquiries/message-action.ts#L12-L21)是另一个动作。**本期之外**，[#1163](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/1163) 提交的隔离验收以合成店主和预置站点为起点，两次受理及逆序原键重试对应收件箱 0 → 1 → 2 → 2 → 2。它未进入本截点，且未从买家页经 Worker 开始，也未验证分配、原文或回复。

## 先确认销售和买家看到的是同一版

- **测试服有精确回执。** [12:07:58 UTC 的部署作业](https://github.com/zscnyirui-code/saas-waimao-zhanqun/actions/runs/49282458793/job/151628549475)检出并部署 `549326590a8ba16d6fab00d7d07bfc9946910d56`，迁移至 1013，无待应用项；后台 200、数据库正常、代理匿名访问 401。该提交包含 [#1114](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/1114)、[#1150](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/1150) 商户工单及首条消息事务、[#1151](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/1151) 自定义属性仓储。它证明了后台版本与健康，不证明买家站重新发布，也不是预发或生产业务验收。
- **商户发布已有可对照的样本。** [#1077](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/1077) 的[隔离用例](https://github.com/zscnyirui-code/saas-waimao-zhanqun/blob/549326590a8ba16d6fab00d7d07bfc9946910d56/apps/admin/tests/c6-merchant-publish-pg.test.ts#L410-L437)从已保存草稿显式发布，核对数据库版本、路由、目录、详情与搜索。[#1137](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/1137) 将商户编辑的页面和生成的目录页分开保存，[第二版用例](https://github.com/zscnyirui-code/saas-waimao-zhanqun/blob/549326590a8ba16d6fab00d7d07bfc9946910d56/apps/admin/tests/fix-c6-publish-spec-pages.test.ts#L153-L175)检查英文首页、商品事实引用和买家详情。两项测试均显式提供了发布目标（[第一处](https://github.com/zscnyirui-code/saas-waimao-zhanqun/blob/549326590a8ba16d6fab00d7d07bfc9946910d56/apps/admin/tests/c6-merchant-publish-pg.test.ts#L191-L198)、[第二处](https://github.com/zscnyirui-code/saas-waimao-zhanqun/blob/549326590a8ba16d6fab00d7d07bfc9946910d56/apps/admin/tests/fix-c6-publish-spec-pages.test.ts#L59-L65)）；不能由此推断常规启动已配置该目标。
- **数据库已切版与静态文件可读还需对齐。** [后台](https://github.com/zscnyirui-code/saas-waimao-zhanqun/blob/549326590a8ba16d6fab00d7d07bfc9946910d56/apps/admin/src/server/editor-publish.ts#L188-L220)先调用数据库发布，[迁移 1013](https://github.com/zscnyirui-code/saas-waimao-zhanqun/blob/549326590a8ba16d6fab00d7d07bfc9946910d56/packages/db/migrations/1013_c6_publish_fact_expiry_utc.sql#L94-L106)切换当前版本和路由，之后才在配置了目标时编译上传。[成功回执](https://github.com/zscnyirui-code/saas-waimao-zhanqun/blob/549326590a8ba16d6fab00d7d07bfc9946910d56/apps/admin/src/server/editor-publish.ts#L233-L242)沿用数据库的 `editor-随机值` 目录；[对象写入](https://github.com/zscnyirui-code/saas-waimao-zhanqun/blob/549326590a8ba16d6fab00d7d07bfc9946910d56/packages/site-engine/src/edge-serving.ts#L143-L156)按发布编号分目录。[#1122](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/1122) 已把普通冷启动与上传中断的验收要求追加到原任务（事件 5998），并非已复现线上故障。
- **表单配置也要跟着版本走。** [#1116](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/1116) 在[本地发布器](https://github.com/zscnyirui-code/saas-waimao-zhanqun/blob/549326590a8ba16d6fab00d7d07bfc9946910d56/packages/local-server/src/site-publisher.ts#L521-L540)把询盘设置传入编译器；[商户后台的编译参数](https://github.com/zscnyirui-code/saas-waimao-zhanqun/blob/549326590a8ba16d6fab00d7d07bfc9946910d56/apps/admin/src/server/merchant-site-compile.ts#L808-L822)未传同一配置。不能仅凭本地双语预览，认定后台重启后必填数量及两语文案仍已生效。

## 下一次验收只追一笔合成询盘

1. **商户端。** 在隔离环境用正常启动入口，保存一件有明确型号、数量单位的商品和两语表单，确认事实后显式发布 V1。重开后台，核对发布编号、质检、数据库、边缘路由、回执目录里的实际文件与买家目录、详情、搜索。按 [#1122](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/1122) 的约定另验 V2 上传中断时各方仍读 V1，重试成功后才一致读 V2。
2. **买家端。** 在这套版本上，先核对两语表单。经同源三步页提交一笔带公司名、型号和分组数量的合成询盘，使用原键原文重试。按 [#1022](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/1022) 核实站点与版本，再按 [#1120](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/1120) 核对不含个人信息且可由授权商户对应的回执。不能确认时保留输入，不提示已登记。
3. **商户收件与回复。** 换进程重开店主收件箱，确认只新增一条。让接单销售重新登录读回同一条原文，核对公司、型号、数量和单位，最后关联同一询盘的回复草稿与沙盒回执。沙盒回执不等同于邮件送达。

## 数字怎么核对

第一父链逐提交与其第一父提交比较：**125 笔 = 87 个 PR + 38 次台账归并**。每个 PR 只按主要改动计一次；[#1047](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/1047)、[#1123](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/1123) 是此前区间的报告，不计为新功能。

| 类型 | 数量 | PR 编号 |
| --- | ---: | --- |
| 产品代码 | 23 | 1028、1042、1046、1049、1059、1077、1088、1095、1109、1114、1116、1117、1118、1119、1121、1124、1136、1137、1144、1146、1149、1150、1151 |
| 独立验收 | 23 | 1045、1050、1051、1053、1054、1057、1063、1064、1065、1068、1069、1070、1071、1072、1083、1085、1089、1096、1097、1098、1099、1100、1104 |
| 工程流程 | 2 | 1093、1094 |
| 仅登记或补验收要求 | 37 | 1041、1043、1044、1048、1052、1055、1056、1058、1060、1061、1062、1066、1067、1074、1075、1076、1078、1081、1082、1084、1086、1087、1090、1091、1092、1101、1102、1103、1105、1106、1107、1108、1112、1113、1115、1120、1122 |
| 上期报告 | 2 | 1047、1123 |

- 每份新锁分别核对合入提交和截点。49 份清单对应 49 个测试文件，SHA-256 全相符，其中 #1144 两份。未据此推断用例全部通过。
- 87 份新增分片与上期 #1039、#1040 两份全部归并。另有 #1093 清理更早的 #1009 隔离记录，未当成又一次表单实现。
- 逐批比对事件 5814–6011：102 个新增任务（本期 99、上期带入 3），95 条笔记（本期 92、上期带入 2、#1055 状态附注 1），另有 1 次状态变化，共 198 条。任务总数 1068 → 1170。另逐条核对了 86 条变更日志。
- [三项历史基准](agents/dot-fleet-briefs.md)对应 `e414f4a2`：前台 57.5%、后台 39%、上线工程 48.8%。缺少原始逐项权重及同版业务证据，现值未核定，不用 PR 数量替代评分。B-017 仍为 open。

本次仅核对主线、锁定用例、分片归并及现有作业回执，未重跑业务、触发部署、操作主机、提交真实询盘或外发。
