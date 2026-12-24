# ACM env 功能设计

此页记录 ACM env 的目标和验证边界。ACM env 为当前工作提供启动变量与适用的引擎能力，可以在同一工作目录按任务改选。
启动选择和变量来源的历史裁决见 [ACM 决策记录](decisions.md)。

## 启动程序

```text
acm [--quiet] [--env NAME[,NAME...]]... -- PROGRAM [原生参数...]
acm -- zsh
acm -- sh
acm -- bash
acm --env network-diagnostics -- zsh
acm --env network-diagnostics -- git status --short
acm -- codex
acm --env game-client -- pi
acm --env game-client -- claude
acm --env network-diagnostics -- codex -p dev
```

示例中的命名 ACM env 和 Codex 原生 `dev` 参数须按设备配置准备。第一个 `--` 前可用 `--env` 显式选择命名层，也可由调用方在项目 `.env` 或进程环境中声明。未选择命名层时只装配公共 `config.toml`。目录、Bot 和账号无需登记。

零配置也是正常启动路径。没有 ACM 配置根或公共文件，且未选择 ACM env 时，shell、普通 CLI 和 Codex、Pi、Claude 按原生程序启动，继承调用进程的变量、cwd、信任和参数，并注入找到的 `.env` 变量。此时 ACM 不创建任何配置或样板，也不要求设备文件、原生引擎适配版本或目录授权。命名 ACM env 可独立存在，缺少公共文件时按空公共层合并。已有受管引擎配置继续走其适配器。当前读取的配置损坏、名称不存在或配置源校验失败会报错。

普通 shell 和外部 CLI 共用原生启动路径。目标程序须实际存在并可执行，ACM 按参数数组启动，继承 cwd、标准输入输出、TTY 和退出行为。普通程序只装配声明的启动变量。直用 `codex`、`pi`、`claude` 继续由各自适配器处理能力、原生参数和信任。普通 shell 无引擎 Skill、Hook 或 MCP 投影。其他独立 Codex 入口保留各自的状态根。

通用启动契约覆盖 Linux、macOS 和 Windows 10。Linux 与 macOS 走 POSIX 原生进程替换，Windows 走原生可执行文件与控制台，内建命令由显式指定的 shell 解释。该契约独立于各平台已验的引擎适配。当前 Linux 有实机 PTY 证据，macOS 未有实机结果，Win10 239 的现装短入口对通用 shell 返回 `LAUNCH_SYNTAX`。

Windows 候选对 `codex`、`pi` 和 `claude` 裸名复用各引擎入口解析器。PATH 无同名 EXE 时，用已安装 npm 包的 `package.json#bin` 选取 EXE 或 Node 入口，并核对可识别的 npm CMD shim 指向同一文件。ACM 以原生参数数组启动目标。该候选需要单独通过 Win32 夹具和短入口实测。

公共层放共用选择，命名层只写差异。引擎能力按类型和 ID 覆盖公共层，省略项继承，空列表不清除公共项。原生未被声明的内容仍循原生发现。Skill、规则和 MCP 定义等继续维护各自原件，TOML 引用文件或 ID。

## Orca 结构化启动

Orca 1.4.321 的 Codex Chat 在工作区 cwd 中启动 stdio `app-server`，用 RPC 选择线程 cwd 和审批。受管的 ACM 入口验证 Linux Codex 0.180.0 的 stdio 路由和 Hook 覆盖，并保留自己的会话参数与原生审批。若 Orca 传入 `-c 'hooks.state={…}'`，ACM 将每个关闭项核对到当前原生 Hook 文件中的 Orca 状态脚本及其原生事件和索引。任意配置覆盖、更改目录、替换 Hook 信任或使用其他传输会被阻断。使用 `acm preview --engine codex -- [原生参数...]` 查看参数门槛。接口依据为 [Codex App Server](https://learn.chatgpt.com/docs/app-server) 和 [Orca 1.4.321 的 Codex 启动实现](https://github.com/stablyai/orca/blob/v1.4.321/src/main/codex/structured/launch/codex-structured-launch-resolution.ts)。

Pi Chat 传递 `--mode rpc`，按会话附加模型、思考等级、指令、Skill、工具范围、扩展或恢复参数。ACM 核对 Orca 1.4.321 的两种后台扩展，使用已核对内容的会话副本，保留 Pi 的原生发现与标准输入输出。别的扩展或会话恢复如改变必需绑定，会在 preview 和启动时给出原因。Claude Code 的 Linux 会话适配接受 2.1.358、2.1.357 和 2.1.356。DeepSeek Harness 0.3.0-rc.4 自带 `dsh`，直接启动经普通程序路由，`dsh --profile acp` 由 Orca 的 Chat 固定调用。Linux 上通过 ACM 启动时，在 Orca Settings → Agents 的 **Command** 栏给 Codex 填 `acm -- codex`，给 Pi 填 `acm -- pi`。可编辑的 Claude 栏可填 `acm -- claude`。原生选项继续放在 **Arguments** 栏。接口依据为 [Orca 原生 Chat](https://github.com/stablyai/orca/blob/v1.4.321/docs/site/content/docs/agents/native-chat.mdx)、[Pi RPC](https://github.com/lhdrc/pi/blob/main/packages/coding-agent/docs/rpc.md)、[Claude Code CLI](https://code.claude.com/docs/en/cli-reference) 和 [Orca 固定 ACP 命令](https://github.com/stablyai/orca/blob/v1.4.321/src/shared/agent-launch/catalog/acp-chat-command-display.ts)。

**目标行为。** 交互式 TTY 启动在原生程序输出前向 stderr 打印一行。提示以 `▶ ` 开头。已安装程序从同一发行目录的 `release.json` 读取版本，源码运行时从 `package.json` 读取。版本与 `acm --version` 和安装收据的 `version` 一致。多个 env 用逗号连接。

| 情形 | 启动提示 |
| --- | --- |
| `.env` 选择 env | `▶ acm(0.1.0) env=example-dev,example-game (/home/you/project/.env)` |
| `--env` 选择 env，目录中找到 `.env` | `▶ acm(0.1.0) env=example-dev (--env, .env /home/you/project/.env)` |
| `--env` 选择 env，未找到 `.env` | `▶ acm(0.1.0) env=example-dev (--env)` |
| 进程的 `ACM_ENVS` 选择 env | `▶ acm(0.1.0) env=example-dev (ACM_ENVS)` |
| 找到 `.env`，没有选中 env | `▶ acm(0.1.0) env=none` |
| 没有 `.env`，也没有选中 env | 静默 |

管道、`app-server`、`-p` / `--print`、`--mode json` / `rpc` 等启动默认静默，其中 Codex 的 `-p` 是原生 profile 选项。`--quiet` 或调用进程的 `ACM_QUIET=1` 关闭提示，`ACM_BANNER=1` 可强制显示已有摘要，关闭开关优先。路径控制字符会转义，摘要不输出启动变量值或密钥。可选能力诊断通过 preview 查看。启动硬错误仍通过 stderr 和退出状态返回。

## 项目 .env 和多 env 合并

**已支持，Linux 已验收。** `acm --help --json` 和 `acm preview --help --json` 的 `features` 以 `status: "supported"` 标注此功能。

Orca 的每个宿主可为各引擎固定配置 `acm -- codex`、`acm -- pi` 或 `acm -- claude`。项目使用者按需在启动目录或其祖先目录声明：

```dotenv
ACM_ENVS=example-dev,example-game
EXAMPLE_LOG_LEVEL=info
```

ACM 从启动 cwd 向上查找，选取最近的一份 `.env`。Git 工作树内包含其顶层在内。如果工作树内没有文件，允许从最近的外层 `.env` 读出 `ACM_ENVS`，其他变量的注入范围仍止于工作树根。工作树外最多查到文件系统根。多份文件不合并。cwd 仍原样传给目标程序，同一 cwd 可通过 `--env` 自由改选。

env 选择按 `--env`、`.env` 的 `ACM_ENVS`、调用进程的 `ACM_ENVS` 依次取首个已提供来源。`--env` 可重复，每项可逗号分隔，按命令行出现顺序展开；`ACM_ENVS` 也按逗号拆分。空的 `ACM_ENVS` 仅选公共配置。完全未提供时也只加载公共层，无配置仍可原生启动。先读公共 `config.toml`，再按列出顺序读取同根的 `profiles/NAME.toml`，后层覆盖前层。任何选中的合法名称不存在时直接以配置错误退出 `2`，错误只列名称。非法列表或非法名称报错时不回显输入。

多层合并适用于 `version = 2` 的能力装配。旧版审计策略仍使用单个 env，保留按工作区校验授权。能力按类型和 ID 覆盖，规则和独立指令分别按文件覆盖。跨层大小写冲突仍报错。任何一层要求保留原生 Hook 都会保留该要求。

`.env` 用标准 dotenv 键值语法，变量名由项目使用者决定。选中 env 时，以逗号分隔的实际选择作为 `ACM_ENVS` 注入本次启动进程及子进程。其余变量优先级为 `.env`、最终 `[launch.env]` 项、调用进程继承值；被 `.env` 覆盖的同名 `agent_key` 不检查取值授权、不调用密码本。受管适配器核定的内部变量沿用原有机制。

`acm preview --json` 使用相同的选择规则。`selection.envs` 按层列出名称和来源 `cli`、`dotenv` 或 `process`，`selection.dotenvPath` 给出文件绝对路径或 `null`，`selection.conflicts` 列出被覆盖项的 `kind`、`name`、`from` 和 `to`，其中 `null` 代表公共层。单值兼容字段 `env` 或 `context.env` 显示最后选中的名称。`launchVariables` 只显示名称和 `literal`、`agent-key`、`dotenv` 来源类型。ACM 的诊断、错误和预览不显示变量值。

## 分发与撤回

ACM 程序的安装、更新、回退和清理由用户级安装器负责，命令和路径见 [预构建安装包](prebuilt-install.md#安装更新回退与清理)。安装程序无需 ACM 配置。三类真源是公共及命名 ACM 配置和其引用的资产、ACM 使用的原始目录（例如 `07_AI-Assets`）、用于导入的 ZIP 与其校验摘要。设备装配目录可从真源重建。程序目录、版本、入口、状态、收据及会话临时产物可清理，程序目录不得承载唯一配置、凭据或用户数据。

安装、更新、回退和 `uninstall` 的 JSON 收据列出变更路径。回退只切程序版本，正在运行的实例继续使用原版本。清理由安装器整份撤下该安装的程序目录和入口，无需管理员权限，保留已装配配置、原始目录、导入 ZIP、原生 Agent 配置、登录和会话。全局 PATH 由用户管理。设备装配目录是否另行清理由用户决定。

ZIP 可包含公共配置、一个或多个 ACM env 定义及其引用资产。目标是从包中选装**所需的 env 与其公共层、传递依赖**，重复依赖只落一份。例如 Win10 只需要 `demogame` 时，只安装 `demogame` 及所需内容，不安装包里其他 env。设备路径、原生信任、权限、账号状态和秘密值不随包分发。选择性安装是设计目标，不是目前已验证的 Win10 操作。

| 操作 | 策略 |
| --- | --- |
| `apply` | 安装一个 env 的本地 TOML 和所需、获准的缺失资产；已经匹配的文件复用，冲突或缺依赖明示，不静默替换，也不启动 Agent。 |
| `check` | 只读核对 TOML、有效引用和依赖，列出缺失或冲突；不安装，不承诺原生新会话已加载。 |
| `remove` | 只撤下指定 env 的本机定义，不删除公共层、共享原件、其他 env 或原生配置。不用它回退包导入。 |
| `export` | 输出配置及其引用资产的可移植包；只写指定输出，不改变已安装状态。 |
| `import` | 验证包与依赖后写入所需受管部分，匹配则复用；默认不覆盖冲突，不发布依赖不全的 env。经确认的覆盖先备份，并记录批次及影响的共享引用。整包导入与从包选装是不同能力。 |
| 回退 | 单项新增只撤本次 env 定义，有旧版本则从保留的原件恢复；共享资产不随 `remove` 清除。用 `undo-import` 和该次导入 ID 撤回受管批次；不能覆盖后续改动或删掉仍被引用的资产。启动投影随 Agent 退出回收，保留原生入口、账号和状态。 |

## 启动变量

普通程序与三个原生 Agent 共用 `[launch.env]` 的合并规则。公共和命名层都可声明普通字符串或 `agent_key` 引用，命名层同名项覆盖公共项，省略项继承。同名项大小写冲突会报错。未声明的变量继承调用进程，配置值按字面使用。受管适配优先保留为本次会话核定的内部变量。用于发现原生配置、加载器或资源开关的变量须写普通字符串，供适配器核对与预览。

公共 `config.toml`：

```toml
version = 2

[launch.env]
ACM_LOG_LEVEL = "info"
ACM_OUTPUT_FORMAT = "text"
```

命名文件 `profiles/network-diagnostics.toml`：

```toml
[launch.env]
ACM_LOG_LEVEL = "debug"
```

需要秘密时，在所选文件的 `[launch.env]` 表中添加一项引用：

```toml
ACM_DEMO_TOKEN = { agent_key = "env/acm-example" }
```

本机外置 `device.toml` 中逐项核准变量与条目。以下是示例引用，真实映射须由设备所有者确认：

```toml
[launchAgentKeys]
ACM_DEMO_TOKEN = "env/acm-example"
```

启动前用现有受信任的 `agent-key --strict` 按显式条目从 KeePassXC 取值。缺授权、缺值或取值失败即停止启动。ACM 不执行配置提供的脚本、shell 表达式，不扫 shell 或整个密码本。值通过进程环境交给目标及其子进程。父 Shell、版本探针、命令行、日志、配置和导出均无取值结果。原生认证、原生 Hook 与受管引擎启动继续沿用各自机制。本轮使用隔离的假值验收。

Linux 从 `~/.local/bin/agent-key` 解析已安装的取值程序，并核验真实文件及父目录的属主与写权限。装配后生效的 `[launch.env]` 声明须满足 64 KiB 的启动数据限制。Unix 通用启动使用 Node.js 22.15+ 和 ACM 已依赖的 Python 3.11+。

Pi 的原生认证或模型配置也可按需调用 `!agent-key`。同一入口的同名变量选用一种取值方式。用户可在原生引擎中分别维护 `SessionStart` 事件、匹配器及 Hook 信任，事件发生在目标进程启动后。

`list` 与 `desc` 查看配置及合并后的选择。`desc`、`check` 和 `preview` 只显示启动变量名与声明类型。`check` 核对可移植资料和本机取钥审批，`preview --engine` 核对适配决策及阻断项，实际加载仍由原生引擎决定。两者均不会向取钥程序索值。缺失公共文件时，`preview` 可展示空公共层。具备受信来源的 v2 能力装配不要求登记当前目录，旧的项目审计接口仍使用其独立的目录授权。

## 帮助、输出与退出码

`acm --help` 与 `acm COMMAND --help` 提供文本帮助，追加 `--json` 输出单个 JSON 对象。`acm help COMMAND --json` 也是有效入口。帮助在读取配置、核验取钥授权或启动程序前返回。首个 `--` 后的 `--help` 和 `--json` 属于目标程序。包内安装器同样支持 `./install.sh --help --json`、`./install.sh status --help --json`（Windows 使用 `install.cmd`），包括 `install`、`status`、`rollback`、`deactivate` 和 `uninstall`。

面向脚本可使用 Git 风格的 `--porcelain=v1`，例如 `acm --help --porcelain=v1`、`acm preview --porcelain=v1` 和 `./install.sh status --porcelain=v1`。`--porcelain` 默认选择 v1，`--porcelain=1` 也是 v1 的写法。它们与 `--json` 使用相同的 JSON 结构和退出码，选择一次即可。未知版本以 `USAGE` 退出 `2`。首个 `--` 后的选项全部交给目标程序。

帮助 JSON 的 `schemaVersion` 为 `1`。`name`、`summary`、`usage`、`parameters`、`readOnly`、`requiresConfig`、`requiresKeyAuthorization`、`aliases`、`exitCodes`、`examples`、`commands` 和 `outputFields` 始终存在。`commands` 列出可发现的子命令及其简介、别名。每个参数有 `name`、`type`、`description`、`required`、`default`、`aliases`；`null` 表示无固定默认值，别名项有 `name` 和 `deprecated`。`outputFields` 列出有兼容别名的结果字段及其 `name`、`aliases`。两个 `requires*` 字段取 `never`、`conditional` 或 `required`，描述命令执行条件。每个 `exitCodes` 项有 `code`、`kind` 和 `description`，原生透传的 `code` 为 `null`。示例可以直接复制，命名 env 等输入按示例准备。

所有只读命令和预览模式接受 `--json`，包括 `check`、`resolve`、`doctor`、`diff`、`asset-path`，以及 `install`、`update` 和 `remove` 的 `--dry-run`。成功和含检查发现的报告在 stdout；无法生成报告的 ACM 失败在 stderr 输出单行 `{"error":{"code":"...","message":"..."}}`，stdout 为空。非 TTY 不输出颜色、进度或启动提示。启动以后两个流由原生程序直接使用。脚本应依据退出状态和机器字段判断，文案可变。

选择名用 `--env`；旧 `--acm-profile` 和引擎启动位置的 `--profile` 是弃用别名，目标程序自己的 `-p` 保持原生含义。结果内优先读取 `env` / `context.env`、`list`、`registry` 和 `export` 的 `envs`，以及资产 `install`、`update` 的 `envCount`。已有的 `context.acmProfile`、`profiles`、`acmProfiles` 保留为弃用兼容字段，底层配置目录仍叫 `profiles/`。

| 退出码 | 含义及机器判定 |
| --- | --- |
| `0` | 帮助、命令或无阻断的检查成功。 |
| `2` | CLI 用法错误，例如 `USAGE`、`LAUNCH_SYNTAX`。 |
| `2` | 缺少或无法读取 ACM 配置、env 或设备输入，例如 `ACM_PROFILE_SOURCE`、`CONFIG_TOML`、`DEVICE_REQUIRED`、`PORTABLE_CONFIG`。 |
| `2` | 检查、预览、安装操作或启动被阻断。检查报告通过 `issues`、`launchBlocked`、`installed.compatible` 或 `status` 标明发现；无法生成报告时读取 `error.code`，例如 `PLAN_BLOCKED`、`LAUNCH_SECRET`。 |
| `126` | 找到目标程序但无法执行，`PROGRAM_EXEC`。 |
| `127` | 通用启动找不到目标程序，`PROGRAM_NOT_FOUND`。 |
| 原生退出码 | 启动成功后透传程序的退出状态；同一数字可能与 ACM 状态重叠。 |

`preview` 可成功生成报告，并用 `launchBlocked` 标明后续启动的独立门槛。脚本作启动判断时应同时检查该字段和退出码。

同一帮助 schema 版本内保留已公布字段的类型和含义，允许增加字段、命令和错误码。已公布的机器输出字段、错误码及退出码保留含义，兼容别名在此版本继续可用。脚本应容忍新增字段，忽略对象键顺序和格式化空白。

该输出契约从 ACM 程序接管 argv 起生效。处于停用状态时，旧版预构建入口可能在加载程序前直接输出启动诊断。

## 通用启动的实现状态与验收

2026-12-24 本机 Linux 用户级发行已更新到 `3d47106d9ed5`。更新前，`f2265d045ad6` 上的 `acm -- zsh` 返回 `LAUNCH_SYNTAX`。更新后，从默认入口验证了 zsh、sh、bash 和 `acm --env demodev -- git --version`。发行包另通过 PTY、子进程继承、父 Shell 恢复、退出与 SIGINT、隔离取钥和三引擎回归。真实变量映射和 Win10 通用启动仍待各自验收。

Linux 用户级入口 `f641642aeec3` 验证了空 HOME、空配置目录和缺少配置根时三种 Shell 与 `printenv` 的退出行为，均未创建 ACM 文件。四个 ACM env 的三引擎预览与发布前一致。三引擎版本、独立 Codex 入口和交互 PTY 也已复验。

- Linux 在普通终端和 PTY 中分别启动 zsh、sh、bash，检查 cwd、标准输入输出、引号和空参数、TTY、SIGINT 与退出码。用代表性外部 CLI 验证公共和命名覆盖、子进程继承以及退出后父 Shell 原值。
- 用隔离假值核对显式取值、覆盖后只取有效引用、缺失授权或取值失败阻止启动及日志无值。复核 Codex、Pi、Claude Code 的原生适配和 Codex linked worktree 信任，单独核对其他独立入口。
- Win10 在独立发行上待验。通用启动按实际存在的可执行文件解析。内建命令由用户显式选择 `acm -- cmd.exe /d /c ver` 或 `acm -- powershell.exe -NoProfile -Command Get-Location`。需覆盖路径含空格、原生参数、父子进程变量、Ctrl+C、退出码及 239 短入口衔接。Windows 取钥支持单独取证。

## 历史 Linux ACM 只读核实

2026-12-23 核对本机 `acm` 链接实际指向的 `local-env-skill-0ce8590b517a`（不是工作树代码），只读 `--help`、入口、v2 TOML 校验与启动调用链。`acm preview --policy "$PWD/examples/minimal/config.toml" --env foo` 静态预览通过；测试未知 `--pre-start` 参数时返回 `LAUNCH_SYNTAX`，没有启动 Agent。已装版本无任意 pre-start 脚本字段或参数：v2 白名单只接受能力配置，启动路径直接用参数数组起原生进程（`shell: false`）；已有环境继承与适配器内部覆盖不是 env 的通用取值/注入。没有运行 Hook、访问密码本、读取凭据值或试跑真实会话。

该安装的帮助提供公共/单 env Codex 入口、`check`、按 TOML 的 `apply`/`remove` 以及 ZIP `export`/整包 `import`/`undo-import`；这是该 Linux 安装的接口证据，不表示所有配置均可启动。已装 `apply` 只从显式给出的来源安装其支持的缺失资产；已装 `export`/`import` 不是从包选装 env。普通入口源码不要求把 cwd 登记给 env，仍校验来源及原生边界；历史专用审计是另一路。多 env 叠加、同一 env 跨引擎等价、Win10 按包选装和通用 KeePassXC 变量注入都不在已核实范围。
