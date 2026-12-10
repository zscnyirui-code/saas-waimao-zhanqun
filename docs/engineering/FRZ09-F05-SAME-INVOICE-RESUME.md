# F05 手机重开时保持同一订金的支付状态

关联 [PR #11](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/11) 及 [证据索引 #134](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/134)。

## 证据和边界

ACME 同一 PI-DEMO-0118 v2 的 USD 30,366 订金。[原 390px 水单入口](https://www.figma.com/proto/7mr9fvY1SlHWP3QUu2ndvK/FRZ-09?node-id=237-124853&starting-point-node-id=237%3A124853&scaling=scale-down) 从 `237:124915` 银行待核或 `237:125238` 托管待确认回同一 PI 时，仅查看该笔进度，不重新提示付款。模拟确认后才显示 DEMO-RCT-0118；本机 Chrome 按浏览器 Back 回旧节点也显示已收，不再出现付款或水单重传。USD 70,854 尾款仍未到期。原生回读 11 条状态及防重动作与 4 个状态入口；旧历史页用原到账内容层 `1933:183344/1933:183366` 更新。仅同会话的一个模拟记录；未改 P01–P06 或其他品牌，未连接真实支付或测试跨会话幂等。

只交接设计证据，不改业务代码，不合并、不部署。此提交不表示整套设计验收。
