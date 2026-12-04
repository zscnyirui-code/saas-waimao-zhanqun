# ADM-MKT 截图与 Figma 对照

本机预览库（PGlite，`APP_PROFILE=local ADMIN_DB=pglite`），视口 1440×900 与 390×844，zh-CN。

| 页面 | Figma Frame | 浏览器截图 | 对照结果 |
|---|---|---|---|
| /marketing/accounts | D12 `8:1398` | mkt-accounts-desktop/mobile.png | 平台卡片、状态胶囊、令牌到期、断开一致；“管理”换成 TikTok 发布方式与暂停恢复（规格 F1、F3-09），连接新账号按钮换成说明（OAuth 需所有者批准） |
| /marketing/plans | D13 `9:1035` | mkt-plans-desktop/mobile.png | 四周七列日历、平台筛选、状态胶囊一致；“重新生成下周 / 新增内容”未接（要调模型，另行任务），下方加计划设定 |
| /marketing/posts | D14 `9:1255` | mkt-posts-desktop/mobile.png、mkt-drawer-*.png | 状态签带数量、三列帖子卡、闸门结果、确认发布 / 修改 / 取消一致；加平台筛选与详情抽屉 |
| /marketing/grants | D15 `9:1468` | mkt-grants-desktop/mobile.png | 一键停止、自主等级四卡、已签署授权表一致；自主等级按动作分两组（社媒、TikTok），加签署新授权表单 |

四页在 390 宽下都没有横向滚动（document.scrollWidth = 390）；页面错误 0。未在真库验证。
