# 上线差距复盘 · 2026-12-13

截至 [主线 90be5d43](https://github.com/zscnyirui-code/saas-waimao-zhanqun/commit/90be5d4351d3bb613cb6786949ce7089f45c8c40)（03:11:51 UTC），最近可识别的 **20 个 PR 中，9 个改变了业务或运行源码**。买家询盘已有从入库到销售收件箱的独立数据库测试；这批证据还不能证明测试服上能从买家页面提交、由商户回复并收到回执。优先核实运行版本，再在同一版本上验收两条业务链。

## 三条优先路径

| 路径 | 主线已有什么 | 下一份能改变判断的证据 |
| --- | --- | --- |
| ① 测试服与预发 | #363 隔离单站首页异常，保留其余巡检样本。#365 给出[部署回执的判据和对照](LAUNCH-GAP-AUTOMERGE-DEPLOY-RECEIPT.md)。巡检单测、合并绿灯和台账归并都不是部署证明。 | 对同一目标 SHA 核对实际同步、迁移版本、构建、重启、健康检查及服务器版本标记；若是后续版本，另证目标为其祖先。测试服和预发各自留证。 |
| ② 商户开通到买家目录 | #359 展示待同步页面。#355 验收失败通知按父记录计数；#373 在合成会话和 PGlite 下直调三个路由，覆盖提醒时限、静默偏好及跨租户权限，不证明定时触达。 | 同一部署 SHA 下，用合成商户注册、开通、建商品并写入事实账本，预览、发布后从买家端读回对应版本的目录和搜索结果。留测试服 PostgreSQL 记录和另一租户读写被拒的对照。 |
| ③ 买家询盘到商户回复 | #352 提供成员收件箱读取；#371 用 PGlite 覆盖询盘幂等入库、轮流分配、销售可见性及租户隔离。#369 创建回复模板，不是发信回执；#370 校验报价行，不证明付款。 | 从渲染出的买家页重复提交同一合成询盘，核对测试服仅一条记录、正确受理人及未授权者不可见；关联商户授权回复、沙盒收件箱和买家回执。保留部署 SHA、脱敏关联编号和结果，不把沙盒当真实送达。 |

## 20 个 PR 按主线实际变化归类

每个 PR 只计一次，随源码附带的锁测和分片不另计。下列顺序按类别分组，不按编号推断合入次序。

| 主变化 | 数量 | PR 与落地内容 |
| --- | ---: | --- |
| 业务或运行源码 | 9 | [#352](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/352) 成员收件箱、[#357](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/357) 按钮按下态、[#288](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/288) 静默时段写入、[#359](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/359) 待同步页面、[#362](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/362) 流量来源、[#363](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/363) 巡检隔离、[#367](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/367) 商机编辑基线、[#369](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/369) 回复模板创建、[#370](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/370) 报价行边界 |
| 工程工具与流程 | 4 | [#321](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/321) 单项登记、[#349](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/349) 分片和自动合并、[#351](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/351) PR 自愈、[#366](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/366) 领取核对与超时处理 |
| 独立验收 | 3 | [#355](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/355) 通知计数、[#373](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/373) 偏好组合、[#371](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/371) 询盘分配到收件箱。截点的 3 份测试文件 SHA-256 均与对应锁一致；不是本次重跑测试。 |
| 部署取证 | 1 | [#365](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/365) 核对部署证据，未改部署实现 |
| 仅登记 | 2 | [#348](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/348) 后台启动档位、[#353](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/353) 领取续期可观测性 |
| 无净变化 | 1 | [#286](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/286) PR 列出相册清理等 3 项文件，但合并提交 `105b18cc` 与首父 `18b7a32e` 的树同为 `e1239c3b`，不重复计算源码。 |

## 复核范围与评分

按提交标题取截点最近 20 个带 PR 编号的第一父链条目，排除另行归并台账的提交。用 `git diff --name-status <提交>^1 <提交>` 核对净变化。此次浅克隆止于 #321，该笔改查 [GitHub 提交的 9 项文件](https://github.com/zscnyirui-code/saas-waimao-zhanqun/commit/5e17996b3c7dff22ef5a203b68f7f3534465bb9c)，不把浅克隆边界当首次建仓。

```sh
git log --first-parent --format='%H %s' 90be5d4351d3bb613cb6786949ce7089f45c8c40 |
  grep -E '^[0-9a-f]+ (Merge pull request #[0-9]+ |.*\(#[0-9]+\)$)' | head -20
```

[祖先关系](https://github.com/zscnyirui-code/saas-waimao-zhanqun/compare/e414f4a2...90be5d43)只证明原快照在此前，**20 不是自原快照以来的 PR 总数**。[原盘点摘要](agents/dot-fleet-briefs.md)的前台 57.5%、后台 39%、上线工程 48.8% 仅对应 `e414f4a2`。本次未取得原始逐项评分表和权重，不能按 0/25/50/75/100 档重算，三项现值均未核定。PR 数、测试数、功能点数量不代替加权评分。
