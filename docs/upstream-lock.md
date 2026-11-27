# Upstream lock

本仓库不复制上游 Git 历史；以下 commit 是整理副本时核对的固定来源。需要重新获取上游源码时，应使用完整 clone 并显式 checkout 对应 commit。

| 来源 | 固定 commit | 用途 |
| --- | --- | --- |
| `QingHeYang/EasyAccountsOpenSource` | `fd7158c4fe7f2b17e0b67eb7c3b1d294296d911b` | Cloudflare Web 的上游基线、原始 EasyAccounts 源码 |
| `QingHeYang/EasyAccounts` | `49eabb784ad718fb1efd4014f569b51948a2b628` | 本地 Docker 部署参考 |
| `do-tongxue/do-bookkeeping` | `4fad36d354678284cb5492722be5c12c9a95c264` | 截图识别提示词和快捷指令流程参考 |

`deployment` 的远端 `2.7.0` tag 与当前 `main` commit 不相同；构建或审阅时优先使用上表中的完整 commit，避免只依赖可变分支或版本标签。

当前个人 Cloudflare 适配的前端并非上游源码的原样副本。它包含移动导航、预算、草稿和本地 Worker API 适配，因此必须保留本仓库的 `cloudflare-app/web/`。

上游 checkout 仍不能直接替代构建产物：本地 Dockerfile 需要预先生成 JAR 或 Web `dist`，并需要本地运行目录。构建输入和私有配置不纳入本仓库。
