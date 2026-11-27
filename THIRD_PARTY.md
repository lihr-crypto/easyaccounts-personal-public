# Third-party notices

## EasyAccounts 上游

本仓库的 EasyAccounts 相关代码来自 `QingHeYang/EasyAccountsOpenSource` 和 `QingHeYang/EasyAccounts` 的固定版本，详见 `docs/upstream-lock.md`。上游源码没有随本副本重新授权；其 README 中的二次开发和非商业限制继续适用。仓库没有给整体项目添加新的 LICENSE 文件。

`deployment/LICENSE` 是上游部署仓库中的 MIT 文件，适用范围不能自动扩大到没有该许可证的上游源码文件。

## do-bookkeeping 改编部分

`bridge/recognition.mjs` 中的识别提示词注明改编自 `do-tongxue/do-bookkeeping`。相关 MIT 许可文本保留在 `bridge/third-party/LICENSE`；上游固定 commit 见 `docs/upstream-lock.md`。

## Web 依赖

`cloudflare-app/web/` 保留 `package.json`、`package-lock.json` 和 `pnpm-lock.yaml`，不提交 `node_modules/`。直接依赖包含 MIT、ISC、Apache-2.0 及双许可证包。当前源码目录没有完整 `LICENSE`/`NOTICE` 集合；若要公开发布构建产物，应根据锁文件生成完整的直接和传递依赖归属清单，并随发布物提供。

## 维护规则

- 不删除上游 README、归属注释或许可证文本。
- 不把个人部署配置、数据库快照、快捷指令私有链接或运行时备份放进第三方归属文件。
- 不因本仓库包含第三方代码就声称拥有上游项目的商用授权。

## 公开快照说明

本公开仓库不包含 `cloudflare-app/web/`（基于无许可证上游的前端）及依赖它的 8 个前端测试。`QingHeYang/EasyAccounts` 为 MIT 许可证，其归属说明保留在 `docs/upstream-lock.md`。
