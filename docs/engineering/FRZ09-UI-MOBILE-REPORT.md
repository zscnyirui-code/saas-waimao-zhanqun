# T02 / AF-55：手机买家站举报原型

任务：`FRZ09-UI-MOBILE-REPORT`，PR #11 的独立设计子项。本次交付为 BRIGHTWAY APPLIANCES 英文 390 × 844 Figma 原型，不是生产举报功能。

## 复现

从原手机 [Contact 页面](https://www.figma.com/proto/7mr9fvY1SlHWP3QUu2ndvK/FRZ-09?node-id=312-132390&starting-point-node-id=312%3A132390&scaling=scale-down) 的 **Report this website (demo)** 进入。示例始终指向当前店铺和型号 AF-55，不要求填写个人信息或上传文件。

| 当前位置 | 可操作项 | 实际目的地 |
| --- | --- | --- |
| Contact `312:132390` | Report this website (demo) · `2258:4399` | Report this website · `2258:4279` |
| Report this website | Cancel and return to Contact · `2258:4304` | 原 Contact · `312:132390` |
| Report this website | Review sample report · `2258:4315` | Review sample report · `2258:4318` |
| Review sample report | Cancel and return to Contact · `2258:4343` | 原 Contact · `312:132390` |
| Review sample report | Confirm demo · `2258:4354` | Nothing was sent · `2258:4357` |
| Nothing was sent | Return to Contact · `2258:4382` | 原 Contact · `312:132390` |

回执明确写明未向平台或供应商发送举报、未创建复核工单，结果为 **Not submitted**。只使用 Figma 原生即时导航；没有采集数据、提交询盘、发邮件、建单或触发其他系统。

## 原设计复用和验收（2026-12-11 UTC）

- 原手机联系页只增加一个局部按钮，未改桌面、共享页脚或组件母件。三个新页面复用该站原有手机阅读页外壳；9 个事实行沿用 `Buyer mobile / Evidence and value row`（`312:119951`），5 个操作按钮沿用 `Buyer mobile / Primary action`（`312:119954`）及现有主次样式。原页入口也使用既有次按钮实例。
- 回读 3 页的标题和两段说明，共 9 层：字体、字号、行高、字距、填充、填充变量及文字样式 ID 与原对应层一致。源层没有命名的 Inter 文字样式，不新建近似样式；举报文案不沿用条款正文内容变量。三个正文布局高度为 471 / 492 / 436 px，均在原 666 px 内容区内；操作区高度 44 或 46 px。
- 云端 Chrome 从原 Contact **实际点击三条完整路径**：起始页取消、复核页取消、确认并在未发送回执上返回。均回到原 Contact 节点，而非跳转首页或使用浏览器回退。
- Figma 原生回读：上表 **6/6** 条新导航目的地正确；原手机询盘预览、原无效邮箱演示及桌面举报入口的原导航 **3/3** 未变。后面三条只核对路由，未另称浏览器实点。

未修改前端或服务端代码，未测试真实后端、无障碍读屏、生产上报或多语言流程。
