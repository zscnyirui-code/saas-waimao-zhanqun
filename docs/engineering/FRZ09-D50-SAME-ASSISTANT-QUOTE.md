# D50 助手报价同单预览与确认边界

关联 [PR #11](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/11) 和[交接索引 #134](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/134)。

原 D50 `60:5324` 上的 PI-2026-0044 草稿按钮 `60:5410` 原点击实际打开另一份 Q-2026-0142。原实例、原交互 ID `237:35521` 和原 hover/press 均保留，现在接 [原同单草稿](https://www.figma.com/design/7mr9fvY1SlHWP3QUu2ndvK?node-id=2049-100275)。不同单据 `11:1849` 未改动。

Chrome 从原入口实点：同单草稿，核对 `2049:100461`、取消回原单；无权只读 `2049:100825` 回原单；模拟要继续时发现缺少买家／明细／收件人，阻断 `2049:100643`，再回同份草稿及原助手。4 张截图、8 个新交互和原入口回读，原 Noto Sans SC／原组件未脱离。没有用别单的金额、客户或收件人填空。没有真实审批、发送、业务数据和生产权限验证；不是整个 H7 已交付。
