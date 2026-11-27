# EasyAccounts personal workspace

这是从本机试用目录整理出的脱敏源码副本，作为公开快照发布。仓库只保存源码、迁移脚本、示例配置和本地验证入口，不保存个人账目、备份、登录凭据、快捷指令私有链接或 Cloudflare 私有配置。

## 当前版本：Cloudflare Workers + D1

当前维护入口位于 `cloudflare-app/`：

- Worker 源码在 `cloudflare-app/src/`，D1 migration 在 `cloudflare-app/migrations/`。
- 前端 `cloudflare-app/web/` 是对第三方上游（`QingHeYang/EasyAccountsOpenSource`，无许可证）的二次开发，**未随公开仓库发布**。Worker 的 `assets.directory` 需要你自己提供前端构建产物。
- `cloudflare-app/wrangler.example.jsonc` 是模板。部署前复制为 `cloudflare-app/wrangler.jsonc`，再在本机或私有 CI 中填写 Cloudflare account、D1 database 和其他私有配置。真实入口使用 `YOUR_LEDGER_URL` 表示，不写入仓库。
- 当前部署保持 `AUTH_MODE=none` 时，持有入口的人可以读写同一本账本。部署配置必须只放在私有环境，不能把免登录个人实例当作公共演示站。

本副本不包含任何正式云端验收报告或个人数据库快照。需要重新验证时，只能使用独立生成的 QA 数据和本地测试入口。

主屏幕与浏览器图标以 `cloudflare-app/web/public/icon.svg` 为母版，保留移动网页的炭灰底与浅蓝操作色；本子采用浅米白封面和深绿色金额符号，兼顾主屏幕小尺寸辨识度。修改后执行 `npm --prefix cloudflare-app/web run icons` 生成 PNG 和 ICO；图标发布后，已有 iPhone 主屏幕入口需重新添加才能核验新外观。

本地检查：

```bash
cd cloudflare-app
npm ci
npm --prefix web ci
npm run check
```

需要部署时，先由人工确认私有配置、备份和目标环境，再执行 Wrangler 命令。此仓库不包含部署凭据，也不自动访问云端。

## 本地保留版本：bridge + Docker

本地 Mac 试用仍由以下源码组成：

- `bridge/`：截图记账、历史截图草稿、确认流程和快捷指令下载页。
- `backend-extension/`：EasyAccounts Server 的个人 Java/XML 扩展。
- `compose.yaml`、`nginx.conf`：本地 MySQL、扩展 Server、bridge 和 Web 入口。
- `scripts/`：初始化、备份、QA 和本地运行脚本。

本地启动需要由用户在本机创建 `.env`，模板见根目录 `.env.example`。不要把真实账本目录、密码或手机连接码写进 Git。

## 历史迁移代码

`cloud/` 是停止作为当前部署方案的全栈迁移准备代码，仅保留源码和本地单元测试。迁移包、运行时目录、SQL 和备份均不在本仓库。

## 上游和许可证

固定上游 commit、源码版本边界和许可证说明见：

- `docs/upstream-lock.md`
- `THIRD_PARTY.md`
- `bridge/third-party/LICENSE`

上游 EasyAccounts 源码的原始限制继续适用；本仓库没有给包含上游代码的整体项目擅自增加新的许可证。

## 仓库边界

以下内容明确排除：`data/`、`data-jpy/`、`backups/`、`evidence/`、`cloudflare-app/private/`、`cloudflare-app/.wrangler/`、`node_modules/`、`dist/`、`.env`、真实 `wrangler.jsonc`、`shortcuts/`、`setup/`、上游 `source/`、`deployment/` 和 `references/`。

提交前检查暂存区：

```bash
git diff --cached --name-only
git grep -nE 'API[_-]?TOKEN|PASSWORD|MOBILE_TOKEN|account_id|database_id|BEGIN (RSA|OPENSSH)' -- ':!*.lock'
```

这些检查只用于提交前审查，不会替代人工确认，也不会自动上传或部署。
