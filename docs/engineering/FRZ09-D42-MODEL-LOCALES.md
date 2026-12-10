# FRZ-09 D42 模型任务：英文和 390px 设计证据

关联 [PR #11](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/11) 和 [设计工作队列 #134](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/134)。

## 新增范围

- 英文桌面 37 张、中英文 390px 各 37 张，加 1 个旧中文桌面缺少的资格拦截态，共 112 个状态。七类任务均有查看、核对变更、保存回执、资格拒绝和预算停止；独立设置不批量串改。已用原字段、排版样式、按钮组件二次校验。
- 原模型入口 `1208:182840` 的原 [英文桌面](https://www.figma.com/design/7mr9fvY1SlHWP3QUu2ndvK?node-id=1925-96637)、[中文 390px](https://www.figma.com/design/7mr9fvY1SlHWP3QUu2ndvK?node-id=1925-97141) 控件可用。原另外 5 项操作不改。 [英文 390px](https://www.figma.com/design/7mr9fvY1SlHWP3QUu2ndvK?node-id=1925-96890) 也可从英文桌面切换。
- 独立回读 465 条新内部点击，其中 112 个语言切换、112 个视口切换。112 帧内容目检代表样例及几何检测，0 个未绑定文字样式，0 个整体超出画板。

## Chrome 代表路线

原中文 HOME → 英文桌面 → 英文 390px → 七类任务列表 → [建站与写作](https://www.figma.com/design/7mr9fvY1SlHWP3QUu2ndvK?node-id=1925-96973) → 核对主备变更 → 模拟保存 → [预算停止](https://www.figma.com/design/7mr9fvY1SlHWP3QUu2ndvK?node-id=1925-97079) → 改中文同任务 → 旧中文桌面同任务。仍显示同一个预算停止原因和原主备配置，不发出模型调用，回到相同记录。已补回原中文桌面 37 个状态／分类的 74 条反向原生动作；HOME、原新增 BLOCK.site 不重复。旧分类 T1/T2 返回对应语种和尺寸的任务列表，并在按钮上写明。Chrome 从原中文桌面同一预算拦截页实点返回英文桌面、再返回中文和中文手机，主备和停止原因一致；整套并非逐帧浏览器验收。

范围只涵盖七类任务和同任务的资格/预算原型。不把同意版本、供应商价目或请求权利画板自称全端化；Figma 不证明真实预算/模型调用/权限的服务端执行。
