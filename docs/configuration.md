# ACM 配置与原生装配参考

普通 `acm --env NAME -- AGENT` 的启动和分发契约见 [env 设计](env-design.md)。旧式工作区授权适用于旧版策略、项目命令和专用迁移核对。资产来源、原生目录信任和 Hook 审批各自生效。

## 查找与设备信任

| 对象 | 优先顺序 |
| --- | --- |
| 公共 TOML | `--policy FILE`、`ACM_CONFIG_DIR/config.toml`、`~/.agents/acm/config.toml` |
| 命名 TOML | 公共文件同根的 `profiles/<name>.toml`，按显式名称定位 |
| 设备 TOML | `--device FILE`、`ACM_DEVICE_FILE`、显式实体配置根下已存在的 `device.toml`（兼容旧入口）、`${XDG_CONFIG_HOME:-$HOME/.config}/acm/device.toml` |

默认 ACM HOME 可作为**整目录软链**指向既有配置真源。Linux 和 macOS 下，使用经核对的绝对链接目标，并在外置设备 TOML 写相同的规范路径 `policyRoot`。ACM 核对链接所有者、链接终点和文件路径的写入权限。目标和入口均须位于已授权工作区及其 Git 根之外。内层 `config.toml`、`profiles/` 和具体 Profile 使用实体文件或目录。设备授权、凭据、缓存、锁和运行投影独立于共享配置根。只做静态预览时，读取整个链接根也需要固定目标的本机设备文件。

```toml
version = 1
platform = "linux"
policyRoot = "/existing/controlled/acm"
allowedWorkspaces = ["/authorized/workspace"]

[acmProfiles]
foo = ["/authorized/workspace"]

[roots]
rules = "/existing/rules-source"
instructions = "/existing/instructions-source"
skills-personal = "/existing/personal-library"
skills-third-party = "/existing/third-party-library"
mcp = "/existing/service-source"
subagents = "/existing/native-agent-source"
hooks = "/existing/native-hook-source"

[instructionApprovals]
"example.md" = "<sha256-of-the-exact-UTF-8-file>"
```

普通 v2 env 以显式名称选择，无需为每个名称登记工作区。设备 `version = 1` 独立于装配版本。仅使用规则或独立指令时才需要对应 `[roots]` 条目。只需要本机默认路径时可省略 `policyRoot`。操作者在设备配置中维护现有引擎直接入口、工作区和内容批准。Orca 的 Workspace ID 映射仅负责选择。

`[engines]` 只接受 `codex`、`pi` 和 `claude`。从旧版升级时，从 ACM 设备 TOML 的 `[engines]` 表和 Orca 映射的 `engines` 列表清理过时条目。独立 Notebook 账号仍通过 `codex-notebook` 入口选择。

Windows 的 env 选择与其他平台一致。旧设备文件中的 `win32DailyEnv` 仅为兼容读取保留，由命令行、项目 `.env` 或调用进程选择实际 env。标准启动和选择 env 均可省略设备文件。读取受信链接根、引用本机资产或批准独立指令时，仍使用相应设备数据。

## 知识库目录映射

使用 [ACM 多端安装与更新](deploy.md#多端安装与更新) 时，以设备实际的安装副本为参照。新装为 `~/.local/share/acm/assets/`，旧装可仍在 `~/.local/share/acm/vault/07_AI-Assets/`。设备配置使用实际绝对路径，`~/.agents/acm` 指向相应的 `acm/`。以下名称是知识库的维护约定，解析器从外置设备文件读取路径。

| 设备字段 | 维护位置或来源 |
| --- | --- |
| `policyRoot` | `acm/` 包含 `config.toml` 和 `profiles/<name>.toml` |
| `roots.rules` | `rules/`，公共 `rules.file = "AGENTS.md"`，工程指南在 `rules/guides/software-engineering.md` |
| `roots.instructions` | `instructions/` 中的独立 Markdown。批准依据为文件原始字节 |
| `roots.skills-personal`、`roots.skills-third-party` | `skills/personal/` 和 `skills/third-party/`，按 ID 定位整包 |
| `roots.subagents` | `agents/codex/` 的直接子文件，按原生 name 核对。含无法核对权限的外置角色列入问题清单并跳过装配 |
| `roots.mcp`、`roots.hooks` | 从 `mcp/codex/`、`hooks/codex/` 经 ACM 安装或更新时绑定设备路径，指向 `bindings/mcp/` 和 `bindings/hooks/`。强制 Hook 沿用原生注册和信任 |
| 工作流 | `workflows/task-execution/` 保存原件和依赖。独立 Markdown 暂无参数装配入口，不能当成已注册 Skill |

旧设备必须核对实际生效的用户规则。原生入口仍指向旧的两份规则时，合并配置的预览无法证明新规则已经实际生效。不得通过会话写入共享覆盖文件解决冲突。已有工作区权限、原生 `-p` 和官方能力保持独立。

## 维护和命令

共享 TOML 声明 `version = 2`。用 `acm init` 生成公共模板，用 `acm init --env NAME` 生成命名模板。两层都可在文件顶部填写用于预览的 `description`。命名 TOML 继承公共层的版本，只写需要覆盖的能力。同类同 ID 由命名层覆盖，空列表不会清除公共项。同 ID 的重复声明按出现顺序由最后一项决定。配置中无效的名称格式会报告解析错误。公共层与名为 `default` 的文件需要分别选择。兄弟文件错误不会阻断按单个名称加载。必需 Hook 从公共层继承后不能取消。两层均未声明的能力可继续按原生机制发现。

技能用途写在声明附近的 `[skills.descriptions]` 表中，键是 Skill ID，值是一行最多 160 个字符的短句。共享用途维护一份，后加载的 env 可按同一 ID 改写用途。仅覆盖调用方式时会沿用已继承的用途。空白、多行和其他无效说明会被忽略。

```toml
[skills]
explicit = ["release-notes"]

[skills.descriptions]
release-notes = "从已核对的改动整理面向用户的发布说明。"
```

MCP 服务可以在同一文件的 `[mcp.descriptions]` 表中维护用途，键为服务 ID，值与技能用途采用相同的长度和继承规则。

```toml
[mcp]
enabled = ["docs_search"]

[mcp.descriptions]
docs_search = "搜索项目文档与操作手册。"
```

`acm preview` 默认显示规则、独立指令及完整的 Skill、MCP 和 Hook 列表。`acm desc NAME --skills --mcp` 采用相同的用途优先级。未配置技能用途时可读取可核对的 `SKILL.md` 头部简介。预览使用已有说明，缺少说明时显示 `No description available`。用途仅进入人读列表，机器输出、会话装配与上下文体积仍沿用原有数据。

| 意图 | 操作 |
| --- | --- |
| 查询或比较声明 | `acm preview`、`acm preview --env foo`。静态预览标记 `simulation: true`、`executionAllowed: false`。|
| 核对来源及适配结果 | `acm preview --env foo codex --json -- -p dev`。检查 `assembly`、`native.selection`、`issues` 和 `digest`。无问题的 `native.status: candidate` 表示静态装配候选。 `doctor` 额外调用隔离的 `--version`。|
| 使用当前 env 开启会话 | `acm --env foo -- codex -p dev`。ACM 使用已核对的装配项，原生引擎处理 profile 与工作区。要用摘要保护显式会话写入，可运行 `acm apply --engine codex --env foo --expect DIGEST`。|
| 采用、覆盖或禁用能力 | 编辑公共文件或选定命名文件的对应状态列表。更换规则或显式指令时分别编辑 `rules.file` 或 `instructions.file`。|
| 更新同一资产 | 维护其既有原件。ID 和引用路径稳定时无需改 Profile。独立指令新增投影或内容变更需要按原始字节更新设备批准。原生 Hook 定义变化由原生信任机制处理。|
| 查询技能安装目标 | `acm asset-path --kind third-party --id example-skill` 或 `--kind personal`。响应含 `kind`、`id`、`root`、`destination`、`exists`，查询自身不写文件。|

首个 `--` 后的程序接收原样的原生参数，包含 `-p dev`、配置覆盖、工作区、审批和恢复选项。ACM 名称由 `--env` 选择。用 `acm preview codex -- -p dev` 查看原生 profile 的来源标注。引擎和用户决定原生配置、信任、Hooks、沙箱和权限。

### Codex 账号、原生配置与 ACM 能力

调用方用既有原生入口选择账号和状态根。Codex 的 `-p NAME` 选择该状态根内的命名配置。ACM 的 `--env NAME` 选择本次工作的能力，这三种选择各自生效。同名入口、env 或命名配置仍须分别核对。

独立状态根保留各自的登录、会话、记忆与 Hook 信任。原生入口与参数决定实际使用的账号、状态根、有效配置与审批。

共享和命名 TOML 可以在没有 Codex 的设备上用 `acm preview` 检查。共享入口只读取 `config.toml`，命名入口另外读取指定的一个文件。只有安装校验和注册表列表会枚举所有 Profile。用 `acm diff --engine codex --against SESSION` 可对照已保存的规则、独立指令、技能、MCP、角色、工作流和 Hook 选择。旧会话缺少选择快照时显示 `previous: "unrecorded"`。

Codex 资产分发中的 Hook 模板可用 `command = 'python3 "__NATIVE_HOOK_SCRIPT__(guards/check.py)"'` 指定脚本。路径相对于同一资产包内的 `hooks/personal/`，只接受包里的实体 Python 文件。旧单脚本占位符仍可用于现有资产和备份。生成设备绑定后，Hook 仍需经过原生信任核对。

在 Linux 上，可以用 [`hooks.managed`](managed-hooks.md) 让 ACM 按引擎、事件和匹配组投递必需 Hook。适配范围为 Codex 0.180.0、Claude Code 2.1.358 和 Pi 1.11.0。

## Codex 0.178.0 的适配范围

| 请求 | 当前适配 |
| --- | --- |
| `rules.file` | 以设备 `[roots].rules` 指向的既有根为基准，核对引用的整份 AGENTS.md 与 Codex 原生用户规则入口是同一文件，并检查 override、预算及重复。规则由 Codex 原生加载。引用另一份尚未处于有效入口的 AGENTS.md 时，preview 和 doctor 标注该装配缺口。|
| `instructions.file` | 独立 Markdown 以 `[roots].instructions` 为基准。原生 `developer_instructions` 和文件完全一致时复用；无冲突时，逐内容批准后用原生开发者指令通道传递原始文本。本地进程参数中可见该文本，应只引用指令。遇到已有指令冲突、缺文件或与 AGENTS 重复时，跳过该指令并报告。知识库提供三份独立原件，设备内容审批另行核对。|
| `skills.visible/explicit/disabled` | 核对唯一、可信、原生已发现的个人入口与原生路径禁用、显式 sidecar 规则。禁用支持安全的会话级路径增量。原生禁用、明确启用冲突、官方或插件同名、来源歧义及调用模式不匹配均列入诊断，跳过对应 ACM 装配。|
| `mcp.enabled/disabled` | 可复用有效原生定义，也可从设备 `[roots].mcp` 下既有原生 `config.toml` 的 `mcp_servers` 按 ID 装配会话级 stdio 服务。所选启用服务由 Codex 按 `required=true` 做会话启动核对。首次装配支持绝对命令、环境变量名称和工具限制，不接受内联凭据或未验证的传输/策略字段。未原生加载的可选服务可在命名层省略；已有原生启用服务不会被 ACM 压制。|
| `subagents.enabled/disabled` | 可复用原生 `agents/*.toml` 或 `agents.<id>.config_file` 定义，也可从设备 `[roots].subagents` 按 `name` 为单次会话引用原件。Linux 允许已审核原件保留 `read-only` 或 `workspace-write` 的 `sandbox_mode` 字段，由 Codex 继承父会话的权限并解释角色文件。相同的原生项目定义优先，不重复投递。内容不同则报告冲突。只有移除旧的原生用户登记后，未选择项才会从该发现入口消失。 |
| `workflows.explicit/disabled` | 当前只支持已有同 ID、由原生显式 Skill 提供入口的工作流。单独的 Markdown 工作流没有等价的 Codex CLI 按名加载入口，预览和 doctor 会标注该装配缺口。|
| `hooks.require_native` | 核对本机原生用户层 hooks.json 和当前默认/命名 TOML 的现有命令 Hook 注册，以及按定义、事件、匹配器和位置验证的原生信任。无法核对的定义、变更、禁用或重复注册列入诊断。ACM 保留原生注册、审批和加载顺序。|
| `hooks.enabled/disabled` | ID 对应既有原生命令中唯一绝对脚本路径的 basename 去扩展名。设备 `[roots].hooks` 指向既有原生 `config.toml` 或 `hooks.json` 的父目录。只有确认原生命令脚本身份、事件、分组及现有会话信任的可选项才投影，命名 `disabled` 省略尚未原生注册的可选项。原生已注册保护始终保留。|

下面的合成公共配置从已存在的 Hook 源选择 `example_gate.py`。命名配置可独立省略该项，公共层约束继续生效。

```toml
# config.toml
version = 2
[hooks]
require_native = true
enabled = ["example_gate"]
```

```toml
# profiles/foo.toml
[hooks]
disabled = ["example_gate"]
```

新增可选 Hook 的会话投影由 Codex 的 SessionFlags 源发现，信任绑定其精确事件、组位置和定义。第一次出现、变化或重排时，如果缺少原生信任，ACM 会跳过该项投影并继续启动。`native.selection.hooks.nativeReview` 标记需审阅的事件和位置。含多个处理器的可选分组和同名定义会被标注，原生注册位置由 Codex 管理。正常审阅、退出、重新预览和一次性迁出见 [Codex 迁出演练](codex-native-migration.md)。

ACM 装配计划按调用目录定位引用和同名资产，Linux Codex 适配支持标准 linked worktree。原生参数仍按原样传给 Codex，由 Codex 解析工作目录、配置层与目录信任。参见 [会话绑定](native-session-bindings.md)。插件、项目及其他独立发现的能力继续由引擎管理。原生入口参考 [Codex AGENTS.md](https://learn.chatgpt.com/docs/agent-configuration/agents-md)、[Codex 原生 Hook](https://learn.chatgpt.com/docs/hooks)、[Codex 配置参考](https://learn.chatgpt.com/docs/config-file/config-reference)。

Codex 的 `acm doctor` 在同名选择遇到多个已核对来源时列出其作用域和文件。`--json` 中对应 `nativeSources`。同名来源可能是原生项目优先或可信库复用，启动问题仍以独立的 `issues` 为准。

## 第三方技能与隔离验证

先审查上游来源、版本、许可、脚本与依赖。仅入库时不创建发现链接。已经审查并明确要在 Linux、macOS 或 Windows 设备安装使用时，先把原件放到查询返回的目录，再执行第二条命令。

```sh
acm asset-path --kind third-party --id example-skill
acm link-skill --kind third-party --id example-skill
```

`link-skill` 只创建用户级同名目录链接。已有相同目标时返回 `created: false`。不同目标、名称不符、跨库重名和内置保留项会阻断。安装会影响其他使用此目录的原生入口。仅一个 Profile 需要时，在公共层明确禁用、目标层按 ID 覆盖。回退只移除本次创建且仍指向原件的链接，保留原件与原有入口。

使用设备授权的 `skills-third-party` 和 `acm asset-path --kind third-party --id example-skill` 核对安装目标。只安装时保持 Profile TOML 原样。需要分配时再修改公共层或指定 Profile。

### 技能发现与重启

Windows x64 使用登录账户的用户级技能目录与 Codex 状态根下的技能目录。修改进程的 USERPROFILE 无法隔离账户级技能。显式安装使用 NTFS 目录联接。原生已有同名副本或两个不同的个人入口时，先核对来源，ACM 不覆盖旧文件。独立 Markdown 工作流需另有经验证的同名显式 Skill 入口。

1. **确认原生发现。** Codex 可通过 `~/.agents/skills/<id>/SKILL.md` 发现技能，包括指向可信原件的固定目录软链。安装时核对来源和重名，切换 Profile 时保持链接不变。直接运行 `codex` 也可能发现这些技能，其行为由 Codex 管理。
2. **重新启动会话。** 新增 Skill 或修改装配选择后，退出需要更新的会话，用 `acm -- codex` 加载公共配置，或用 `acm --env foo -- codex` 叠加 `profiles/foo.toml`。ACM 每次启动重新计算选择，无需向运行中的会话热加载。原生目录刷新不会重新计算 ACM 的启动参数。
3. **核对结果。** 配置可信设备文件后，用 `acm preview --env foo codex` 核查来源和冲突，再在新会话核对技能是否按预期可见或可显式调用。公共层预览省略 `--env foo`。两层均未声明的技能可能沿用原生状态，需要禁用时明确列入 `skills.disabled`。

**当前版本限制。** ACM 只为已发现的 Codex Skill 设定会话选择。遇到 `nativeDiscovery: "missing"` 时，先检查原生入口及其指向的原件。仅重启或指定 `enabled=true` 无法让 Codex 扫描任意库目录。`asset-path` 只查询目标。扫描目录只接受指向可信库同名技能的已核实固定链接，整库链接、越界和指向库的异名链接仍会被拒绝。

```sh
node --test test/assembly-only.test.mjs
python3 scripts/codex-hook-workflow-probe.py
```

第一条在临时 HOME 建立合成 AGENTS、独立指令、技能及设备授权，以模拟引擎核对最终 argv、环境、越权和回收。第二条使用本机 Codex 0.178.0、Python pexpect 和 libseccomp，在临时 HOME 及禁外网进程里核对规则渲染、Hook 信任、首次选用与隔离、外置子 Agent 渲染及第三方目录的发现边界。探针不调用模型。

## v1 策略迁移

公共策略使用 `version = 2`。`profiles/NAME.toml` 只写命名 env 的差异。旧的 `--project`、`--role`、`--acm-profile` 和分隔符前的 `--profile` 已退役。使用 `--env NAME` 或由调用方配置 `ACM_ENVS`。分隔符之后的 Codex `-p` 和 `--profile` 仍由 Codex 解析。设备文件的 `version = 1` 不变。

项目和角色条件由调用方选择命名 env。Skill 选择使用稳定 ID，独立指令使用一个文件引用。旧依赖图、片段合并和 `codexContracts` 随 v1 停用。当前用法见 [v2 示例](../examples/config.toml)，旧政策和探针见 [v1 归档](history/v1/README.md)。旧 JSON 与同名 TOML 仍不能并用。

### Codex 角色重名排查

Codex 递归扫描用户和项目的 `agents/` 目录。每个角色名只保留一个原生文件入口。即使顶层和子目录的两个链接指向同一个文件，Codex 也会发出重名警告。用 `acm doctor --engine codex` 核对入口，迁移时把旧链接备份到扫描目录之外。设备资产库仅从顶层选择角色原件。修复后重新启动会话即可。

### Windows 原生 CLI 复验

Windows 从技能目录联接读取跨目录的相对文件链接时，可能在用户目录下找错共享文件。安装和更新时，ACM 将 `skills/` 与 `rules/` 内已核验的文件链接按同一版快照中的目标内容写成普通文件，并把链接文本记入收据的 `expanded`；从 Windows 保留的上一版回退时据此恢复同一摘要。知识库仍维护单份原件。更新共享引用后运行 `acm update` 并重新启动会话。

在 Windows x64 上使用 Codex CLI 0.179.0（兼容已验证的 0.177.4）。用 `node --test test/distribution.test.mjs` 检查本地安装、目录联接和回退。用 `node scripts/windows-native-probe.mjs C:\` 在指定的可写父目录下创建随机测试目录。可以替换为其他本机目录，祖先路径应无额外 Codex 配置。测试需要本机 Python 3.11+，审计脚本使用的解释器绝对路径不能含空格。

探针以临时配置启动真实 CLI，用原生提示词渲染核对公共层、命名层与独立 `-p`。它通过本机诊断接口读取角色定义、检查技能列表、触发临时 Hook、调用本地测试 MCP。仅测试目录内模拟已审批状态，改动定义后再次确认该项投影被省略。登录账户已有的 Skill 仍可能被发现。该测试不替用户批准真实 Hook，也不执行真实子任务、连接业务 MCP 或请求模型。
