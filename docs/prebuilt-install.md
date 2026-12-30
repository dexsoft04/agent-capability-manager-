# ACM 用户级预构建安装包

从仓库 `releases/prebuilt/` 把对应的安装包和 `SHA256SUMS` 复制到目标机。目标机用已安装的运行时即可离线安装，无需源码、编译器、包管理器或管理员权限。包没有附带 Node.js、Python、原生 Agent 或任何实际设备配置。

| 文件 | 目标架构 | 安装后入口 |
| --- | --- | --- |
| `acm-linux-x64.tar.gz` | Linux x86_64 | `~/.local/share/acm-program/bin/acm` |
| `acm-macos-arm64-x64.tar.gz` | macOS Apple Silicon 或 Intel，两种架构共用脚本包 | `~/Library/Application Support/acm-program/bin/acm` |
| `acm-win10-x64.zip` | Windows 10 x64，含 PE32+ x64 控制台入口 | `%LOCALAPPDATA%\acm-program\bin\acm.exe` |

构建时将 UTC 日期以 `YYYY-MM-DD` 写入 `release.json` 的 `buildDate`。设置了 `SOURCE_DATE_EPOCH` 时使用该 Unix 时间戳对应的 UTC 日期，否则使用构建时的 UTC 日期。相同源提交和工具链在同一构建日期产出的包逐字节一致。跨日期时，包内只有发行清单日期变化，整包摘要随之更新。日期同时显示在安装后的 `acm --version` 和交互启动提示中。

## 安装前检查

- 必须有系统支持的 Node.js 22.15 或以上，架构与目标机匹配，且 `node` 或 `node.exe` 可从 PATH 找到。
- 安装目录的本机文件系统需要支持硬链接。首次安装用同目录硬链接发布校验过的入口文件，避免抢占已存在的入口。
- 必须有 Python 3.11 或以上。Linux 使用 `/usr/bin/python3`。macOS 依次检测对应架构的 Homebrew 路径（arm64 为 `/opt/homebrew/bin/python3`，x64 为 `/usr/local/bin/python3`）、`/Library/Frameworks/Python.framework/Versions/Current/bin/python3`、`/usr/local/bin/python3`、`/usr/bin/python3`，首个已存在者须满足版本要求。Windows 使用 PATH 中的 `python.exe`。
- 普通 Shell 与 CLI 只要求相应程序已安装。若使用 Codex、Pi 或 Claude Code，还须另有相应原生程序与所需登录。浏览帮助和启动普通 Shell 无需安装 Agent。

## Linux x64

在复制后的文件目录校验、解包并运行安装器。

```sh
uname -m                                 # x86_64
node -p 'process.version + " " + process.arch'
/usr/bin/python3 --version
grep '  acm-linux-x64\.tar\.gz$' SHA256SUMS | sha256sum -c -
tar -xzf acm-linux-x64.tar.gz
./acm-linux-x64/install.sh
ACM_DIR="$HOME/.local/share/acm-program/bin"
"$ACM_DIR/acm" --help
"$ACM_DIR/acm" -- sh -c 'printf "%s\n" "ACM launch OK"; pwd'
```

可在当前终端执行 `export PATH="$ACM_DIR:$PATH"`，再以 `acm -- sh` 启动交互 Shell。若已有同名入口，用绝对路径验证本包。

## macOS Apple Silicon 或 Intel

在复制后的文件目录校验、解包并运行安装器。

```sh
uname -m                                 # arm64 或 x86_64
node -p 'process.version + " " + process.arch'
grep '  acm-macos-arm64-x64\.tar\.gz$' SHA256SUMS | shasum -a 256 -c -
tar -xzf acm-macos-arm64-x64.tar.gz
./acm-macos-arm64-x64/install.sh
ACM_DIR="$HOME/Library/Application Support/acm-program/bin"
"$ACM_DIR/acm" --help
"$ACM_DIR/acm" -- /bin/zsh -c 'printf "%s\n" "ACM launch OK"; pwd'
```

可在当前终端执行 `export PATH="$ACM_DIR:$PATH"`，再用 `acm -- zsh` 启动交互 Shell。Darwin x64 与 arm64 均使用本机匹配的 Node.js 和 Python。

## Windows 10 x64

在复制后的文件目录打开普通 PowerShell，校验、解包并运行安装器。

```powershell
[System.Environment]::Is64BitOperatingSystem
node.exe -p process.version
node.exe -p process.arch
python.exe --version
$name = 'acm-win10-x64.zip'
$expected = ((Get-Content .\SHA256SUMS | Where-Object { $_.EndsWith("  $name") }) -split '\s+')[0]
if (!$expected -or (Get-FileHash -LiteralPath ".\$name" -Algorithm SHA256).Hash -ne $expected) { throw 'SHA-256 mismatch' }
Expand-Archive -LiteralPath ".\$name" -DestinationPath .
.\acm-win10-x64\install.cmd
if ($LASTEXITCODE -ne 0) { throw 'ACM install failed' }
$acmDir = Join-Path $env:LOCALAPPDATA 'acm-program\bin'
$acm = Join-Path $acmDir 'acm.exe'
& $acm --help
& $acm -- cmd.exe /d /c ver
```

安装无需 ACM 配置。先使用上面的绝对路径验收，避免解析到现有短入口。Windows 批处理和 PowerShell 脚本由对应解释器启动。程序安装与已装配的 ACM TOML、原始资产目录、可移植 ZIP 和摘要分离。程序、入口、版本指针和安装状态都可重建。

在解包后的目录用以下四组命令。每次返回 JSON 收据，列出持久写入或移除路径。

| 操作 | 命令 | 影响路径 |
| --- | --- | --- |
| 安装 | `.\install.cmd install` | `%LOCALAPPDATA%\acm-program` 中的 `format`、`bin\acm.exe`、`releases\REVISION` 和 `current` |
| 更新 | `.\install.cmd update` | 同一程序根中的新版本目录和 `current` |
| 回退 | `.\install.cmd rollback FULL_REVISION` | 同一程序根中的 `current` |
| 清理 | `.\install.cmd clean` | 同一程序根中的程序、版本目录、入口、指针和安装标记 |

`.\install.cmd --help` 显示这些路径。清理在独占检查发现程序仍在运行时返回失败，可在实例正常退出后重试。包的解压副本可随时删除，供重新安装或导入的 ZIP 及摘要按原位置保留。

Win10 已有 r2/r3 入口的设备，正式验收和维护授权齐备后可从解包目录运行 `.\maintenance.ps1 -Action Activate`。该命令只接管 `%USERPROFILE%\.local\bin\acm.exe`，同目录备份原入口并记录其摘要。保留现有 `acm.cmd`、r2 与 r3。程序版本回退使用 `.\maintenance.ps1 -Action Rollback -Revision FULL_REVISION`。省略版本可恢复原短入口。若已接管短入口，改用 `.\maintenance.ps1 -Action Clean`，先恢复原短入口、移除备份及入口记录，再清理程序根。各步骤都使用当前用户权限并保留 PATH 和原生 Agent 配置。运行 `.\maintenance.ps1 -Action Help` 可查看命令及落位。

## 配置与启动

未配置时，使用无 `--env` 的命令启动普通程序。现有公共配置若存在，仍按 ACM 的配置查找和信任规则读取。显式使用 `--env NAME` 时需要对应已配置的环境。若有原生 Agent 登录提示，按该 Agent 的登录流程处理。

引擎装配支持 Pi、Codex（含独立 Notebook 账号）和 Claude Code。升级前可检查旧设备 TOML 的 `[engines]` 表，移除其他程序的专用条目。其他程序使用 `acm -- PROGRAM [参数...]` 透传。

`acm --help` 可检查入口。Agent 的版本命令只检查原生可执行文件启动，完整会话还依赖对应平台的适配能力。各平台实测范围见仓库的 [安装验收](../releases/prebuilt/README.md)。

## 安装更新回退与清理

在所选包的解包目录运行命令。`PROGRAM_ROOT` 是上表入口的 `bin` 目录的上一级。安装器以普通用户身份运行。回退只切换 `current`，运行中的程序可继续读取旧版。取下载包时可核对[对应源提交和平台实测范围](../releases/prebuilt/README.md)。Linux 已实测当前程序更新与启动；Win10 已实测当前包的更新、普通启动和隔离 wrapper 启动；macOS 仅有构建验证。以下帮助、收据字段和 `uninstall` 需要包含相应功能的新包。

| 操作 | Linux / macOS | Windows PowerShell | 持久路径变更 |
| --- | --- | --- | --- |
| 安装 | `./install.sh install` | `.\install.cmd install` | 创建 `PROGRAM_ROOT`、`format`、`releases/<提交号>/`、`bin/`、入口与 `current`；按需创建用户级父目录。 |
| 更新 | 用新包运行 `./install.sh update` | 用新包运行 `.\install.cmd update` | 加入新的 `releases/<提交号>/` 并切换 `current`。 |
| 回退 | `./install.sh rollback FULL_REVISION` | `.\install.cmd rollback FULL_REVISION` | 将 `current` 切回已保留的程序提交。 |
| 清理 | `./install.sh uninstall` | `.\install.cmd uninstall` | 列出并移除 `PROGRAM_ROOT` 下的入口、程序版本和安装器状态，之后移除根本身。共享的用户级父目录保留。 |
| 查状态 | `./install.sh status` | `.\install.cmd status` | 只读。 |
| 停用 | `./install.sh deactivate` | `.\install.cmd deactivate` | 移除 `current`，保留版本与入口，供后续启用。 |

把 `FULL_REVISION` 换成安装收据中完整的 `previous`。切回后再次验证对应平台的绝对路径入口。`uninstall`（兼容 `clean`、`cleanup`）按目录清点当前安装，发现非安装器拥有的文件或未知内容即报错并保留目录。Windows 如有运行中的 ACM 程序，可待退出后重试。清理后，可关闭临时加入过 PATH 的终端。

`./install.sh --help --json`、`./install.sh status --help --json` 等命令返回与 ACM 相同的[帮助 schema](env-design.md#帮助输出与退出码)，Windows 以 `.\install.cmd` 调用。成功操作的 stdout 是 JSON 收据，字段 `action`、`active`、`previous`、`entry`、`releases`、`writtenPaths` 和 `removedPaths`。`previous` 在没有以前活动版本时为 `null`，状态查询省略该字段。路径数组包含该次操作写入或移除的持久文件和目录的绝对路径，状态查询和无变化操作返回空数组。`written` 和 `removed` 为兼容字段。退出 `0` 表示成功；退出 `2` 表示用法、运行时、程序文件验证或本机操作失败，stderr 的单行 JSON 提供 `error.code` 与 `error.message`，例如 `USAGE`、`INSTALL_RUNTIME`、`INSTALL_BLOCKED`。收据字段与代码在该版本内稳定，允许增补字段。

脚本可使用 `./install.sh status --porcelain=v1` 或 `.\install.cmd status --porcelain=v1` 固定机器格式版本。安装器的帮助与各操作也接受此选项。

ACM 配置及其引用资产、ACM 使用的原始目录（例如 `07_AI-Assets`）、可移植导入 ZIP 及校验摘要是唯一真源。程序目录、用户级程序入口、版本、状态和会话临时产物可从相应来源重建。程序目录只承载程序及其管理状态。已装配配置可从原始目录或导入包重建，由用户独立决定是否清理。安装器对程序的操作保留配置、原始目录、导入包、全局 PATH、原生 Agent 配置、登录和会话。

## 复现构建

构建者在 ACM 仓库使用 Git、Python 3.14.4（zlib 1.3.1）和 Go 1.26.4。Go 只用标准库，Windows 可执行文件作为 x64 预构建制品分发。将 [安装验收](../releases/prebuilt/README.md) 中的完整源提交号用于构建。

```sh
python3 scripts/build-prebuilt.py FULL_REVISION /path/to/output
(cd /path/to/output && sha256sum -c SHA256SUMS)
```

同一源提交与工具链生成相同的三个安装包。复现时使用该源提交中的构建脚本。构建从该提交读取程序、入口源码、安装器和包内指南。`program/release.json` 记录源提交、目标架构和程序文件摘要，`SHA256SUMS` 用于核验整个包。
