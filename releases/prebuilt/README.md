# ACM 预构建包与安装验收

| 目标机 | 安装包 |
| --- | --- |
| Linux x86_64 | [acm-linux-x64.tar.gz](acm-linux-x64.tar.gz) |
| macOS Apple Silicon 或 Intel | [acm-macos-arm64-x64.tar.gz](acm-macos-arm64-x64.tar.gz) |
| Windows 10 x64 | [acm-win10-x64.zip](acm-win10-x64.zip) |

每个包的 SHA-256 摘要见 [SHA256SUMS](SHA256SUMS)。依赖、解包、安装、验证和回退命令见 [中文安装指南](../../docs/prebuilt-install.md)。

这三个包使用同一个源提交 `62059accc2dfe0f294f23debe26ca0ec9dd04c37`。该版本统一普通程序和受管 Agent 的启动变量，完善必需 Hook 与静态预览检查，并保留旧版程序供回退。

```sh
python3 scripts/build-prebuilt.py 62059accc2dfe0f294f23debe26ca0ec9dd04c37 /path/to/output
```

在 Linux x64 上用 Python 3.14.4、zlib 1.3.1 和 Go 1.26.4 构建两次，三个包逐字节相同。核对了整包 SHA-256、包内清单以及程序文件与源提交的一致性。包内只有 ACM 程序、启动入口、安装器、说明与许可文件。

## 验收

**Linux x64。** 在 Ubuntu x86_64、Node.js 22.22.2、Python 3.14.4 上，用临时用户根验收了当前包的首次安装、旧版升级、回退和停用。真实调用了 `sh`、`bash`、`zsh` 和 Git，核对了带空格的 cwd、含空格和空实参。旧版交互 `zsh` 在升级后继续运行，并传回退出码 43。缺失的命名 env 返回 `ACM_PROFILE_SOURCE`，零配置启动未创建 ACM 配置。全量测试 107 通过、5 跳过，已安装包的启动回归 9 通过、2 项 Windows 用例跳过。三引擎的变量注入、假取钥和适配检查使用隔离夹具。

**macOS。** 当前脚本包的清单允许 Darwin arm64 和 x64。已核对档案、文件摘要与 POSIX 脚本语法。Apple Silicon 与 Intel 上的安装、启动和回退均待实机验收。

**Windows 10 x64。** 当前包已核验 PE32+ x64 控制台入口、压缩档案及文件摘要。其 `acm.exe` 与此前实测的启动器逐字节相同。当前包的安装器与共享程序包含本次改动，仍待 Win10 实机复验。

此前基于 `dfcb77a` 的包在 Win10 10.0.19044、Node.js 24.17.0、Python 3.14.6 上，用临时用户根验收了首次安装、升级、回退、重新启用和停用。该包在零配置下实测 CMD、PowerShell 和三引擎版本探针，也核对了 argv、cwd、流、退出码、交互和 Ctrl+C。既有 r3 入口与托管会话另有各自的验收边界。

真实取钥映射、托管 Agent 的实际会话、模型请求和原生 Hook/MCP 的端到端执行均需另行验收。
