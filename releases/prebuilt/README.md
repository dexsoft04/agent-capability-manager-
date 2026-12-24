# ACM 预构建包与安装验收

| 目标机 | 安装包 |
| --- | --- |
| Linux x86_64 | [acm-linux-x64.tar.gz](acm-linux-x64.tar.gz) |
| macOS Apple Silicon 或 Intel | [acm-macos-arm64-x64.tar.gz](acm-macos-arm64-x64.tar.gz) |
| Windows 10 x64 | [acm-win10-x64.zip](acm-win10-x64.zip) |

整包摘要见 [SHA256SUMS](SHA256SUMS)。依赖、解包、安装、更新、回退和清理命令见 [用户级安装指南](../../docs/prebuilt-install.md)。

这三个包由 `main` 的同一个源码提交 `a3078f4aca6d6bc1b41f880f6c92be15f32c034c` 构建。Windows 通过普通 env 选择使用原生入口，旧 `win32DailyEnv` 字段仅保留读取兼容。Pi 和 Claude 保留原生发现并追加已批准的指令，Codex 项目配置由原生加载并在 preview 中标注。原生参数原样透传，协议启动默认静默。

```sh
python3 scripts/build-prebuilt.py a3078f4aca6d6bc1b41f880f6c92be15f32c034c /path/to/output
```

在 Linux x64 上用 Python 3.14.4、zlib 1.3.1 和 Go 1.26.4 构建两次，三个包和摘要清单逐字节一致。各包内的 38 个程序文件逐一与上述源码提交及包内摘要比对。

## 验收

**Linux x64。** 本次 `npm test` 共 127 项，122 项通过，5 项按平台或环境条件跳过。此前 `3ef0a70` 实机用用户级安装器更新现用入口后，Codex 的 `--yolo` 及 `--no-daemon -C` 均进入交互界面并退出 0。Pi RPC 的 `get_state` 返回成功，Claude Code 的原生帮助与未知选项错误均通过 ACM 返回。preview 标注了 `-p`、`--add-dir` 及配置覆盖。

Orca 的 Codex 和 Pi worker 均通过已更新的 ACM 入口进入结构化模式。Codex worker 完成回报。Pi worker 的模型请求收到提供方用量上限错误，独立的 Pi RPC 实测通过。

历史验收在隔离用户根从 `8e91cb2` 更新到 `5c9fe57`，经用户级入口验证全局帮助、20 个子命令、零配置和错误流。执行了 sh、bash、zsh 和 Codex 0.180.0、Pi 1.11.0、Claude Code 2.1.357 的版本探针。15 组现有 env 的只读预览与基线一致。回退只改版本指针，清理移除全部 84 个程序路径，配置、资产真源、导入 ZIP 和原生配置的样本逐字节一致。

**macOS。** 已构建并校验 arm64/x64 脚本包。安装、启动和清理仍待 macOS 实机验收。

**Windows 10 x64。** 在 Orca 新终端和单一临时目录实测基线 `8e91cb2` 包的更新、回退和清理。清理在模拟的在用程序标记存在时拒绝操作，移除标记后清空该程序根。该包的零配置 CMD、PowerShell、argv/cwd、退出码及三引擎裸名版本均通过。

基线包的 Codex 0.180.0 核对了 14 个原生 Hook 注册与 121 个所选 Skill 和工作流入口。Codex、Pi 0.84.2、Claude Code 2.1.357 的 `mcbeam` 新会话均进入交互界面并退出 0。此前的 CreateProcess 拒绝访问未复现，历史数值错误码和触发条件仍未知。复测中的两个候选 EXE 字节相同，均无网络下载标记。Win10 现用 r3 短入口仍保留。

本次包含 PE32+ x64 控制台启动入口。真实取钥与原生 Hook/MCP 的端到端执行需实机验证。
