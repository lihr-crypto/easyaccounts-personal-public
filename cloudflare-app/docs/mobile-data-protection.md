# 手机端输入与账本保护

本次功能通过功能分支与 PR 交付。测试只使用独立生成的数据，合并前没有在正式账本执行导入、恢复或测试记账。

## 输入保护

月度预算、年度方案、单项目额度和手工草稿会比较编辑前后的实际内容。未改动时直接离开；改动后返回或切换周期，可以继续编辑或明确放弃。保存请求未完成时阻止离开。浏览器刷新/关闭使用 `beforeunload` 尽力提醒；iOS 强制结束应用不保证触发此事件。

这不是自动入账或服务器自动保存。明确放弃后不会重新恢复旧输入。

## 手机 JSON 备份

“我的 → 账本备份”可下载当前 JSON。选择文件后先做只读预览，展示新旧记录数量与净资产；恢复前必须先发起匹配当前快照的备份下载，并勾选及再次确认。实际文件保存位置由浏览器/系统决定。

- 文件标识 `easyaccounts-personal`、当前版本 `2`（带成员标识；未绑定个人账本仍可读取旧版 `1`）、币种 `JPY`；文件上限 10 MiB、总记录上限 50,000。超出手机恢复容量时明确拒绝，不做部分恢复。
- 白名单包括 accounts、actions、categories、category_preferences、category_creation_requests、category_budget_policies、drafts、flows、budgets、annual_budgets、tags、templates、asset_snapshots，以及 family_categories、family_category_aliases、family_funding、family_plan_state。
- 不导出/恢复 users、sessions、household_users、household_sessions、household_ledger、login_limits、ledger_profile、数据库 migration 历史、内部断言和恢复请求回执。文件包含个人财务数据，应妥善保存在个人设备。
- 历史已删除流水、归档分类、金额、预算、备注、分类周期和资产快照按原状态保留；文件中已删除的流水保持删除状态。恢复旧快照会回到那个时点，快照之后的变化由恢复前下载的当前备份保留。历史转账仅作为已有数据恢复，不提供新建转账入口。
- 仅接受此应用生成的完整版本化 JSON，不导入任意 SQL，也不导入未知表或列。旧桌面 SQL 接口没有因此被启用为当前手机入口。

### 接口

- `GET /api/backups/export`：只读导出及当前快照摘要。
- `POST /api/backups/preview`：只读检查文件版本、结构、编号、类型、引用和预算内容，返回差异预览及当前快照摘要。
- `POST /api/backups/restore`：显式 `confirmed: true`、文件摘要、预览时快照摘要及稳定请求编号全部通过后才执行。

预览后账本改变返回 409，文件保留供重新预览；不会自动重试。相同恢复请求成功后再次发送只返回已处理，不覆盖恢复后新增的流水。新文件必须使用新请求编号。

恢复的快照断言、历史验证触发器暂时停用、数据替换、原余额重置、原资产历史恢复和触发器重建都在同一个 D1 batch 内。任意一步失败，整批回滚。并发的变更会被事务内逐行/数量断言拦截，而不只依赖事务外的摘要检查。有关 batch 的事务保证见 [Cloudflare D1 API](https://developers.cloudflare.com/d1/worker-api/d1-database/#batch)。

导出采用一个只读 batch。恢复的写入 batch 使用最多 64 条语句的本地容量边界；D1 的一个 batch 按一次 Worker 查询调用计数，不能把语句数量等同于免费额度查询次数；JSON 绑定按不超过 1.5 MB 分块，避免超过单值与绑定参数限制。实现边界参照 [D1 限制](https://developers.cloudflare.com/d1/platform/limits/)，超出本应用容量的文件会在预览阶段拒绝。

### Migration

`0007.sql` 新增内部 `backup_restore_requests` 回执与事务断言表，不存储备份正文或凭据，不改变已有财务表或触发器。未来获准部署时须先做新的完整备份，再应用 migration，然后发布程序。回退程序不需要删除此内部表，也不得用旧备份覆盖当前正常记账数据。

## 手工草稿

草稿仍需人工核对后显式确认。界面只提供收入/支出、完整分类卡片、整日元金额、公历日期和备注，使用与快速记账相同的默认账户规则。稳定请求编号派生自草稿编号，网络不确定或并发确认不会重复入账。

旧入口已经保存的草稿拒绝再次新增；已有转账/非日元草稿保留原内容，不自动改写成普通日元支出。无法保存时保留表单。此功能不代表截图 OCR 或手机快捷指令已完成适配。
