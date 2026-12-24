# ACM 预构建包与安装验收

| 目标机 | 安装包 |
| --- | --- |
| Linux x86_64 | [acm-linux-x64.tar.gz](acm-linux-x64.tar.gz) |
| macOS Apple Silicon 或 Intel | [acm-macos-arm64-x64.tar.gz](acm-macos-arm64-x64.tar.gz) |
| Windows 10 x64 | [acm-win10-x64.zip](acm-win10-x64.zip) |

整包摘要见 [SHA256SUMS](SHA256SUMS)。依赖、解包、安装、更新、回退和清理命令见 [用户级安装指南](../../docs/prebuilt-install.md)。

这三个包由 `main` 的同一个源码提交 `e7630d5b5354e77eab83dbdc64514912f476ef61` 构建。包含 Linux Codex stdio App Server、Pi RPC、Claude Code 2.1.358 及 dsh 原生透传的启动更新。交互启动向 stderr 显示 ACM env 选择，协议启动默认静默。

```sh
python3 scripts/build-prebuilt.py e7630d5b5354e77eab83dbdc64514912f476ef61 /path/to/output
```

在 Linux x64 上用 Python 3.14.4、zlib 1.3.1 和 Go 1.26.4 构建两次，三个包和摘要清单逐字节一致。三个包内的程序清单均与上述源码逐文件比对。包内容通过个人账号路径、邮箱和凭据特征检查。

## 验收

**Linux x64。** 本次源码的 `npm test` 共 127 项，122 项通过，5 项跳过。已通过用户级安装器更新现用入口并验证项目及子项目的 dotenv 选择、命令行覆盖、Codex stdio 握手和临时线程、Pi RPC 握手。两种结构化进程的 stderr 都为空，stdout 为各自原生协议记录。

历史验收在隔离用户根从 `8e91cb2` 更新到 `5c9fe57`，经用户级入口验证全局帮助、20 个子命令、零配置和错误流。执行了 sh、bash、zsh 和 Codex 0.180.0、Pi 1.11.0、Claude Code 2.1.357 的版本探针。15 组现有 env 的只读预览与基线一致。回退只改版本指针，清理移除全部 84 个程序路径，配置、资产真源、导入 ZIP 和原生配置的样本逐字节一致。

**macOS。** 已构建并校验 arm64/x64 脚本包。安装、启动和清理仍待 macOS 实机验收。

**Windows 10 x64。** 在 Orca 新终端和单一临时目录实测基线 `8e91cb2` 包的更新、回退和清理。清理在模拟的在用程序标记存在时拒绝操作，移除标记后清空该程序根。该包的零配置 CMD、PowerShell、argv/cwd、退出码及三引擎裸名版本均通过。

基线包的 Codex 0.180.0 核对了 14 个原生 Hook 注册与 121 个所选 Skill 和工作流入口。Codex、Pi 0.84.2、Claude Code 2.1.357 的 `mcbeam` 新会话均进入交互界面并退出 0。此前的 CreateProcess 拒绝访问未复现，历史数值错误码和触发条件仍未知。复测中的两个候选 EXE 字节相同，均无网络下载标记。Win10 现用 r3 短入口仍保留。

本次包的 PE32+ x64 启动入口与基线字节一致。新包在 Win10 上的安装、清理、显式设备 `win32DailyEnv` 绑定和项目 `.env` 启动仍待实机复验。真实取钥、模型请求和原生 Hook/MCP 的端到端执行均需独立验收。
