# D30 发票交接：同号预览与错配拦截

关联 [PR #11](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/11) 及 [设计索引 #134](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/134)。

原 D30 `27:2461` 添加独立虚构账单 DEMO-BILL-0601（CNY 36.00），原款 44px 按钮 `1925:152823` 到同号记录→[DEMO-INV-0601 样票](https://www.figma.com/design/7mr9fvY1SlHWP3QUu2ndvK?node-id=1925-152372)（12×3.00=36.00）→错配阻断 `1925:152428`→安全重试或返回。错配不显示其他票面或记录。三条历史 `27:2598/2630/2646` 均保持禁用及无点击；原申请 `27:2614→165:74959` 不变。

12 张中英桌面／390px 画板，48 个状态内点击和 1 个原入口读回，原 hover/press 保留，全部原文字绑定。[390px 英文样票](https://www.figma.com/design/7mr9fvY1SlHWP3QUu2ndvK?node-id=1925-152706) 末列表头裁切已修复、316px 内表复看。未开、发、下载真实发票。实际开票主体确认、可用脱敏样本与法定／配置字段及税率不由原型推定；财务确认另列，不拦其他设计。
