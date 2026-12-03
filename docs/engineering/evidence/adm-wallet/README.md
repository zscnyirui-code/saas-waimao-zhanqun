# ADM-WALLET 截图与 Figma 对照

本机预览库（PGlite，`APP_PROFILE=local ADMIN_DB=pglite`），视口 1440×900 与 390×844，zh-CN。演示数据：价目表第 1 版、美元钱包、两笔已入账转账加一笔待入账、13 笔用量、三格预算、两张收据。

| 页面 | Figma Frame | 浏览器截图 | 对照结果 |
|---|---|---|---|
| /wallet | D17 `10:1362`（figma-d17.png） | wallet-overview-desktop/mobile.png | 四张统计卡（余额与可用天数、本月已用与总预算、低余额提醒、发票数）、用量构成条形、流水表与右上“预算 / 充值”一致；流水加类型筛选，手机端改卡片；小额扣费显示到 6 位小数 |
| /wallet/topup | D17 衍生 | wallet-topup-desktop/mobile.png | 转账说明与可复制附言码、申报表单、充值记录、退款（可退金额与“补偿不可退”）、钱包设置；在线充值通道未开，页面只作说明 |
| /wallet/usage | D17 衍生 | wallet-usage-desktop/mobile.png | 月份切换、四项汇总、按功能排行、预算七格（进度条与编辑）、明细筛选与分页、导出 CSV（同源 POST） |
| /wallet/invoices | D30 `27:2461`（figma-d30.png） | wallet-invoices-desktop/mobile.png | 发票与收据列表一致；D30 的“套餐与月费”按方案 A5-01（无套餐）换成价目表：版本、加价率、原价与商户价、第三方按次费用、下一版预告；手机端价目改卡片 |

四页在 390 宽下都没有横向滚动（document.scrollWidth = 390）；页面错误 0。未在真库验证。
