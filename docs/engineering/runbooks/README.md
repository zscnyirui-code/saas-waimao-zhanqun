# 标准安全与稳定性事件响应操作手册（I6-11 Runbooks）

本目录收录平台生产运行必须具备的 **五份标准事件响应操作手册（Runbooks）**，严格对齐 [I6 可观测性、备份与安全工程](../../spec/modules/I6-可观测性-备份与安全工程.md) 与四级半夜叫人告警路由策略（`I6-03`）：

1. [01-站点大面积不可用应急手册](01-site-outage.md)（`P1_PAGE_IMMEDIATELY_24X7`）
2. [02-疑似数据泄露法定时限响应手册](02-data-breach.md)（`P1_PAGE_IMMEDIATELY_24X7`：马来西亚 72h / 新加坡 3 自然日 / 越南 72h）
3. [03-支付回调积压与结算异常应急手册](03-payment-anomaly.md)（`P1_PAGE_IMMEDIATELY_24X7`）
4. [04-社媒账号被封禁或大规模限流处置手册](04-social-account-ban.md)（`P2_BUSINESS_HOURS_QUEUE` / 全局熔断联动）
5. [05-模型供应商中断与路由切备手册](05-model-provider-outage.md)（自动切备 + 运营台动态摘除）
