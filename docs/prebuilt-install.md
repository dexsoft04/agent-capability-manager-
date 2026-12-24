# ACM 用户级预构建安装包

从仓库 `releases/prebuilt/` 把对应的安装包和 `SHA256SUMS` 复制到目标机。目标机用已安装的运行时即可离线安装，无需源码、编译器、包管理器或管理员权限。包没有附带 Node.js、Python、原生 Agent 或任何实际设备配置。

| 文件 | 目标架构 | 安装后入口 |
| --- | --- | --- |
| `acm-linux-x64.tar.gz` | Linux x86_64 | `~/.local/share/acm-program/bin/acm` |
| `acm-macos-arm64-x64.tar.gz` | macOS Apple Silicon 或 Intel，两种架构共用脚本包 | `~/Library/Application Support/acm-program/bin/acm` |
| `acm-win10-x64.zip` | Windows 10 x64，含 PE32+ x64 控制台入口 | `%LOCALAPPDATA%\acm-program\bin\acm.exe` |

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

可在当前终端执行 `$env:Path = "$acmDir;$env:Path"`，再运行 `acm -- cmd.exe` 进入交互式命令提示符。为确保命中新包，可以用 `Get-Command acm -All` 查看当前解析。

该包的 `acm.exe` 是本仓库的控制台入口，将原始参数交给同包 ACM。Win10 已有的 `acm.exe`/r3 是另一份设备部署，其历史验收只适用于对应部署。该包直接调用共享程序启动实现。Windows 批处理和 PowerShell 脚本应由对应解释器显式启动。

## 配置与启动

未配置时，使用无 `--env` 的命令启动普通程序。现有公共配置若存在，仍按 ACM 的配置查找和信任规则读取。显式使用 `--env NAME` 时需要对应已配置的环境。若有原生 Agent 登录提示，按该 Agent 的登录流程处理。

`acm --help` 可检查入口。Agent 的版本命令只检查原生可执行文件启动，完整会话还依赖对应平台的适配能力。各平台实测范围见仓库的 [安装验收](../releases/prebuilt/README.md)。

## 更新与回退

保留已审的压缩包。任何时候都可解开同平台包来运行安装器。运行新包的安装命令会将该提交存为独立目录，并原子切换后续启动指向。更新输出的 `previous` 是切换前的完整提交号。运行中的程序无需退出。安装器只使用表中的专用用户目录，用户登录、全局 PATH、原生 Agent 和 ACM 配置按原入口管理。

| 操作 | Linux / macOS，进入对应包解包目录 | Windows，在对应包解包目录的 PowerShell |
| --- | --- | --- |
| 查看活动版及已装提交 | `./install.sh status` | `.\install.cmd status` |
| 切回保留的旧版 | `./install.sh rollback FULL_REVISION` | `.\install.cmd rollback FULL_REVISION` |
| 撤销首次安装的启用状态 | `./install.sh deactivate` | `.\install.cmd deactivate` |

把 `FULL_REVISION` 换成安装输出的完整 `previous` 值。切回后再运行同一条平台验证命令。如果首次安装的 `previous` 为 `null`，使用 `deactivate`，随后关闭为本包追加了 PATH 的终端即可。已落盘的版本保留在相同程序根，供之后恢复。若入口文件与新包冲突，安装器会保留现有入口并报错。

## 复现构建

构建者在 ACM 仓库使用 Git、Python 3.14.4（zlib 1.3.1）和 Go 1.26.4。Go 只用标准库，Windows 可执行文件作为 x64 预构建制品分发。将 [安装验收](../releases/prebuilt/README.md) 中的完整源提交号用于构建。

```sh
python3 scripts/build-prebuilt.py FULL_REVISION /path/to/output
(cd /path/to/output && sha256sum -c SHA256SUMS)
```

同一源提交与工具链生成相同的三个安装包。复现时使用该源提交中的构建脚本。构建从该提交读取程序、入口源码、安装器和包内指南。`program/release.json` 记录源提交、目标架构和程序文件摘要，`SHA256SUMS` 用于核验整个包。
