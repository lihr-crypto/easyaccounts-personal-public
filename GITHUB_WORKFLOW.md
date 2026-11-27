# GitHub 修改流程

本项目仓库为 <https://github.com/lihr-crypto/easyaccounts-personal>。后续修改使用功能分支和 Pull Request，默认分支为 `main`。

```sh
git switch main
git pull --ff-only
git switch -c feature/short-description
# 修改并运行对应检查
git add <本次修改的文件>
git commit -m "Describe the change"
git push -u origin HEAD
gh pr create --base main
```

本项目检查入口：`npm --prefix bridge test；npm --prefix cloudflare-app run check；python3 -m unittest discover -s cloud -p "test_*.py"`。

首次克隆后运行 `git config core.hooksPath .githooks`。本地钩子阻止直接更新已有 `main`，GitHub 页面上的 PR 合并不受影响。钩子属于本机保护，不能替代服务器分支规则。

配置密钥、数据库、账单、账号记录、截图和诊断日志保留在本机忽略目录。配置使用仓库内模板，第三方代码沿用原有许可。PR 描述记录检查结果；只有用户授权的发布、数据库操作和对外发送才执行。

2026-10-18 迁移后的工作目录为 `~/Documents/GitHub/finance/easyaccounts-personal`。原工作目录保留已有代码和运行数据，后续源码修改以此 GitHub 工作目录为入口；重新部署前需在本机配置原有私有环境。
