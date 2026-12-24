# Agent Capability Manager（ACM）

ACM 用 `config.toml` 声明公共能力，用独立的 `profiles/NAME.toml` 声明命名差异。本机资料是否齐全与原生会话装配分别核验。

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

普通程序继承当前终端和工作目录。用 `config.toml` 的 `[launch.env]` 声明公共启动变量，命名 ACM env 可覆盖同名变量。变量与密钥引用的示例见 [ACM env 功能设计](docs/env-design.md)。

Linux 上的 Pi 和 Claude Code 沿用原生配置，并报告 ACM 无法落实的选择。见 [Linux 原生入口](docs/linux-native-launch.md)。

已有授权的 Codex 配置沿用原生 `-p`、项目规则、账号与 Hook 信任。尚未验证的 Skill、Workflow 和环境规则会话投影会阻断启动。见[会话配置](docs/configuration.md)。

## 浏览能力

```sh
acm list
acm list --names
acm desc notebook
```

`list` 显示环境名称与英文简介，`--names` 每行只输出名称。把名称原样交给 `desc`，即可按类别查看能力、资产来源、日期和公开简介。用 `--origin self-developed` 或 `--origin third-party` 筛选可核实来源。两个命令都可加相同的 `--source /path/to/07_AI-Assets` 浏览尚未部署的本地配置。脚本可显式使用 `--json`，`describe` 仍是 `desc` 的别名。

## 安装、检查与搬运

Linux x64、macOS 和 Windows 10 x64 的程序安装包、校验和及回退命令见 [预构建安装包](docs/prebuilt-install.md)。

```sh
acm apply --source ./devops.toml --assets ./skills
acm check devops
acm export --output ./envs.zip
acm import --source ./envs.zip
acm undo-import IMPORT_ID
acm remove devops
```

`apply` 安装指定 TOML，对缺少明确来源的资产报告缺项。Skill 使用 `~/.agents/skills/NAME`。规则、独立指令、Workflow、支持的 MCP 定义、角色与受限 Hook 资料可通过本机 `--locations FILE.toml` 搬运；`remove` 只撤本机环境 TOML。可移植范围、冲突处理和撤销见[配置与搬运](docs/deploy.md#配置与搬运)。
