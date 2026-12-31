# ACM env 功能设计

此页记录 ACM env 的目标和验证边界。ACM env 为当前工作提供启动变量与适用的引擎能力，可以在同一工作目录按任务改选。
启动选择和变量来源的历史裁决见 [ACM 决策记录](decisions.md)。

## 日常入口

按 [三步开始](../README.md) 安装 ACM、运行 `acm init`，再运行 `acm -- codex`。初始化默认写入 `~/.agents/acm/config.toml` 和 `profiles/`。`acm init --env NAME` 还会建立一个命名 env。初始化保留所有已有配置。`ACM_CONFIG_DIR` 可指定另一配置根。

需要按场景选择时，在项目目录的 `.env` 写入 `ACM_ENVS=NAME`，然后用同一条 `acm -- codex` 启动。裸 `acm` 显示找到的 `.env`、其中选择的 env、本机 env 和三条下一步命令。需诊断或搬运时查看 [高级用法](advanced.md)。

命名 env 可在 TOML 顶层用 `include = ["base-client", "engine-tools"]` 引用同目录的其他 env。先按列表顺序展开引用，再合并当前 env 的选择，同 ID 仍由最后一层决定。在命令行重复选中已被引用的 env 时，它只出现一次。引用缺失和循环会报告配置错误。预览 JSON 的 `selection.resolvedEnvs` 显示发生展开时的合并顺序。

## 目的

ACM 有两个并列目标：减少默认进入模型上下文的内容和 Token；减少模型为发现、辨别和选择能力所付出的成本。场景隔离和按需装配是手段：公共层与命名 env 按工作场景选择 Skill、Hook、MCP 和规则，项目 `.env` 声明默认 env，用户可按需改选并复用同一原生入口。

- **在模型介入前做可确定的选择。** 能由环境、已有配置或用户明确选择确定的，不留给模型每轮搜索或比较。用户点名且能唯一解析到可用能力时，沿原生显式调用路径直接解析和交付，不再另搜或改选；有真实歧义时由用户澄清或选定，不盲猜，也不越过原生信任与权限。
- **按适用边界收敛默认候选。** 同场景、同用途且高度重叠的能力，优先保留最适用的默认项，把替代项留作按需显式使用。互补能力可并存；多个默认项确有必要时，说明影响选择的真实差异。比如两个技能都用于一般代码审查时，当前 env 默认提供一个，另一个留给需要其专有检查的任务显式点名；发布回退技能负责不同任务，可以同时默认可见。这不是强制一场景一技能，也不靠新增路由模型、常驻长提示、全量索引或全局新门禁来选能力。
- **用同条件对照验收。** 比较同一引擎版本、入口、工作目录和代表性任务下，未点名时的默认上下文（可比字节数、可取得时的 Token 数）与同用途可见候选数；点名时核对首次相关模型请求是否已得到所需内容，以及是否还有额外的查找、读取或比较工具调用及模型轮次。增加默认内容须报告占用和收益；任务本身需要的轮次不算能力选择开销。装配预览只能估算已知分项，不能替代请求和调用证据。以上是设计和验收目标，各引擎的现状以对应入口的实测为准。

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
acm --env network-diagnostics -- codex-notebook --version
```

示例中的命名 ACM env 和 Codex 原生 `dev` 参数须按设备配置准备。第一个 `--` 前可用 `--env` 显式选择命名层，也可由调用方在项目 `.env` 或进程环境中声明。未选择命名层时只装配公共 `config.toml`。目录、Bot 和账号无需登记。

零配置也是正常启动路径。没有 ACM 配置根或公共文件，且未选择 ACM env 时，shell、普通 CLI 和 Codex、Pi、Claude 按原生程序启动，继承调用进程的变量、cwd、信任和参数，并注入找到的 `.env` 变量。此时 ACM 不创建任何配置或样板，也不要求设备文件、原生引擎适配版本或目录授权。命名 ACM env 可独立存在，缺少公共文件时按空公共层合并。已有受管引擎配置继续走其适配器。当前读取的配置损坏、名称不存在或配置源校验失败会报错。

普通 shell 和外部 CLI 共用原生启动路径。目标程序须实际存在并可执行，ACM 按参数数组启动，继承 cwd、标准输入输出、TTY 和退出行为。普通程序只装配声明的启动变量。对 `codex`、`pi`、`claude`，适配器装配 ACM 选中的能力。目标程序收到原样的原生参数，由用户和引擎决定实际加载的配置、工作区、信任、Hooks、审批、沙箱与权限。普通 shell 无引擎 Skill、Hook 或 MCP 投影。其他独立 Codex 入口保留各自的状态根。

### 带前缀的会话入口

ACM 按 `codex-`、`pi-`、`claude-` 匹配命令前缀，并核对目标是否为相应引擎的会话入口。可核对的入口沿用裸引擎的 `--env`、`.env` 和 `ACM_ENVS` 选择及装配，随后启动原入口并保留原生参数。前缀相同的管理工具，例如 `codex-mode`，继续使用普通程序路径。`acm preview --entry codex-notebook -- --version` 标记实际入口和引擎，并针对入口所选的根核对配置。已核对的格式包括同一原生可执行文件的别名、末尾以 `exec ENGINE "$@"` 透传的受支持 POSIX 脚本，以及 Windows Codex 的已知配置入口。ACM 不试运行任意包装脚本来推断其账号目录。

`codex-notebook` 继续由 wrapper 选择独立的 `CODEX_HOME`。首次使用时该目录可以尚不存在，由原生入口按自身行为初始化。ACM 在诊断中标注不可读取的来源。wrapper 自行选择的原生 profile 采用相同规则，ACM 不重复注入该参数；无法核对的 wrapper 配置只影响 ACM 装配。ACM 使用实际目录核对规则、指令、Skills、Hooks 和信任，账号及凭据保持由原生入口处理。启动变量在 ACM 中先按 `.env`、`[launch.env]`、调用进程的顺序选取，同名 `.env` 值优先于 ACM 取钥项。入口随后自行 `export` 的变量以入口为准，例如 `CODEX_HOME` 或 `ANTHROPIC_AUTH_TOKEN`。ACM 在装配时不会执行入口的取钥步骤，也不读取或输出账号凭据。

Windows 10 与 Linux 使用相同的 env 选择和 Pi、Claude 装配入口。公共层和命名层均可在没有设备文件时选择。旧设备文件中的 `win32DailyEnv` 可保留，启动选择忽略这个字段。设备文件仍可为实际引用的资产和独立指令提供来源及内容批准。Pi、Claude 和 Codex 均从已解析的原生入口启动，版本探针仅用于诊断，不影响启动。

项目、系统和用户的原生配置属于引擎，包括 Git linked worktree 中的原生配置。发现这些文件或目录时，`preview` 标注可识别的位置。原生配置解析、信任、审批和加载顺序由引擎处理。ACM 仍报告自己读取的配置解析错误和装配缺口，并保留它能够核对和投递的选中能力。

通用启动契约覆盖 Linux、macOS 和 Windows 10。Linux 与 macOS 走 POSIX 原生进程替换，Windows 走原生可执行文件与控制台，内建命令由显式指定的 shell 解释。该契约独立于各平台已验的引擎适配。当前 Linux 有实机 PTY 证据，macOS 未有实机结果，Win10 239 的现装短入口对通用 shell 返回 `LAUNCH_SYNTAX`。

Windows 候选对 `codex`、`pi` 和 `claude` 裸名复用各引擎入口解析器。PATH 无同名 EXE 时，用已安装 npm 包的 `package.json#bin` 选取 EXE 或 Node 入口，并核对可识别的 npm CMD shim 指向同一文件。ACM 以原生参数数组启动目标。该候选需要单独通过 Win32 夹具和短入口实测。

公共层放共用选择，命名层只写差异。引擎能力按类型和 ID 覆盖公共层，省略项继承，空列表不清除公共项。原生未被声明的内容仍循原生发现。Skill、规则和 MCP 定义等继续维护各自原件，TOML 引用文件或 ID。

## Orca 结构化启动

Orca 1.4.321 的 Codex Chat 启动 stdio `app-server`，用 RPC 选择线程 cwd 和审批。Pi Chat 传递 `--mode rpc`，可附带模型、指令、工具、Skill、扩展与恢复选项。ACM 原样传递 Orca 提供的参数，包含 Codex 的 `-c 'hooks.state={…}'`、传输选项和 Pi 扩展路径。接口见 [Codex App Server](https://learn.chatgpt.com/docs/app-server)、[Pi RPC](https://github.com/lhdrc/pi/blob/main/packages/coding-agent/docs/rpc.md) 和 [Orca 原生 Chat](https://github.com/stablyai/orca/blob/v1.4.321/docs/site/content/docs/agents/native-chat.mdx)。

Linux 上可在 Orca Settings → Agents 的 **Command** 栏使用 `acm -- codex`、`acm -- pi` 或 `acm -- claude`。原生选项继续放在 **Arguments** 栏。ACM 保留协议流，识别结构化模式只用于静默提示。

Linux 和 Windows Codex 可将可信库中尚未原生注册的 Skill 投递到本次 app-server 的技能目录。Windows 下，唯一可核对、未设原生启停规则的个人同名来源可在当前会话中按路径停用，并由可信库原件替换；项目或插件同名来源、原生禁用规则不会被覆盖。ACM 在协议初始化后调用原生 `skills/extraRoots/set`，保留宿主另行提交的额外目录。Windows 会在放行会话前从原生目录确认每项投递只启用一份临时原件。普通本机 TUI 和 `codex exec` 仍由原生客户端启动：Linux 使用私有 Unix WebSocket，Windows 使用仅监听本机且按每次启动授权的 WebSocket。仅显式调用的会话副本带有原生调用策略，原件不受写入。在 TUI 中可键入 `$技能名` 后按 Tab 接受原生候选。独立引擎管理、显式原生 profile、远端及云入口保持原生启动行为。

ACM 为本机 `codex exec` 打开私有桥前，按 Codex 的原生规则检查有效工作目录的 Git 祖先标记，并保留显式 `--skip-git-repo-check` 的语义。Codex 0.180.0 的新会话可以同时使用会话 Skill 和单个 `--web-search disabled`（也可写作 `--web-search=disabled`）。ACM 用该次私有服务的启动配置禁用搜索。重复参数、旧式 `-c web_search=...` 和外部远端继续使用原生校验。`--ephemeral`、`-C`／`--cd` 仍会被私有桥的远端执行路径拒绝。客户端主动使用 stdio app-server 时，可在其原生线程请求中设置临时会话、搜索模式并使用选中的会话 Skill。

Git 检查以 `-C` 或 `--cd` 指定的有效路径为准。Codex 0.180 的远端 exec 仍会拒绝这两个工作目录参数，即使目标满足 Git 检查。

Codex 的 Manual 在 `agents/openai.yaml` 将 `policy.allow_implicit_invocation` 设为 `false`。缺省允许隐式调用。`SKILL.md` 提供名称、说明和正文。Codex 0.176 起默认只在模型初始清单中列出 Auto 技能的名称与位置，仍可由设备通过原生 `omit_skill_descriptions` 偏好选择展示说明。Manual 可从原生技能目录显式选入并传送正文，默认清单不出现该名称。ACM 的上下文估算按计入的名称及说明计算，实际模型输入受原生版本与偏好影响。 [Codex Skill 文档](https://learn.chatgpt.com/docs/build-skills)

`acm doctor --all-engines --env NAME` 使用已注册的适配器对同一份声明核对投递计划。它列出各引擎缺失或需要独立发现证据的条目。插件、项目和登录入口的原生发现仍由引擎处理。新进程的模型可选清单、手动触发、实际工具、Hook 与变量由各自验证入口确认。

**Codex 0.180.0 的显式 Skill 限制（本地回环已复现）。** 对已被 Codex 发现且启用的 Skill，`turn/start` 能将结构化 `skill{name,path}` 的正文和路径送入首个模型请求；运行中的 `turn/steer` 接受相同输入，但只将用户文本送入下一请求。这与 Skill 是否由 ACM 装配无关。保持 steer 语义的修复应由 Codex 在消费 steer 输入时复用原生 Skill 注入流程，ACM 不读取或拼接 Skill 正文来替代引擎。

- **Orca 1.4.327 桌面 Codex Chat：选中 `$` 菜单中的 Skill 后排队发送，不必盯着当前回复。** 普通聊天用 Settings → Chat UI → Behavior → **Queue follow-ups**（默认开启）；被 Orca 识别为 Bot 工作区的聊天用 Settings → Bots → **Queue follow-ups while a bot works**（默认关闭）。开启时用平常的发送键；若平时用 steer，可在有草稿时使用输入框提示的本次反转快捷键（默认 `Enter` 发送时，Linux 为 `Ctrl+Enter`、macOS 为 `Cmd+Enter`）；也可按住对应修饰键，点出现的 **Queue**。不要选 **Steer queued**；空输入框的反转快捷键可能立即发送队首。
- 桌面队列保留 Skill 名称及路径，普通回复结束后以新一轮的 `turn/start` 发送，仍须通过 Codex 的可用性核对。设置影响对应聊天面的所有跟进；没有仅对显式 Skill 自动排队的设置。自主 `/goal` 推进时 Orca 也可能在步骤边界提前投递队列，不能用排队保证新开一轮。
- **CLI 不等同于桌面选中 Skill。** `orca agent send <id> <text>` 默认排队，`--now` 才是 steer；CLI 接收的是文本，不携带桌面选中的结构化 `name/path`。

交互式 TTY 启动在原生程序输出前向 stderr 打印选择和来源。提示以 `▶ ` 开头。已安装程序从同一发行目录的 `release.json` 读取版本和 UTC 构建日期，版本部分与 `acm --version` 一致，例如 `acm(0.1.0 2026-12-25)`。源码直接运行时只显示 `package.json` 中的版本。安装收据中的 `version` 仍为原始版本号。多个 env 用逗号连接。

| 情形 | 启动提示 |
| --- | --- |
| `.env` 选择 env | `▶ acm(0.1.0) env=example-dev,example-game (/home/you/project/.env)` |
| `--env` 选择 env，目录中找到 `.env` | `▶ acm(0.1.0) env=example-dev (--env, .env /home/you/project/.env)` |
| `--env` 选择 env，未找到 `.env` | `▶ acm(0.1.0) env=example-dev (--env)` |
| 进程的 `ACM_ENVS` 选择 env | `▶ acm(0.1.0) env=example-dev (ACM_ENVS)` |
| 找到 `.env`，没有选中 env | `▶ acm(0.1.0) env=none` |
| 没有 `.env`、选中的 env 或可标注的原生来源 | 静默 |

有可计数的装配时，紧接选择行输出第二行，例如 `▶ skills 107 · mcp 2/38 · ctx ~9.4 KB`。`skills` 计入可核对为默认可见的 Skill。`mcp` 计入已装配的服务，只有能核对这些服务的完整工具列表才显示工具总数。已有选择但无可计数的装配时仅显示选择行。

Skill 来源分为 `self`（主人或 Agent 自建，个人资产库）、`third-party`（外部作者或厂商发布，来自第三方资产库或有来源登记）、`plugin`（经引擎插件机制加载，包括插件市场与包）、`official`（引擎内置）和 `unknown`（来源证据不足）。每个 Skill 只归一类。预览的 Skill 行给出 `origin`，`assemblySize.skills` 先显示 `visible`、`explicit`、`disabled` 总数，再在 `byOrigin` 按类细分。第二行只列可见计数大于零的已知来源，例如 `▶ skills 107 (self 26 · third-party 70 · plugin 7 · official 4) · mcp 2/38 · ctx ~9.4 KB`。未知来源仍计入可见总数，并在预览列出。`acm desc` 和 `acm list` 支持 `--origin self|third-party|plugin|official`，`self-developed` 继续作为 `self` 的别名。插件和内置 Skill 由引擎发现，只做可核对的统计。无法枚举有效插件的引擎省略 `plugin` 分项。

`preview --porcelain=v1` 的 `assemblySize` 提供 Skill 的 `visible`、`explicit`、`disabled`，以及 MCP 的 `servers` 和已知时的 `tools`。上下文分项 `skillIndexBytes`、`instructionBytes`、`mcpSchemaBytes` 分别估算 Skill 名称及描述索引、规则与指令正文、MCP 工具 schema 的 UTF-8 字节数。`contextBytes` 累计可估的分项，未知项省略。KB 以 1000 B 计。这个估算不包含独立发现的原生能力、引擎提示模板、协议序列化、会话历史或模型分词后的开销。预览与启动统计不会为获取工具数或 schema 新开 MCP 连接。

在同一引擎、会话入口和工作目录下比较两个 env 时，可用第二行观察默认可见 Skill 和 MCP 的变化，再用预览对照哪个分项改变了估算字节。比较 `contextBytes` 时应使用覆盖范围相同的分项，缺失的 schema 或索引字节不计作零。预览的 `skills.unverified` 单独记录无法核对的请求，不计入已确认总数。Codex 可核对其 `.system` 及已启用且能唯一定位安装版本的缓存插件。Pi 和 Claude 目前没有可核对的有效插件清单，省略插件分项。未取得工具列表时，工具数和工具 schema 字节均省略。

管道、`app-server`、`-p` / `--print`、`--mode json` / `rpc` 等启动默认静默，其中 Codex 的 `-p` 是原生 profile 选项。`--quiet` 或调用进程的 `ACM_QUIET=1` 关闭提示，`ACM_BANNER=1` 可强制显示已有摘要，关闭开关优先。路径控制字符会转义，摘要不输出启动变量值或密钥。带 `--` 的 `acm preview --engine codex -- -p dev --add-dir /path/to/project` 标注结构化模式和识别到的原生加载来源。启动提示也标注这些来源。该标注不作为启动条件。配置覆盖只显示选项名，避免输出覆盖值。ACM 装配错误通过 stderr 和退出状态返回。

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
| `check` | 核对当前设备的实际启动依赖，默认显示 `ready` 或逐项列出启动阻碍。可搬运资料的闭包由 `export` 核对并报告。 |
| `remove` | 默认预览本机 env 定义的路径及当前项目范围内已发现的 `.env` 引用。`--yes` 才删除该定义。 |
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

启动前用现有受信任的 `agent-key --strict` 按显式条目从 KeePassXC 取值。缺授权时诊断列明原因。缺授权、缺值或取值失败时，省略该凭据并继续启动。ACM 不执行配置提供的脚本、shell 表达式，不扫 shell 或整个密码本。值通过进程环境交给目标及其子进程。父 Shell、版本探针、命令行、日志、配置和导出均无取值结果。原生认证、原生 Hook 与受管引擎启动继续沿用各自机制。本轮使用隔离的假值验收。

Linux 从 `~/.local/bin/agent-key` 解析已安装的取值程序，并核验真实文件及父目录的属主与写权限。Unix 启动桥分段传递生效的环境声明，由系统执行目标程序。Unix 通用启动使用 Node.js 22.15+ 和 ACM 已依赖的 Python 3.11+。

Pi 的原生认证或模型配置也可按需调用 `!agent-key`。同一入口的同名变量选用一种取值方式。用户可在原生引擎中分别维护 `SessionStart` 事件、匹配器及 Hook 信任，事件发生在目标进程启动后。

`list` 与 `desc` 查看配置及合并后的选择。`desc`、`check` 和 `preview` 只显示启动变量名与声明类型。`desc` 默认按节显示计数，可用 `--skills`、`--mcp` 和 `--hooks` 查看清单。`check` 核对本机原件、程序和取钥审批，JSON 的 `verdict` 标明按本机判定。人读 `preview` 默认列出规则与独立指令的来源和状态，以及技能、MCP 和 Hook 的清单。`preview --engine` 还报告 ACM 装配结果及错误，并可标注 `--` 后的原生参数来源。`doctor` 增加原生版本探测与可核对的 Hook 注册数。实际加载由原生引擎决定。诊断过程不会向取钥程序索值。缺失公共文件时，`preview` 可展示空公共层。具备受信来源的 v2 能力装配不要求登记当前目录，旧的项目审计接口仍使用其独立的目录授权。

## 帮助、输出与退出码

`acm --help` 概览初始化、选 env 和启动。`acm --help --advanced` 或 `acm --help --all` 显示全部命令，`acm COMMAND --help` 查看单条命令。追加 `--json` 输出完整的机器帮助。`acm help COMMAND --json` 也是有效入口。帮助在读取配置、核验取钥授权或启动程序前返回。首个 `--` 后的 `--help` 和 `--json` 属于目标程序。包内安装器同样支持 `./install.sh --help --json`、`./install.sh status --help --json`（Windows 使用 `install.cmd`），包括 `install`、`status`、`rollback`、`deactivate` 和 `uninstall`。

面向脚本可使用 Git 风格的 `--porcelain=v1`，例如 `acm --help --porcelain=v1`、`acm preview --porcelain=v1` 和 `./install.sh status --porcelain=v1`。`--porcelain` 默认选择 v1，`--porcelain=1` 也是 v1 的写法。它们与 `--json` 使用相同的 JSON 结构和退出码，选择一次即可。未知版本以 `USAGE` 退出 `2`。首个 `--` 后的选项全部交给目标程序。

帮助 JSON 的 `schemaVersion` 为 `1`。`name`、`summary`、`usage`、`parameters`、`readOnly`、`requiresConfig`、`requiresKeyAuthorization`、`aliases`、`exitCodes`、`examples`、`commands` 和 `outputFields` 始终存在。`commands` 列出可发现的子命令及其简介、别名。每个参数有 `name`、`type`、`description`、`required`、`default`、`aliases`；`null` 表示无固定默认值，别名项有 `name` 和 `deprecated`。`outputFields` 列出有兼容别名的结果字段及其 `name`、`aliases`。两个 `requires*` 字段取 `never`、`conditional` 或 `required`，描述命令执行条件。每个 `exitCodes` 项有 `code`、`kind` 和 `description`，原生透传的 `code` 为 `null`。示例可以直接复制，命名 env 等输入按示例准备。

默认使用简明人读输出。`acm --help --advanced` 按日常、配置、搬运和诊断分组，用 `acm COMMAND --help` 查看用法和示例。自动化显式使用 `--json` 或 `--porcelain=v1`。成功和含检查发现的报告在 stdout。无法生成机器报告时 stdout 为空，stderr 输出单行 `{"error":{"code":"...","message":"..."}}`。非 TTY 不输出颜色、进度或启动提示。启动以后两个流由原生程序直接使用。脚本应依据退出状态和机器字段判断，文案可变。

选择名使用 `--env`。目标程序在 `--` 后收到自己的原生参数，例如 Codex `-p`。结果内优先读取 `env` / `context.env`、`list`、`registry` 和 `export` 的 `envs`，以及资产 `install`、`update` 的 `envCount`。已有的 `context.acmProfile`、`profiles`、`acmProfiles` 保留为弃用兼容字段，底层配置目录仍叫 `profiles/`。

| 退出码 | 含义及机器判定 |
| --- | --- |
| `0` | 帮助、命令、预览或无问题的检查成功。预览的 `issues` 可包含装配缺口。 |
| `2` | CLI 用法错误，例如 `USAGE`、`LAUNCH_SYNTAX`。 |
| `2` | 缺少或无法读取 ACM 配置、env 或设备输入，例如 `ACM_PROFILE_SOURCE`、`CONFIG_TOML`、`DEVICE_REQUIRED`、`PORTABLE_CONFIG`。 |
| `2` | `check` 或 `doctor` 报告问题，或者 ACM 参数、配置解析或安装操作失败。读取诊断的 `issues` 或 `status`，以及失败回执中的 `error.code`。 |
| `126` | 找到目标程序但无法执行，`PROGRAM_EXEC`。 |
| `127` | 通用启动找不到目标程序，`PROGRAM_NOT_FOUND`。 |
| 原生退出码 | 启动成功后透传程序的退出状态；同一数字可能与 ACM 状态重叠。 |

`preview` 可成功生成报告，并用 `launchBlocked` 标明 ACM 装配自身的错误。脚本作启动判断时应同时检查该字段和退出码。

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

该安装的帮助提供公共/单 env Codex 入口、`check`、按 TOML 的 `apply`/`remove` 以及 ZIP `export`/整包 `import`/`undo-import`；这是该 Linux 安装的接口证据，不表示所有配置均可启动。已装 `apply` 只从显式给出的来源安装其支持的缺失资产；已装 `export`/`import` 不是从包选装 env。普通入口源码不要求把 cwd 登记给 env，仍校验 ACM 装配来源。历史专用审计是另一路。多 env 叠加、同一 env 跨引擎等价、Win10 按包选装和通用 KeePassXC 变量注入都不在已核实范围。
