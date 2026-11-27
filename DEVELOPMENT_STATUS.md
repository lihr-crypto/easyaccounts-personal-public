# 记账工具开发状态

更新于 2026-10-18（Asia/Tokyo）。本文件随脱敏源码副本保存；正式云端地址、数据库标识、备份和浏览器验收报告不随仓库发布。

## 当前交付：Cloudflare Workers + D1

当前实现位于 `cloudflare-app/`：

- Worker 代码在 `src/worker.mjs`，migration 为 0001—0006。
- Vue 前端在 `web/`，包含移动端预算、流水、分类、资产和设置页面。
- v9 的预算原位流水编辑、月份/年份返回上下文、年度项目规则和导航状态已合并到源码。
- 配置模板为 `wrangler.example.jsonc`。正式配置文件 `wrangler.jsonc` 只允许存在于本机或私有 CI。
- 当前应用配置可以保持 `AUTH_MODE=none`，因此真实入口必须作为私有账本配置管理。文档中的入口统一写作 `YOUR_LEDGER_URL`。

本副本只证明代码和本地测试文件已整理；没有携带正式云端 API 回执、正式数据库摘要、个人备份或个人浏览器截图。先前工作区中的这些材料已明确排除，不能把它们的结果当作本仓库当前运行证明。

## 本地保留版本

`bridge/`、`backend-extension/`、根 `compose.yaml` 和 `scripts/` 继续支持 Mac 本地 EasyAccounts 试用：

- bridge 负责截图记账、历史截图草稿、用户确认和快捷指令下载。
- backend extension 为旧 Server 注入外部请求幂等、账本币种和整日元校验。
- 本地试用数据、认证文件、SQL、附件和手机连接码只保存在用户机器上。

## 历史迁移路线

`cloud/` 记录过的全栈迁移方案已停止作为当前部署目标，仅保留源码和本地单元测试。迁移包、运行时目录、测试数据库和恢复报告不在本副本。

## 上游与许可证

上游固定版本见 `docs/upstream-lock.md`，第三方归属见 `THIRD_PARTY.md`。上游源码的原始非商业限制和许可证文件继续适用；本仓库没有给整体项目擅自增加新的许可证。

## 验证入口

在不连接真实账本的情况下可运行：

```bash
cd bridge && npm test
cd ../cloudflare-app && npm run check
cd .. && python3 -m unittest discover -s cloud -p 'test_*.py' -v
```

这些命令只证明本地源码、单元测试和构建阶段。真实 Cloudflare、正式 D1、iPhone、手机流量和个人账本验收需要在仓库外由用户单独执行。
