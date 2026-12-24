# ACM 预构建包与安装验收

| 目标机 | 安装包 |
| --- | --- |
| Linux x86_64 | [acm-linux-x64.tar.gz](acm-linux-x64.tar.gz) |
| macOS Apple Silicon 或 Intel | [acm-macos-arm64-x64.tar.gz](acm-macos-arm64-x64.tar.gz) |
| Windows 10 x64 | [acm-win10-x64.zip](acm-win10-x64.zip) |

每个包的 SHA-256 摘要见 [SHA256SUMS](SHA256SUMS)。依赖、解包、安装、验证和回退命令见 [中文安装指南](../../docs/prebuilt-install.md)。

这三个包使用同一个源提交 `8e91cb2065a408eacb7bf6ba54f521112f4d6203`。该版本保留 Linux 的原生 Hook 发现修复，并加入 Windows 受管入口的原生目录核验和程序清理。

```sh
python3 scripts/build-prebuilt.py 8e91cb2065a408eacb7bf6ba54f521112f4d6203 /path/to/output
```

在 Linux x64 上用 Python 3.14.4、zlib 1.3.1 和 Go 1.26.4 构建两次，三个包逐字节相同。核对了整包 SHA-256、包内清单以及程序文件与源提交的一致性。包内只有 ACM 程序、启动入口、安装器、说明与许可文件。

## 验收

**Linux x64。** 在 Ubuntu x86_64、Node.js 22.22.2、Python 3.14.4 上运行了全量测试，108 通过、5 跳过。此前基于 `45028cf` 的现用入口已经验证四个 env 的 Pi/Claude 预览、`mcbeam` 新会话、零配置和启动变量。当前重建包保持该修复，设备短入口继续使用已验收的 Linux 版本。

**macOS。** 当前脚本包的清单允许 Darwin arm64 和 x64。已核对档案、文件摘要与 POSIX 脚本语法。Apple Silicon 与 Intel 上的安装、启动和回退均待实机验收。

**Windows 10 x64。** 在真实 `E:\codespace\ddz-client` 的 Orca 新终端和单一临时目录实测当前包的更新、回退和清理。清理在模拟的在用程序标记存在时拒绝操作，移除标记后清空该程序根。开发候选 `2d6c57b` 已通过零配置 CMD、PowerShell、三引擎裸名、argv/cwd 和退出码测试。该候选和当前包的控制台 EXE 字节相同。

实机 Codex 0.180.0、Pi 0.84.2、Claude 2.1.357 的版本均已在该开发候选上确认。当前包的 EXE 在准备执行实机新会话时由 Windows 返回拒绝访问，认证和信任状态未改动。当前包的 `mcbeam` 三引擎新会话和现用短入口切换待正式 Win10 维护流程复验。仍使用 r3 的设备继续保留原短入口。

真实取钥映射、托管 Agent 的实际会话、模型请求和原生 Hook/MCP 的端到端执行均需另行验收。
