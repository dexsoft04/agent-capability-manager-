# ACM 预构建包与安装验收

| 目标机 | 安装包 |
| --- | --- |
| Linux x86_64 | [acm-linux-x64.tar.gz](acm-linux-x64.tar.gz) |
| macOS Apple Silicon 或 Intel | [acm-macos-arm64-x64.tar.gz](acm-macos-arm64-x64.tar.gz) |
| Windows 10 x64 | [acm-win10-x64.zip](acm-win10-x64.zip) |

整包摘要见 [SHA256SUMS](SHA256SUMS)。依赖、解包、安装、更新、回退和清理命令见 [用户级安装指南](../../docs/prebuilt-install.md)。

这三个包使用同一个源码提交 `5c9fe5704b490081c179acdd389a52e223b98e2a`，提供版本化帮助 JSON、只读数据输出和带路径收据的用户级安装生命周期。机器格式可用 `--porcelain=v1` 固定。项目 `.env` 与多 env 合并在帮助中标为任务 251 的计划能力。

```sh
python3 scripts/build-prebuilt.py 5c9fe5704b490081c179acdd389a52e223b98e2a /path/to/output
```

在 Linux x64 上用 Python 3.14.4、zlib 1.3.1 和 Go 1.26.4 连续构建两次，三个包和摘要清单逐字节一致。每个包的程序清单与源码逐文件比对。包内包含 ACM 程序、启动入口、安装器、说明及许可文件。

## 验收

**Linux x64。** 在隔离用户根从 `8e91cb2` 安装，更新至当前包，经用户级入口验证全局帮助、20 个子命令、零配置和错误流。实际执行了 sh、bash、zsh 和 Codex 0.180.0、Pi 1.11.0、Claude Code 2.1.357 的版本探针。对本机多个现有 env 的 15 组只读预览与基线比较，状态与报告语义一致。回退只改版本指针，清理移除全部 84 个程序路径，配置、资产真源、导入 ZIP 和原生配置的样本逐字节一致。CLI 全量测试 110 通过、5 跳过；Orca 测试入口连同 CLI 测试共 122 通过、5 跳过。

**macOS。** 已构建并校验 arm64/x64 脚本包。安装、启动和清理仍待 macOS 实机验收。

**Windows 10 x64。** 基线 `8e91cb2` 已有 Win10 安装生命周期实测；此前 `2d6c57b` 已验零配置 CMD、PowerShell、三引擎裸名、argv/cwd 和退出码。本包的 PE32+ x64 启动入口与基线字节一致。当前包的安装器帮助、清理及显式设备 `win32DailyEnv` 绑定仍待 Win10 实机复验。

真实取钥、三引擎受管完整会话、模型请求以及实际 Hook/MCP 的运行依赖独立验收。
