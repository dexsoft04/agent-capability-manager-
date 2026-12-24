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

`enabled` 表示按目标能力投递，未验证的项进入预览和启动提示。`required` 表示在此会话中启用，目标缺失、版本不匹配、同名来源冲突或调用参数使来源不可核对时，预览和启动返回失败。`disabled` 或未选择的项不由 ACM 投递，原生独立注册仍由引擎管理。命名层按 ID 覆盖公共选择，源文件内的重复状态和大小写别名会报错。跨平台复用的是这些 ID 和选取语义。

`required` 的启动前检查证明装配映射或原生注册来源。后续服务启动、工具可用性和调用权限由引擎报告。Codex 沿用现有的 `hooks.require_native` 原生信任核验。Pi 和 Claude 在该要求生效时保留原工作目录、Hook 发现和原生信任，已有 Hook 仍由引擎原位加载。预览用 `nativeHookDiscovery: preserved` 表示保留原生发现。会改变 Hook 来源或项目上下文的参数会阻断，例如 Pi 的 `--no-extensions` 和 Claude 的 `--settings`。只改变 Skill 或 MCP 来源的选项仍按各自能力的约束处理。指定某个必需 Hook 时使用逐项 `required`，并由设备绑定核对其具体原生目标。

## 设备绑定和原生目标

Pi 和 Claude 的候选实现从 `device.toml` 的 `[roots].session-bindings` 获取 `<platform>-<engine>.toml`，仅对该平台、匹配版本和列明的 ID 生效。`[roots].mcp` 继续指向原生 `mcp_servers` 定义根，各引擎可复用同一个本地 stdio 来源。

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

- **Pi 1.11.0，Linux。** 使用原生 `registerMcpServer()` 会话扩展。以 native namespace 规则比较 ID，项目及用户同名定义保留且 ACM 不再注册。动态包、资源规则、自定义扩展或 caller 提供的额外 MCP 或扩展入口使新增来源无法闭合时，省略可选投递或阻断必需项。Hook 通过已安装的用户扩展原位执行。绑定只核对其内容和可发现位置，项目来源仍受 Pi 原生信任管理。
- **Claude Code 2.1.356 和 2.1.357，Linux。** 通过附加的 `--mcp-config` 投递，遇到独立同名定义保留原生层。因为 CLI 参数原本会覆盖同名项目定义，存在插件、受管策略、连接器来源或另外的 CLI 加载入口而无法证明唯一性时，省略可选投递或阻断必需项。只有调用者已经通过 `ENABLE_CLAUDEAI_MCP_SERVERS=false` 选择本地连接器范围且其余来源允许核对，才继续读取混合状态文件中的 MCP 名称。ACM 保留调用者的环境值。Hook 单独使用 `~/.claude/settings.json` 中经过审阅的原始事件、组号和处理器号，索引从零开始，整个文件摘要保护 matcher、处理器选项与排列顺序。新增或改变 Hook 原生信任需要先走 Claude 的正常审阅流程。
- **Codex 0.179.0 和 0.180.0，Linux。** 继续读取 `mcp/config.toml` 与已绑定的原生 Hook 来源。ACM 复用经核验的同名定义。Hook 信任依然按原生注册文件、事件、组号、处理器号与定义核验。普通 Git checkout 和可证明来源完整的标准 Linux linked worktree 共用这些检查。
- **Windows Codex 0.180.0 x64。** 默认入口可按设备授权保留仅含审批、沙箱和通知的项目原生 TOML。设备所有者在外置 `device.toml` 根表中用 `win32DailyEnv = "demogame"` 指定唯一获准的 ACM env，并保留可信 `policyRoot` 绑定。`demogame` 是示例名称。程序核对项目文件摘要，并用同一 cwd 和原生装配启动参数从直连 EXE 查询 Hook 与 Skill 目录。启动前核对 Hook 来源、事件、位置和信任，以及既有用户 Skill 的路径和启用状态。原生配置、审批和通知由 Codex 原位加载。
- **Windows Pi 0.84.2 和 Claude 2.1.357。** 同一设备选择只追加经内容摘要批准的指令。原生规则、Skill、Hook、连接器和 MCP 保留在原位。逐项必需 Hook 或 MCP 缺少 Windows 等价投递时会阻断。缺省 `win32DailyEnv` 时，按常规模式处理。Linux 的会话扩展和 MCP 接入不用于此入口。

MCP 首次投递限定为设备已审阅的无参数绝对 stdio 程序。外置执行参数、内联凭据、认证 transport、来源不明的程序及未审阅文件留在原生层。核对时仅使用原生发现所需的结构，文字和数值配置内容不进入装配结果。临时文件只在该引擎进程生命周期内存在。回退时移除新候选入口，或只从候选的命名层撤回对应选择。原生配置、账号、Hook 信任和官方来源保持原位。

Linux Codex 的标准 linked worktree 通过互认的注册指针识别关联主检出，仅用于排除 ACM 投递来源及检查原生层冲突。Git 配置、目录属主和组写权限由 Git 与原生引擎管理。自定义项目发现、额外的项目 Hook、无法辨认的指针布局或主检出有其他配置及 Skill 来源时，ACM 报告无法核对的装配范围。启动始终把原 cwd 和所选原生 profile 交给 Codex，由 Codex 决定项目是否受信。

原生参考：[Pi 扩展 API](https://pi.dev/docs/latest/extensions)、[Claude MCP](https://code.claude.com/docs/en/mcp)、[Claude Hook](https://code.claude.com/docs/en/hooks)、[Codex 配置](https://developers.openai.com/zh-Hans/docs/config-file/config-basic)。
