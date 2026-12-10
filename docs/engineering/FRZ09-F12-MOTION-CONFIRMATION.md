# F12 保存按钮等待与减动效对照

关联 [PR #11](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/11) 和 [设计索引 #134](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/134)。

[保存回执对照原型](https://www.figma.com/proto/7mr9fvY1SlHWP3QUu2ndvK/FRZ-09?node-id=1925-153931&starting-point-node-id=1925%3A153931) 可从原 Motion handoff `237:130517` 或原 Playground `128:492` 打开。两栏独立，提交→等待→模拟成功／失败；等待没有再次提交，失败重试同一个 DRAFT-0246，成功保留到显式重置。沿用 Focus／Loading／Disabled master `77:5019/5025/5022`，全部文字有原角色绑定。

5 条常规原型转换为原 150ms Ease-out，5 条减少动效为 INSTANT，零定时器。已验证原生动作回读并目检对照、等待、失败、成功四张图。旧 Playground 的视觉定时样例保留但明确不是服务真实回执。正式系统偏好接入、屏幕阅读器、保存幂等性另验，不以 Figma 实际计时当代码验收。
