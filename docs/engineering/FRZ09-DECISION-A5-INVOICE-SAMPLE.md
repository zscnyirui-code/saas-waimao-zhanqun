# 需人工确认：真实发票样本、字段及开具口径（FRZ-09 / A5-19）

- 汇总：[PR #11](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/11) 和 [设计索引 #134](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/134)。
- 项目规格 [A5-19](https://github.com/zscnyirui-code/saas-waimao-zhanqun/blob/02a38ec92bfde3fc524576a7ef3b4d0182b26895/docs/spec/modules/A5-%E9%92%B1%E5%8C%85%E4%B8%8E%E6%8C%89%E9%87%8F%E8%AE%A1%E8%B4%B9.md) 将税率与开票口径留给线下配置确认。原 D30 的三笔已开具记录没有对应附件，保持“暂无附件”。[同号样票](https://www.figma.com/design/7mr9fvY1SlHWP3QUu2ndvK?node-id=1925-152372) 为明确虚构的演练，可用于做交互和错配保护，不能推定真实票样、票种或税率。
- **需要决定**：是否由有权的开票主体／财务人员提供一张获准使用、已脱敏的真实格式样本，以及正式允许展示的字段、开具主体与配置口径；或确认本期只交付演练和无件提示，真实附件预览留待下批。
- **建议**：用访问受限的已有位置提供脱敏样本或批准的字段清单；在这里记录通过／暂缓及参考链接，不上传包含个人信息、税号或银行凭据的完整票据。未拿到确认前保持历史条目禁用，不伪造数据、不创建真实发票。
- **确认后验收**：只在匹配同一账单号、票号、币种、金额和授权身份时预览；错配与无附件继续拦截，不泄露其他记录。正式字段与配置由财务签核。其余 FRZ-09 设计并行继续，不等待此决定。
