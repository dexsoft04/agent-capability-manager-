# ACM 预构建包与安装验收

| 目标机 | 安装包 |
| --- | --- |
| Linux x86_64 | [acm-linux-x64.tar.gz](acm-linux-x64.tar.gz) |
| macOS Apple Silicon 或 Intel | [acm-macos-arm64-x64.tar.gz](acm-macos-arm64-x64.tar.gz) |
| Windows 10 x64 | [acm-win10-x64.zip](acm-win10-x64.zip) |

整包摘要见 [SHA256SUMS](SHA256SUMS)。依赖、解包、安装、更新、回退和清理命令见 [用户级安装指南](../../docs/prebuilt-install.md)。

这三个包由 `main` 的同一个源码提交 `4e48af69cb882e22ec5b14bc44bccaadf5e60b90` 构建。ACM 支持可核对的 `codex-*`、`pi-*` 和 `claude-*` 原生会话入口。交互启动可在来源提示后显示 Skill、MCP 和上下文估算，`preview --porcelain=v1` 提供同口径的机器字段。协议启动默认静默。

```sh
python3 scripts/build-prebuilt.py 4e48af69cb882e22ec5b14bc44bccaadf5e60b90 /path/to/output
```

在 Linux x64 上用 Python 3.14.4、zlib 1.3.1 和 Go 1.26.4 构建两次，三个包和摘要清单逐字节一致。

## 本次验证

`npm test` 共 128 项，123 项通过，5 项按平台或环境条件跳过。回归用例覆盖 Codex wrapper 的组可写状态目录、失效的规则链接、原生禁用的 Skill、不可解析的原生配置，以及 ACM 自身策略的权限与解析检查。预览的 `native.warnings` 列出无法装配的原生能力，入口仍可启动。

## 历史验收（源码 0be49e3）

**Linux x64。** 本次 `npm test` 共 128 项，123 项通过，5 项按平台或环境条件跳过。用户级现用入口更新后，在含 `.env` 的验收目录核对了 Codex、Pi 和 Claude 的两行提示。最终包的 Codex 与 Pi 进入交互界面后无输入退出 0；Claude 仅确认了提示。`codex-dev` 和 `codex-devops` 均返回 `codex-cli 0.180.0` 且 stderr 为空。`mcbeam` 与 `devops` 的 Codex Skill 分类与 `desc` 一致。独立目录和原生参数使用隔离的带前缀入口验证。此前 `3ef0a70` 实机用用户级安装器更新现用入口后，Codex 的 `--yolo` 及 `--no-daemon -C` 均进入交互界面并退出 0。Pi RPC 的 `get_state` 返回成功，Claude Code 的原生帮助与未知选项错误均通过 ACM 返回。preview 标注了 `-p`、`--add-dir` 及配置覆盖。

Orca 的 Codex 和 Pi worker 均通过已更新的 ACM 入口进入结构化模式。Codex worker 完成回报。Pi worker 的模型请求收到提供方用量上限错误，独立的 Pi RPC 实测通过。

历史验收在隔离用户根从 `8e91cb2` 更新到 `5c9fe57`，经用户级入口验证全局帮助、20 个子命令、零配置和错误流。执行了 sh、bash、zsh 和 Codex 0.180.0、Pi 1.11.0、Claude Code 2.1.357 的版本探针。15 组现有 env 的只读预览与基线一致。回退只改版本指针，清理移除全部 84 个程序路径，配置、资产真源、导入 ZIP 和原生配置的样本逐字节一致。

**macOS。** 已构建并校验 arm64/x64 脚本包。安装、启动和清理仍待 macOS 实机验收。

**Windows 10 x64。** 在 Orca 新终端和单一临时目录实测基线 `8e91cb2` 包的更新、回退和清理。清理在模拟的在用程序标记存在时拒绝操作，移除标记后清空该程序根。该包的零配置 CMD、PowerShell、argv/cwd、退出码及三引擎裸名版本均通过。

基线包的 Codex 0.180.0 核对了 14 个原生 Hook 注册与 121 个所选 Skill 和工作流入口。Codex、Pi 0.84.2、Claude Code 2.1.357 的 `mcbeam` 新会话均进入交互界面并退出 0。此前的 CreateProcess 拒绝访问未复现，历史数值错误码和触发条件仍未知。复测中的两个候选 EXE 字节相同，均无网络下载标记。Win10 现用 r3 短入口仍保留。

本次包含 PE32+ x64 控制台启动入口。最终包通过现用短入口更新，普通 CMD 与裸 Codex 版本启动退出 0。隔离空 ACM 配置下，`codex-notebook` 预览为 candidate，原生版本启动退出 0；尚不存在的 wrapper 状态根和 profile 不再被 ACM 提前拒绝，账号资产未改动。真实 env 下空 notebook 账号目录缺少所选 Skills、MCP 和 Hooks 时仍按设计 fail closed。真实取钥与原生 Hook/MCP 的端到端执行需实机验证。
