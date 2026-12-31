# ACM Hook 和 MCP 会话绑定

公共 `config.toml` 和命名 `profiles/NAME.toml` 可以供各设备复用。选择表使用稳定的能力 ID，可信设备文件提供平台、引擎、版本和实际目标。Hook 的执行、信任和权限由原生引擎管理。`preview` 说明装配决策；模型请求、启动次数和工具调用需要各自取证。

## 共享选择

```toml
# config.toml
version = 2
```

```toml
# profiles/demogame.toml
[mcp]
required = ["godot-editor"]

[hooks]
required = ["session-audit"]
```

`enabled` 表示按目标能力投递，未验证的项进入预览。`required` 表示该项需要有效的 ACM 目标绑定。绑定缺失、配置损坏或已批准的内容有变化时，预览和启动报告装配错误。独立原生来源优先保留，无法核对的原生目录或版本用于预览诊断。`disabled` 或未选择的项不由 ACM 投递，原生独立注册由引擎管理。命名层按 ID 覆盖公共选择，源文件内的重复状态和大小写别名会报错。

`required` 的启动前检查证明装配映射或原生注册来源。后续服务启动、工具可用性和调用权限由引擎报告。Codex 沿用现有的 `hooks.require_native` 原生信任核验。Pi 和 Claude 在该要求生效时保留原工作目录、Hook 发现和原生信任，已有 Hook 仍由引擎原位加载。预览用 `nativeHookDiscovery: preserved` 表示保留原生发现。Pi 的 `--no-extensions`、Claude 的 `--settings` 和其他原生参数均原样透传。preview 标注其来源，具体加载及运行由引擎决定。指定某个必需 Hook 时使用逐项 `required`，并由设备绑定核对其具体原生目标。

## 设备绑定和原生目标

Pi 和 Claude 从 `device.toml` 的 `[roots].session-bindings` 获取 `<platform>-<engine>.toml`，按平台、引擎和列明的 ID 查找目标。`engine_version` 可记录曾验收的版本。`[roots].mcp` 指向原生 `mcp_servers` 定义根，各引擎可复用同一个本地 stdio 来源。

旁路验收通用发行时，可以在命令的环境里指定发行的 `bin` 路径和经设备固定的策略根及设备文件，然后使用同样的 `acm preview --env demogame --engine <engine>` 或 `acm --env demogame -- <engine>`。这样可以逐引擎验收范围明确的选择，不必替换默认安装或注册项目目录。

```toml
# device.toml 的局部配置
[roots]
mcp = "/absolute/verified/mcp"
session-bindings = "/absolute/verified/session-bindings"
```

```toml
# mcp/config.toml
[mcp_servers.godot-editor]
command = "/absolute/verified/bin/godot-mcp"
```

```toml
# session-bindings/linux-pi.toml
version = 1
engine_version = "1.11.0"

[mcp.godot-editor]
command_sha256 = "<reviewed SHA-256>"
exposure = "deferred"

[manual_skills.example-project-guide]
workspace = "/absolute/project"
file = "/absolute/project/skills/example-project-guide/SKILL.md"
sha256 = "<SHA-256 of the reviewed Skill>"

[hooks.session-audit]
extension = "audit.ts"
sha256 = "<SHA-256 of the approved native user extension>"
```

```toml
# session-bindings/linux-claude.toml
version = 1
engine_version = "2.1.357"

[mcp.godot-editor]
command_sha256 = "<reviewed SHA-256>"

[hooks.session-audit]
event = "UserPromptSubmit"
group = 0
handler = 0
sha256 = "<SHA-256 of the approved native user settings file>"
```

- **Pi 1.11.0，Linux。** 使用原生 `registerMcpServer()` 会话扩展。已注册的原生扩展同名目标保留。其余目标在首个模型请求前注册，原生用户和项目 `mcp.json` 始终优先。无法直接审计原生设置时，仍由 Pi 自己加载并解决冲突。可在设备绑定的 `manual_skills` 指定确切工作目录、技能路径和正文摘要，从默认模型索引省略对应条目。原生 `--skill` 参数及 `/skill:ID` 保留，工作目录、路径和内容摘要都必须匹配。Hook 通过已安装的用户扩展原位执行。
- **Claude Code 2.1.356 至 2.1.358，Linux。** 通过附加的 `--mcp-config` 投递。项目、用户或本地状态中的同名普通 MCP 定义优先，插件与 claude.ai 连接器使用原生独立名称。检测同名项只取本地配置结构，不读取凭据值。调用者提供 `--mcp-config` 或 `--strict-mcp-config` 时保留其选择。连接器开关、MCP 审批与运行权限由 Claude Code 原生处理。Hook 单独使用 `~/.claude/settings.json` 中经过审阅的原始事件、组号和处理器号，索引从零开始，整个文件摘要保护 matcher、处理器选项与排列顺序。新增或改变 Hook 原生信任需要先走 Claude 的正常审阅流程。
- **Codex 0.179.0 和 0.180.0，Linux。** 继续读取 `mcp/config.toml` 与已绑定的原生 Hook 来源。ACM 复用经核验的同名定义。Hook 信任依然按原生注册文件、事件、组号、处理器号与定义核验。普通 Git checkout 和可证明来源完整的标准 Linux linked worktree 共用这些检查。
- **Windows Codex。** 按调用选择装配公共层和命名 env。项目、系统和用户的原生配置由 Codex 原位加载，`preview` 标注发现的配置位置。ACM 继续核对自己投递的 Skill、Hook 和 MCP 来源。
- **Windows Pi 和 Claude。** 与 Linux 共用 env 装配逻辑、进程启动和原生参数透传。已有原生规则、Skill、Hook、连接器和 MCP 由引擎发现，旧 `win32DailyEnv` 字段仅为读取旧配置保留。Pi 的命名 env 可通过临时原生包选择可信 Skill，优先于可唯一确认的用户同名副本；项目同名或已有自定义技能筛选/包配置时不投递这种替换。旧版 Pi 没有结构化提示分段时，ACM 用 Pi 自身的格式化器只替换生成的技能索引，不改变手动命令或其他提示文本。独立指令仍需对应内容摘要批准。

Pi 和 Claude 首次投递使用设备已审阅的无参数绝对 stdio 程序。共享设备定义可附带 `env_vars`，其中只允许环境变量名，用于 Codex 原生白名单。Pi 和 Claude 继续使用原生子进程环境，由设备启动器决定转发哪些已有变量。内联凭据、认证 transport、来源不明的程序及未审阅文件留在原生层。核对时仅使用原生发现所需的结构，文字和数值配置内容不进入装配结果。临时文件只在该引擎进程生命周期内存在。回退时只从命名层撤回对应选择。原生配置、账号、Hook 信任和官方来源保持原位。

Codex 的标准 linked worktree 通过互认的注册指针识别关联主检出，供 ACM 核对自身投递来源使用。额外的原生项目配置和 Hook 由 Codex 加载。启动保留调用 cwd 和原生参数，由 Codex 决定项目是否受信。

Linux Claude Code 2.1.358 从标准 linked worktree 启动时，ACM 核对工作树和主 checkout 的互认指针。项目 `.mcp.json` 以当前检出为准，主 checkout 的 project-local 登记仍有优先权。主 checkout 单独的 `.mcp.json` 同名项作为范围提示。当前目录使用非标准链接，或由调用者传入原生 `--worktree` 改变启动目录时，MCP 不由 ACM 首次投递。Hook 信任的核对范围仍由原生入口决定。

原生参考：[Pi 扩展 API](https://pi.dev/docs/latest/extensions)、[Claude MCP](https://code.claude.com/docs/en/mcp)、[Claude Hook](https://code.claude.com/docs/en/hooks)、[Codex 配置](https://developers.openai.com/zh-Hans/docs/config-file/config-basic)。
