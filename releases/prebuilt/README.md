# ACM 预构建包与安装验收

| 目标机 | 安装包 |
| --- | --- |
| Linux x86_64 | [acm-linux-x64.tar.gz](acm-linux-x64.tar.gz) |
| macOS Apple Silicon 或 Intel | [acm-macos-arm64-x64.tar.gz](acm-macos-arm64-x64.tar.gz) |
| Windows 10 x64 | [acm-win10-x64.zip](acm-win10-x64.zip) |

每个包的 SHA-256 摘要见 [SHA256SUMS](SHA256SUMS)。依赖、解包、安装、验证和回退命令见 [中文安装指南](../../docs/prebuilt-install.md)。

三个包使用 ACM 提交 `dfcb77a70327c7e520f6a478510fe5e441c41a7d`，继承 Linux 已部署的通用启动与零配置行为，并包含后续 Win10 npm 原生入口定位。

```sh
python3 scripts/build-prebuilt.py dfcb77a70327c7e520f6a478510fe5e441c41a7d /path/to/output
```

在 Linux x64 上从同一提交各构建两次，三个包逐字节相同，清单的三个摘要均通过复核。构建使用 Python 3.14.4、zlib 1.3.1、Go 1.26.4。实际测试后整理了包内中文 README 的措辞，逐文件比较确认最终包和实测包的安装器、启动器、程序和清单相同。

## 验收

**Linux x64。** 在 Ubuntu x86_64、Node.js 22.22.2、Python 3.14.4 上，用空临时用户根完成首次安装、版本切换、指定旧版回退及停用。真实调用 `sh`、`bash`、`zsh`、Git，核对带空格的 cwd、含空格和空实参、退出码。交互 `zsh` 在版本切换时继续运行，并传回退出码 43。裸名的原生版本探针通过 Codex 0.180.0、Pi 1.11.0、Claude Code 2.1.357。缺失的命名 env 返回 `ACM_PROFILE_SOURCE`，测试前后均无 ACM 配置目录。用夹具验证了既有用户短入口的文件身份。该环境的核心测试为 104 通过、5 跳过。

**macOS。** 同一脚本包的清单允许 Darwin arm64 和 x64。已核验档案、运行时代码清单、POSIX 脚本语法和平台拒绝行为。当前无可用 macOS 设备，Apple Silicon 和 Intel 的实机安装、启动、回退均待验。

**Windows 10 x64。** 在现有 Win10 10.0.19044、Node.js 24.17.0、Python 3.14.6 的新 PowerShell 终端，把审核包解到单个临时目录。在临时用户根用 `install.cmd` 完成首次安装、升级、回退、重新启用与停用。空 ACM 配置下，包内 `acm.exe` 真实启动 `cmd.exe`、`powershell.exe`、Codex 0.180.0、Pi 0.84.2 和 Claude Code 2.1.357。包含空格、引号、反斜杠、Unicode 与空实参的启动保留 argv、cwd、stdin、stdout、stderr 与退出码 37。缺失的命名 env 返回 `ACM_PROFILE_SOURCE`。使用相同 Windows 包装器的早期候选还核对了交互 CMD 退出码 43 和 Ctrl+C 后的子进程退出码 45。

Windows 包含重新构建的 x64 控制台入口与共享启动实现。验收后清理了临时目录，现用 `acm.exe` 的 SHA-256 与测试前相同。这次的 Agent 实测限于版本探针。设备既有 r3 命名会话的验收仍对应其各自部署，托管 Agent 会话及模型请求属于独立检查。

以已安装的包内 CLI 运行 `node --test test/program-launch.test.mjs`。使用隔离的 Node、Python 和系统工具 PATH 验证测试提交 `c32bb1a`，7 通过、3 项 Linux 用例跳过。随后在正常 PATH 中验证测试提交 `79be0a4` 的 Windows npm 入口回归，1 通过。两个后续提交只调整测试夹具，程序文件和安装包摘要沿用同一受审版本。
