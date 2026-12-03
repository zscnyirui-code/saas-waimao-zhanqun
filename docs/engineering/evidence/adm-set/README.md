# ADM-SET 截图与 Figma 对照

本机预览库（PGlite，`APP_PROFILE=local ADMIN_DB=pglite`），视口 1440×900 与 390×844，zh-CN。演示数据经真实仓库函数造：六位成员（财务停用、编辑单独授权“发布”）、一张待接受邀请、一条平台员工代入申请、两条分配规则、个人免打扰 22:00～08:00。

| 页面 | Figma Frame | 浏览器截图 | 对照结果 |
|---|---|---|---|
| /settings/members | D18 `10:1580`（figma-d18.png） | settings-members-desktop/mobile.png | 左侧设置导航、“成员（n / 10）”、成员行（姓名、邮箱、角色胶囊、操作）、角色权限一览（✓ / ○ / 可授权）一致；“两步验证”“最近登录”两列不显示（数据不对应用角色开放），换成状态与加入时间；加邀请、单独授权、所有权转让、支持人员代入 |
| /settings/inquiries | D18 衍生 | settings-inquiries-desktop/mobile.png | 处理规则表单、“业务只看分配给自己的询盘”、自动分配规则 |
| /settings/notifications | D28 `27:2080`（figma-d28.png） | settings-notifications-desktop/mobile.png | 事件与渠道表、免打扰开始 / 结束 / 时区一致；事件按 A6-03 事件目录分组，渠道按 R1 只开放网页推送与邮件（WhatsApp、Telegram、微信列“即将开放”），加“并入每日摘要”和租户默认卡片 |

D27「公司资料」`26:2329` 不在本任务，导航里标“即将开放”。三页在 390 宽下都没有横向滚动（document.scrollWidth = 390；角色权限表在卡片内横向滚动）；页面错误 0。未在真库验证。
