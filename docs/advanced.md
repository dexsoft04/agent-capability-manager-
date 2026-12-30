# ACM 高级用法

ACM 用 `config.toml` 声明公共能力，用独立的 `profiles/NAME.toml` 声明命名差异。本机资料是否齐全与原生会话装配分别核验。

## 安装 ACM

从 [releases/prebuilt](../releases/prebuilt/) 取对应平台的包和 [SHA256SUMS](../releases/prebuilt/SHA256SUMS)。需要同架构的 Node.js 22.15+ 和 Python 3.11+。使用普通用户安装，无需任何 ACM 配置。下面用绝对路径验证刚装好的入口。安装器不改 PATH，可按需在当前终端手动加入新入口目录。

**Linux x64，已有实测。**

```sh
grep '  acm-linux-x64\.tar\.gz$' SHA256SUMS | sha256sum -c - &&
tar -xzf acm-linux-x64.tar.gz && ./acm-linux-x64/install.sh &&
"$HOME/.local/share/acm-program/bin/acm" -- sh -c 'printf "%s\n" "ACM launch OK"'
```

当前终端可执行 `export PATH="$HOME/.local/share/acm-program/bin:$PATH"`。

**macOS Apple Silicon 或 Intel，已构建，待实机验收。**

```sh
grep '  acm-macos-arm64-x64\.tar\.gz$' SHA256SUMS | shasum -a 256 -c - &&
tar -xzf acm-macos-arm64-x64.tar.gz && ./acm-macos-arm64-x64/install.sh &&
"$HOME/Library/Application Support/acm-program/bin/acm" -- /bin/zsh -c 'printf "%s\n" "ACM launch OK"'
```

当前终端可执行 `export PATH="$HOME/Library/Application Support/acm-program/bin:$PATH"`。

**Windows 10 x64，安装与原生启动已有历史实测，当前包待实机复验。** 在 PowerShell 运行以下命令。

```powershell
$name = 'acm-win10-x64.zip'
$expected = ((Get-Content .\SHA256SUMS | Where-Object { $_.EndsWith("  $name") }) -split '\s+')[0]
if (!$expected -or (Get-FileHash -LiteralPath ".\$name" -Algorithm SHA256).Hash -ne $expected) { throw 'SHA-256 mismatch' }
Expand-Archive -LiteralPath ".\$name" -DestinationPath .
.\acm-win10-x64\install.cmd
if ($LASTEXITCODE -ne 0) { throw 'ACM install failed' }
$acmDir = Join-Path $env:LOCALAPPDATA 'acm-program\bin'
& (Join-Path $acmDir 'acm.exe') -- cmd.exe /d /c ver
```

当前终端可执行 `$env:Path = "$acmDir;$env:Path"`。

在所选包的解包目录运行下列命令。`PROGRAM_ROOT` 指对应入口 `bin` 目录的上一级。

| 操作 | Linux / macOS | Windows | 影响路径 |
| --- | --- | --- | --- |
| 安装 | `./install.sh install` | `.\install.cmd install` | `PROGRAM_ROOT/format`、`bin/`、`releases/<提交号>/` 和 `current` |
| 更新 | 用新包运行 `./install.sh update` | 用新包运行 `.\install.cmd update` | `PROGRAM_ROOT/releases/<提交号>/` 和 `current` |
| 回退 | `./install.sh rollback FULL_REVISION` | `.\install.cmd rollback FULL_REVISION` | `PROGRAM_ROOT/current` |
| 清理 | `./install.sh uninstall` | `.\install.cmd uninstall` | `PROGRAM_ROOT` 整体及该安装专用入口 |

程序目录可重建。清理程序会保留已装配的设备配置；配置、原始资产目录及导入 ZIP 是真源。`uninstall` 和帮助 JSON 需要含本次功能的安装器。各平台完整步骤、[实测范围](../releases/prebuilt/README.md)、收据和边界见 [预构建安装包指南](prebuilt-install.md)。

## 启动新会话

```sh
acm -- zsh
acm -- sh
acm -- bash
acm --env NAME -- git status --short
acm -- codex
acm --env NAME -- codex
acm --env NAME -- pi
acm --env NAME -- claude
```

普通程序继承当前终端和工作目录。用 `config.toml` 的 `[launch.env]` 声明公共启动变量，命名 ACM env 可覆盖同名变量。变量与密钥引用的示例见 [ACM env 功能设计](env-design.md)。

Orca 可为每个引擎固定使用裸名启动命令。项目 `.env` 中的 `ACM_ENVS=example-dev,example-game` 按顺序装配命名层。用 `--env` 临时改选，用 `acm preview --json` 查看选择来源与覆盖冲突。

Linux 上的 Pi 和 Claude Code 沿用原生配置，并报告 ACM 无法落实的选择。见 [Linux 原生入口](linux-native-launch.md)。

首个 `--` 后的程序接收原样的原生参数。ACM 选择 env、装配所选能力并注入本次进程环境。原生工作区、配置、审批、沙箱、信任及权限由用户和引擎决定。用 `acm preview codex -- -p dev` 查看加载来源标注。见[会话配置](configuration.md)。

共享资产以本机 `07_AI-Assets` 的固定目录为真源。可以把仓库中的最小示例复制到私有临时目录，再比较公共层与命名差异。

```sh
sample=$(mktemp -d)
mkdir -m 700 "$sample/profiles"
install -m 600 examples/minimal/config.toml "$sample/config.toml"
install -m 600 examples/minimal/profiles/foo.toml "$sample/profiles/foo.toml"
acm preview --policy "$sample/config.toml" --json
acm preview --policy "$sample/config.toml" --env foo --json
```

## 浏览能力

```sh
acm list
acm list --names
acm desc demonotes
```

`list` 显示环境名称与英文简介，`--names` 每行只输出名称。`desc NAME` 按类别显示能力计数，`--skills`、`--mcp` 和 `--hooks` 展开所选清单。用 `--origin self-developed` 或 `--origin third-party` 筛选可核实的 Skill 来源。两个命令都可加相同的 `--source /path/to/07_AI-Assets` 浏览尚未部署的本地配置。脚本可显式使用 `--json`，`describe` 仍是 `desc` 的别名。

`acm preview` 显示当前选择，以及规则、独立指令、技能、MCP 和 Hook 的无边框表格。默认规则与独立指令合用 `Type Source Scope Path` 表格，显示解析目标，并把用户主目录前缀缩写为 `~`。`--verbose` 展开绝对路径、原生入口和匹配状态。表格按终端列宽换行，重定向时采用 120 列。`acm preview --env demo codex` 核对指定 env 的 Codex 装配，`acm preview codex` 使用当前 env 选择。省略引擎时显示 `Engine Unspecified`。也可继续使用 `--engine codex`。`--skills`、`--mcp` 和 `--hooks` 保持兼容，`--porcelain=v1` 输出机器可读的装配结果。

脚本可像使用 Git 一样固定机器输出版本。

```sh
acm --help --porcelain=v1
acm list --porcelain=v1
acm preview --help --porcelain=v1
```

## 安装、检查与搬运

```sh
acm apply ./demodev.toml
acm check demodev
acm export --output ./envs.zip
acm import --source ./envs.zip
acm undo-import IMPORT_ID
acm remove demodev
acm remove demodev --yes
```

`apply ./demodev.toml` 从 env 文件所在目录读取公共 `config.toml` 和 `skills/`。已安装的配置与资产按现有冲突规则处理。Skill 装入 `~/.agents/skills/NAME`。资产位于其他位置时可指定 `--locations FILE.toml`。`check` 核对本机启动依赖。`export` 核对规则、独立指令、Workflow、支持的 MCP 定义、角色与受限 Hook 的可搬运资料，可用 `--locations FILE.toml` 指定资料位置。`remove` 默认显示计划，确认后用 `--yes` 撤下本机环境 TOML。可移植范围、冲突处理和撤销见[配置与搬运](deploy.md#配置与搬运)。

## 文档索引

- [程序安装、更新、回退和清理](prebuilt-install.md)
- [ACM env 功能设计及机器输出契约](env-design.md)
- [ACM 启动与变量来源决策记录](decisions.md)
- [v1 策略归档](history/v1/README.md)
- [能力配置及设备部署](deploy.md)
