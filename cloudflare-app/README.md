# EasyAccounts Cloudflare 适配

这是 Cloudflare Workers + D1 的个人账本适配源码。正式入口、账号标识、D1 标识、备份和部署回执不在仓库中。

`web/` 基于 EasyAccountsOpenSource 的 Vue 移动/桌面源码改造，上游固定版本见 `../docs/upstream-lock.md`。当前适配包含移动端导航、预算、流水、分类、资产和设置页面；未适配的原版接口返回明确错误。

## 本地检查

需要 Node 24+：

```bash
npm ci
npm --prefix web ci
npm run check
```

本地 QA 使用独立、可丢弃的 Miniflare/D1 数据。不要把真实账本、正式 D1 或个人备份用于本地 QA。远程验收脚本保留在 `scripts/` 供人工审阅，但本副本不会自动连接 Cloudflare。

## 私有部署配置

复制模板后再填写私有值：

```bash
cp wrangler.example.jsonc wrangler.jsonc
```

需要填写 Cloudflare account、D1 database 和私有部署参数。真实账本入口在文档中使用 `YOUR_LEDGER_URL` 表示。提交前必须确认 `wrangler.jsonc` 未进入 Git；它已列入根 `.gitignore`。

当前部署可使用 `AUTH_MODE=none`，这意味着持有入口的人可以读取和修改账本。不要把个人免登录实例当作公共演示环境，也不要把正式部署命令放进无人审查的 CI。

迁移脚本需要本机私有备份作为输入，输出的 SQL、认证摘要和验证报告均不在本仓库。发布前应在仓库外完成备份，并由人工确认目标数据库。

## 许可证边界

Cloudflare 前端没有单独复制上游许可证文件；上游限制、第三方依赖和归属说明见根目录 `THIRD_PARTY.md`。不要将本目录单独发布为拥有独立上游授权的完整产品。
