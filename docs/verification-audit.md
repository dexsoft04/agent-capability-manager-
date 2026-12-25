# ACM 校验审计

以提交 `11906571ef8f06a0b0083e100f7cb7634fed5aa7` 为审计基线。按 JavaScript 调用表达式统计，一条多行调用只计一次。清单覆盖 CLI、核心模块、Orca 插件、安装器和维护脚本。调用锚点固定在审计基线，方便查阅已删除或搬迁的代码。`requireThat` 的函数定义不计入，委托给它的通用包装函数各计一次。

共 292 处调用，其中 CLI 和核心模块 230 处。引擎或原生运行时要求 4 处，ACM 自加 285 处，待核 3 处。本步删除 1 处直接调用及两处原生启动对工作区防护函数的调用。此处统计口径与后续 v1 清理分别记录。

[D-26](decisions.md) 适用于 `acm [--env NAME] -- PROGRAM` 后面的原生参数与引擎信任决策。配置文件、启动变量、已选资产和 ACM 生成的会话继续按自己的规则核对。Orca 插件对已有复杂命令采用原有事件透传策略。工作树检查用于核对 ACM 装配来源，交互信任仍由引擎处理。

## 调用点

### `bin/acm.mjs`

| 调用 | 校验内容 | 归类 | 处理与依据 |
| --- | --- | --- | --- |
| [10](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/bin/acm.mjs#L10) | 需要 Node.js 22 或更新版本 | ACM 自加 | 保留。ACM 运行时或工具自身契约。 |

### `core/adapters.mjs`

| 调用 | 校验内容 | 归类 | 处理与依据 |
| --- | --- | --- | --- |
| [73](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/adapters.mjs#L73) | 只接受一个非选项、非 @ 文件的单行 prompt | ACM 自加 | 保留。显式 ACM 管理参数与适配器选择。 |
| [167](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/adapters.mjs#L167) | &#96;${engine} --version 离线探测未返回可信版本&#96; | 待核 | 保留。ACM 的版本回执解析有独立规则，各发行版的输出范围未穷尽。 |
| [227](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/adapters.mjs#L227) | 未知引擎 | ACM 自加 | 保留。显式 ACM 管理参数与适配器选择。 |

### `core/assembly.mjs`

| 调用 | 校验内容 | 归类 | 处理与依据 |
| --- | --- | --- | --- |
| [15](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/assembly.mjs#L15) | &#96;${label} 含无效字段&#96; | ACM 自加 | 保留。ACM env TOML 及配置合并。 |
| [22](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/assembly.mjs#L22) | &#96;${label} must be a TOML table.&#96; | ACM 自加 | 保留。ACM env TOML 及配置合并。 |
| [27](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/assembly.mjs#L27) | &#96;${label} has an invalid or case-conflicting variable name.&#96; | ACM 自加 | 保留。ACM env TOML 及配置合并。 |
| [31](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/assembly.mjs#L31) | &#96;${label} must map each variable to an agent-key group/entry reference.&#96; | ACM 自加 | 保留。ACM env TOML 及配置合并。 |
| [34](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/assembly.mjs#L34) | &#96;${label} cannot contain NUL values.&#96; | ACM 自加 | 保留。ACM env TOML 及配置合并。 |
| [37](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/assembly.mjs#L37) | &#96;${label} requires a valid agent_key group/entry reference. PATH requires a plain string.&#96; | ACM 自加 | 保留。ACM env TOML 及配置合并。 |
| [57](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/assembly.mjs#L57) | Public and named launch variables use conflicting casing. | ACM 自加 | 保留。ACM env TOML 及配置合并。 |
| [71](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/assembly.mjs#L71) | 装配配置需要 version = 2 | ACM 自加 | 保留。ACM env TOML 及配置合并。 |
| [79](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/assembly.mjs#L79) | &#96;${label}.${kind}.file 需要有效的相对 Markdown 路径&#96; | ACM 自加 | 保留。ACM env TOML 及配置合并。 |
| [83](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/assembly.mjs#L83) | &#96;${label}.hooks.require_native 需要布尔值&#96; | ACM 自加 | 保留。ACM env TOML 及配置合并。 |
| [92](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/assembly.mjs#L92) | &#96;${label}.${kind}.${mode} 需要有效的 ID 列表&#96; | ACM 自加 | 保留。ACM env TOML 及配置合并。 |
| [96](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/assembly.mjs#L96) | &#96;${label}.${kind} 中 ID 重复或状态冲突：${id}&#96; | ACM 自加 | 保留。ACM env TOML 及配置合并。 |
| [127](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/assembly.mjs#L127) | &#96;${kind} 跨层 ID 大小写冲突：${id}&#96; | ACM 自加 | 保留。ACM env TOML 及配置合并。 |

### `core/cli-operations.mjs`

| 调用 | 校验内容 | 归类 | 处理与依据 |
| --- | --- | --- | --- |
| [36](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/cli-operations.mjs#L36) | 技能 ID 需要安全的目录名 | ACM 自加 | 保留。ACM 运行时或工具自身契约。 |
| [38](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/cli-operations.mjs#L38) | 设备 TOML 版本或平台无效 | ACM 自加 | 保留。ACM 运行时或工具自身契约。 |

### `core/cli-parse.mjs`

| 调用 | 校验内容 | 归类 | 处理与依据 |
| --- | --- | --- | --- |
| [21](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/cli-parse.mjs#L21) | Use acm init or acm init --env NAME. | ACM 自加 | 保留。ACM 命令行语法。 |
| [26](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/cli-parse.mjs#L26) | -- 后只接受一个 prompt，或用 preview --engine 标注原生参数 | ACM 自加 | 保留。ACM 命令行语法。 |
| [33](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/cli-parse.mjs#L33) | 仅 Codex 选择命令接受一次引擎 profile 选项 | ACM 自加 | 保留。ACM 命令行语法。 |
| [35](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/cli-parse.mjs#L35) | 引擎 profile 名须为安全的单段文件名，不能传路径 | ACM 自加 | 保留。ACM 命令行语法。 |
| [41](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/cli-parse.mjs#L41) | 不再接受 --bot；请审阅旧 Bot 覆盖/限制后改选 --env 或 --project。见 docs/configuration.md | ACM 自加 | 保留。ACM 命令行语法。 |
| [42](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/cli-parse.mjs#L42) | 不支持或重复的命令参数 | ACM 自加 | 保留。ACM 命令行语法。 |
| [45](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/cli-parse.mjs#L45) | &#96;--${key} 缺少参数&#96; | ACM 自加 | 保留。ACM 命令行语法。 |
| [51](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/cli-parse.mjs#L51) | &#96;${action} requires --${key}&#96; | ACM 自加 | 保留。ACM 命令行语法。 |
| [62](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/cli-parse.mjs#L62) | &#96;${action} requires a valid name&#96; | ACM 自加 | 保留。ACM 命令行语法。 |
| [69](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/cli-parse.mjs#L69) | Unsupported or repeated option | ACM 自加 | 保留。ACM 命令行语法。 |
| [72](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/cli-parse.mjs#L72) | &#96;--${key} requires an argument&#96; | ACM 自加 | 保留。ACM 命令行语法。 |
| [76](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/cli-parse.mjs#L76) | --names, --long and --json cannot be used together | ACM 自加 | 保留。ACM 命令行语法。 |
| [77](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/cli-parse.mjs#L77) | --origin must be self, third-party, plugin, or official | ACM 自加 | 保留。ACM 命令行语法。 |
| [79](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/cli-parse.mjs#L79) | Check accepts codex, pi, or claude. | ACM 自加 | 保留。ACM 命令行语法。 |
| [81](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/cli-parse.mjs#L81) | --yes and --dry-run cannot be used together | ACM 自加 | 保留。ACM 命令行语法。 |
| [83](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/cli-parse.mjs#L83) | &#96;${action} requires ${option.name}&#96; | ACM 自加 | 保留。ACM 命令行语法。 |
| [89](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/cli-parse.mjs#L89) | Native arguments must be strings without NUL characters. | ACM 自加 | 删除。CLI 从进程接收字符串 argv，分隔符后按原样交给原生程序。 |
| [106](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/cli-parse.mjs#L106) | Expected acm [--quiet] [--env NAME] -- PROGRAM [native arguments...]. | ACM 自加 | 保留。ACM 命令行语法。 |
| [121](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/cli-parse.mjs#L121) | Ordinary programs accept --env NAME and --quiet before --. | ACM 自加 | 保留。ACM 命令行语法。 |
| [132](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/cli-parse.mjs#L132) | 首个 -- 之前只能使用 ACM 启动选项；原生参数请放在 AGENT 之后 | ACM 自加 | 保留。ACM 命令行语法。 |
| [135](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/cli-parse.mjs#L135) | &#96;${flag} 缺少 ACM 参数&#96; | ACM 自加 | 保留。ACM 命令行语法。 |

### `core/cli-plan.mjs`

| 调用 | 校验内容 | 归类 | 处理与依据 |
| --- | --- | --- | --- |
| [35](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/cli-plan.mjs#L35) | opts.entry ? 'The selected entry could not be verified as this engine.' : 'The native wrapper could not be verified in the launch environment.' | ACM 自加 | 保留。ACM 配置解析与执行选项。 |
| [105](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/cli-plan.mjs#L105) | --project 和 --env 不能并用 | ACM 自加 | 保留。ACM 配置解析与执行选项。 |
| [106](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/cli-plan.mjs#L106) | --expect 需要预览中的 64 位 SHA-256 | ACM 自加 | 保留。ACM 配置解析与执行选项。 |
| [108](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/cli-plan.mjs#L108) | --alias 仅用于静态模拟；本机真实工作区按规范路径匹配 | ACM 自加 | 保留。ACM 配置解析与执行选项。 |
| [109](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/cli-plan.mjs#L109) | 引擎 profile 仅用于本机 Codex，不参与静态预览 | ACM 自加 | 保留。ACM 配置解析与执行选项。 |
| [127](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/cli-plan.mjs#L127) | 装配/运行需要 --engine 和可信设备 TOML | ACM 自加 | 保留。ACM 配置解析与执行选项。 |
| [156](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/cli-plan.mjs#L156) | 启动前配置根或设备授权已改变 | ACM 自加 | 保留。ACM 配置解析与执行选项。 |
| [160](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/cli-plan.mjs#L160) | 启动前公共或命名配置已改变 | ACM 自加 | 保留。ACM 配置解析与执行选项。 |
| [161](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/cli-plan.mjs#L161) | The project launch environment changed before launch. | ACM 自加 | 保留。ACM 配置解析与执行选项。 |
| [163](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/cli-plan.mjs#L163) | The native wrapper changed before launch. | ACM 自加 | 保留。ACM 配置解析与执行选项。 |
| [166](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/cli-plan.mjs#L166) | The native Pi and Claude entry uses the current directory and accepts --env. | ACM 自加 | 保留。ACM 配置解析与执行选项。 |

### `core/cli-start.mjs`

| 调用 | 校验内容 | 归类 | 处理与依据 |
| --- | --- | --- | --- |
| [33](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/cli-start.mjs#L33) | Use acm init --env NAME with a single valid env name. | ACM 自加 | 保留。ACM 运行时或工具自身契约。 |

### `core/codex-assembly.mjs`

| 调用 | 校验内容 | 归类 | 处理与依据 |
| --- | --- | --- | --- |
| [13](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/codex-assembly.mjs#L13) | Invalid MCP name | ACM 自加 | 保留。ACM 的 Codex 装配定义。 |
| [26](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/codex-assembly.mjs#L26) | Duplicate Codex participant target | ACM 自加 | 保留。ACM 的 Codex 装配定义。 |
| [32](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/codex-assembly.mjs#L32) | Conflicting Codex dependencies | ACM 自加 | 保留。ACM 的 Codex 装配定义。 |

### `core/codex-bindings.mjs`

| 调用 | 校验内容 | 归类 | 处理与依据 |
| --- | --- | --- | --- |
| [7](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/codex-bindings.mjs#L7) | reason（DISTRIBUTION，由调用者提供条件或细节） | ACM 自加 | 保留。ACM 的原生绑定投影。 |

### `core/codex-hooks.mjs`

| 调用 | 校验内容 | 归类 | 处理与依据 |
| --- | --- | --- | --- |
| [8](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/codex-hooks.mjs#L8) | reason（NATIVE_HOOKS，由调用者提供条件或细节） | ACM 自加 | 保留。ACM 对原生 Hook 的只读核对。 |

### `core/codex-selection.mjs`

| 调用 | 校验内容 | 归类 | 处理与依据 |
| --- | --- | --- | --- |
| [9](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/codex-selection.mjs#L9) | message（NATIVE_SELECTION，由调用者提供条件或细节） | ACM 自加 | 保留。ACM 的 Codex 选择和匹配。 |

### `core/codex-skill-rules.mjs`

| 调用 | 校验内容 | 归类 | 处理与依据 |
| --- | --- | --- | --- |
| [9](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/codex-skill-rules.mjs#L9) | 无法核对技能 SKILL.md frontmatter | ACM 自加 | 保留。ACM 能安全复用的原生 Skill 规则子集。 |
| [14](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/codex-skill-rules.mjs#L14) | &#96;SKILL.md ${key} 必须是唯一布尔字段&#96; | ACM 自加 | 保留。ACM 能安全复用的原生 Skill 规则子集。 |
| [24](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/codex-skill-rules.mjs#L24) | skills.config 必须匹配唯一的已安装个人来源，不改官方、插件或项目技能 | ACM 自加 | 保留。ACM 能安全复用的原生 Skill 规则子集。 |
| [27](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/codex-skill-rules.mjs#L27) | skills.config 路径或技能名称有歧义 | ACM 自加 | 保留。ACM 能安全复用的原生 Skill 规则子集。 |
| [36](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/codex-skill-rules.mjs#L36) | &#96;技能 ${f.name} 已被原生禁用；enabled=true 不会重新启用&#96; | ACM 自加 | 保留。ACM 能安全复用的原生 Skill 规则子集。 |
| [37](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/codex-skill-rules.mjs#L37) | &#96;技能 ${f.name} 的 SKILL.md disable-model-invocation 与 agents/openai.yaml policy.allow_implicit_invocation 不一致或 Codex 限制缺失；请先审核原件&#96; | ACM 自加 | 保留。ACM 能安全复用的原生 Skill 规则子集。 |
| [39](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/codex-skill-rules.mjs#L39) | &#96;技能 ${f.name} 的 enabled=false 会改变既有等价基线；此合同不裁剪技能&#96; | ACM 自加 | 保留。ACM 能安全复用的原生 Skill 规则子集。 |
| [40](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/codex-skill-rules.mjs#L40) | &#96;技能 ${f.name} 有原生启用规则，不能覆盖&#96; | ACM 自加 | 保留。ACM 能安全复用的原生 Skill 规则子集。 |

### `core/config.mjs`

| 调用 | 校验内容 | 归类 | 处理与依据 |
| --- | --- | --- | --- |
| [24](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/config.mjs#L24) | 普通 Profile 只叠加能力；旧项目/角色/工作区限制请在调用方或专用迁移策略中显式迁移，不能自动丢弃 | ACM 自加 | 保留。ACM 策略、设备及配置加载。 |
| [31](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/config.mjs#L31) | &#96;${where} 含旧 Bot 配置；请先对照旧覆盖和限制，显式迁移到项目/角色/Profile，Orca 仅映射到选定环境。见 docs/configuration.md&#96; | ACM 自加 | 保留。ACM 策略、设备及配置加载。 |
| [37](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/config.mjs#L37) | ACM 配置根必须是本机绝对路径 | ACM 自加 | 保留。ACM 策略、设备及配置加载。 |
| [44](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/config.mjs#L44) | The ACM env config root is a broken link. | ACM 自加 | 保留。ACM 策略、设备及配置加载。 |
| [55](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/config.mjs#L55) | 设备 TOML 必须使用本机绝对路径 | ACM 自加 | 保留。ACM 策略、设备及配置加载。 |
| [73](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/config.mjs#L73) | &#96;配置无效：${where}&#96;（INVALID，由调用者提供条件或细节） | ACM 自加 | 保留。ACM 策略、设备及配置加载。 |
| [115](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/config.mjs#L115) | &#96;来源冲突：${id} 和另一稳定 ID 使用同一来源&#96; | ACM 自加 | 保留。ACM 策略、设备及配置加载。 |
| [195](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/config.mjs#L195) | 旧 device.native.&lt;项目&gt;.codex 已停用。先把旧平台指令登记、审阅并批准为 ACM 必需指令，再移除旧绑定；普通 Codex 使用当前账号的默认配置。见 docs/platform-migration.md | ACM 自加 | 保留。ACM 策略、设备及配置加载。 |
| [223](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/config.mjs#L223) | &#96;Hook 来源冲突：${id}&#96; | ACM 自加 | 保留。ACM 策略、设备及配置加载。 |
| [368](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/config.mjs#L368) | &#96;指令重复来源：${id}&#96; | ACM 自加 | 保留。ACM 策略、设备及配置加载。 |
| [388](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/config.mjs#L388) | 装配配置只接受 ACM env 和引擎选择 | ACM 自加 | 保留。ACM 策略、设备及配置加载。 |
| [390](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/config.mjs#L390) | 指定的 ACM env 不存在 | ACM 自加 | 保留。ACM 策略、设备及配置加载。 |
| [391](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/config.mjs#L391) | 未知引擎 | ACM 自加 | 保留。ACM 策略、设备及配置加载。 |
| [400](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/config.mjs#L400) | ACM env 仅接受存在的文件名且不能与 --project 并用；Codex 原生 -p 是独立选项 | ACM 自加 | 保留。ACM 策略、设备及配置加载。 |
| [408](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/config.mjs#L408) | 迁移 Profile 不能更改自己的审计项目引用 | ACM 自加 | 保留。ACM 策略、设备及配置加载。 |
| [412](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/config.mjs#L412) | 所选角色未在此 ACM Profile 获准 | ACM 自加 | 保留。ACM 策略、设备及配置加载。 |
| [415](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/config.mjs#L415) | Codex 专用迁移策略必须选择审计项目或其迁移 Profile；不能回退到普通基线 | ACM 自加 | 保留。ACM 策略、设备及配置加载。 |
| [417](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/config.mjs#L417) | 未知 project、engine、role 或 workspace alias | ACM 自加 | 保留。ACM 策略、设备及配置加载。 |
| [419](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/config.mjs#L419) | 此业务策略未批准所选引擎，不能忽略仅对已批准引擎配置的必需能力 | ACM 自加 | 保留。ACM 策略、设备及配置加载。 |
| [496](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/config.mjs#L496) | &#96;${label} JSON 有重复键（来源/规则冲突）&#96; | ACM 自加 | 保留。ACM 策略、设备及配置加载。 |
| [506](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/config.mjs#L506) | 共享 TOML 不再内联 acmProfiles；请使用同目录 profiles/&lt;id&gt;.toml | ACM 自加 | 保留。ACM 策略、设备及配置加载。 |
| [513](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/config.mjs#L513) | 指定的 ACM env 名称无效 | ACM 自加 | 保留。ACM 策略、设备及配置加载。 |
| [519](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/config.mjs#L519) | missing(selected[0]) | ACM 自加 | 保留。ACM 策略、设备及配置加载。 |
| [522](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/config.mjs#L522) | profiles/ 必须是实体目录 | ACM 自加 | 保留。ACM 策略、设备及配置加载。 |
| [524](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/config.mjs#L524) | 指定的 ACM env 存在同名旧 JSON，请先完成迁移并归档旧文件 | ACM 自加 | 保留。ACM 策略、设备及配置加载。 |
| [529](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/config.mjs#L529) | profiles/ 存在旧 JSON，请先一次性迁移，不能混用旧、新环境文件 | ACM 自加 | 保留。ACM 策略、设备及配置加载。 |
| [531](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/config.mjs#L531) | profiles/ 最多列出 64 个 TOML 环境文件 | ACM 自加 | 保留。ACM 策略、设备及配置加载。 |
| [536](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/config.mjs#L536) | missing(id) | ACM 自加 | 保留。ACM 策略、设备及配置加载。 |
| [537](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/config.mjs#L537) | ACM env 文件名无效或文件是链接/特殊类型 | ACM 自加 | 保留。ACM 策略、设备及配置加载。 |
| [549](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/config.mjs#L549) | &#96;ACM Profile ${id} 以文件名为唯一逻辑名称；移除重复的内部 id&#96; | ACM 自加 | 保留。ACM 策略、设备及配置加载。 |
| [551](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/config.mjs#L551) | &#96;ACM Profile ${id} 版本不支持&#96; | ACM 自加 | 保留。ACM 策略、设备及配置加载。 |
| [556](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/config.mjs#L556) | &#96;迁移 Profile ${id} 引用的审计项目不存在&#96; | ACM 自加 | 保留。ACM 策略、设备及配置加载。 |
| [562](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/config.mjs#L562) | Profile 存在同名旧 JSON | ACM 自加 | 保留。ACM 策略、设备及配置加载。 |
| [573](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/config.mjs#L573) | Legacy audit policies accept one ACM env per invocation. | ACM 自加 | 保留。ACM 策略、设备及配置加载。 |
| [580](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/config.mjs#L580) | &#96;${label} 使用 TOML；旧 JSON 请输入 scripts/migrate-acm-config.mjs 转换，不再作为启动配置&#96; | ACM 自加 | 保留。ACM 策略、设备及配置加载。 |
| [584](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/config.mjs#L584) | &#96;${label} 必须是小型 TOML 文件&#96; | ACM 自加 | 保留。ACM 策略、设备及配置加载。 |
| [594](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/config.mjs#L594) | &#96;${label} TOML 文件超限&#96; | ACM 自加 | 保留。ACM 策略、设备及配置加载。 |
| [647](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/config.mjs#L647) | &#96;${label} 必须是小型 JSON 文件&#96; | ACM 自加 | 保留。ACM 策略、设备及配置加载。 |

### `core/distribution.mjs`

| 调用 | 校验内容 | 归类 | 处理与依据 |
| --- | --- | --- | --- |
| [14](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/distribution.mjs#L14) | reason（DISTRIBUTION，由调用者提供条件或细节） | ACM 自加 | 保留。ACM 运行时或工具自身契约。 |

### `core/git-worktree.mjs`

| 调用 | 校验内容 | 归类 | 处理与依据 |
| --- | --- | --- | --- |
| [6](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/git-worktree.mjs#L6) | &#96;Git linked worktree ${reason}&#96;（NATIVE_UNSUPPORTED，由调用者提供条件或细节） | ACM 自加 | 保留。ACM 装配来源边界核对。 |

### `core/native.mjs`

| 调用 | 校验内容 | 归类 | 处理与依据 |
| --- | --- | --- | --- |
| [20](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/native.mjs#L20) | &#96;${message}${off}&#96;（NATIVE_UNSUPPORTED，由调用者提供条件或细节） | 待核 | 保留。同一包装函数用于发现、格式和装配碰撞，逐分支的原生要求尚未确认。 |
| [86](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/native.mjs#L86) | Codex 默认配置仍含旧 profile/profiles 选择。先逐项迁移规则并确认普通入口，不会自动去掉旧选择；见 docs/platform-migration.md | ACM 自加 | 保留。ACM 装配迁移诊断。 |

### `core/plan.mjs`

| 调用 | 校验内容 | 归类 | 处理与依据 |
| --- | --- | --- | --- |
| [25](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/plan.mjs#L25) | &#96;${where} 必须是本机绝对路径&#96; | ACM 自加 | 保留。ACM 装配来源及生成计划。 |
| [28](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/plan.mjs#L28) | &#96;${where} 不是可验证的本机目录&#96; | ACM 自加 | 保留。ACM 装配来源及生成计划。 |
| [36](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/plan.mjs#L36) | 不能在非本机平台使用设备配置 | ACM 自加 | 保留。ACM 装配来源及生成计划。 |
| [41](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/plan.mjs#L41) | 工作区的真实路径未在所选项目登记（不接受父子路径推断） | ACM 自加 | 保留。ACM 装配来源及生成计划。 |
| [48](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/plan.mjs#L48) | 同一工作区对应多个项目策略 | ACM 自加 | 保留。ACM 装配来源及生成计划。 |
| [56](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/plan.mjs#L56) | 不能在非本机平台使用设备配置 | ACM 自加 | 保留。ACM 装配来源及生成计划。 |
| [64](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/plan.mjs#L64) | 当前工作区未获准启动此 ACM env | ACM 自加 | 保留。ACM 装配来源及生成计划。 |
| [66](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/plan.mjs#L66) | 当前工作区未获准启动普通共享基线或 Profile | ACM 自加 | 保留。ACM 装配来源及生成计划。 |
| [70](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/plan.mjs#L70) | 迁移 Profile 必须指向已登记的审计项目 | ACM 自加 | 保留。ACM 装配来源及生成计划。 |
| [73](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/plan.mjs#L73) | 工作区位于项目专属策略范围，不能使用无项目的设备授权取代 | ACM 自加 | 保留。ACM 装配来源及生成计划。 |
| [92](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/plan.mjs#L92) | 资产不能经由符号链接或重解析点 | ACM 自加 | 保留。ACM 装配来源及生成计划。 |
| [93](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/plan.mjs#L93) | 资产必须是普通文件或目录；禁止硬链接 | ACM 自加 | 保留。ACM 装配来源及生成计划。 |
| [98](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/plan.mjs#L98) | 资产过大或并非独立普通文件 | ACM 自加 | 保留。ACM 装配来源及生成计划。 |
| [106](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/plan.mjs#L106) | 资产在读取时发生变动 | ACM 自加 | 保留。ACM 装配来源及生成计划。 |
| [114](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/plan.mjs#L114) | SKILL.md 需要完整的 YAML frontmatter | ACM 自加 | 保留。ACM 装配来源及生成计划。 |
| [115](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/plan.mjs#L115) | 检测到疑似密钥或二进制内容 | ACM 自加 | 保留。ACM 装配来源及生成计划。 |
| [118](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/plan.mjs#L118) | Pi 原件限制隐式调用或元数据不明确，不能改成自动调用 | ACM 自加 | 保留。ACM 装配来源及生成计划。 |
| [139](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/plan.mjs#L139) | &#96;设备未配置资产根 ${source.root}&#96; | ACM 自加 | 保留。ACM 装配来源及生成计划。 |
| [151](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/plan.mjs#L151) | Pi 追加技能原件不能来自登记的业务工作区；不绕过原生项目信任 | ACM 自加 | 保留。ACM 装配来源及生成计划。 |
| [156](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/plan.mjs#L156) | &#96;来源冲突：${item.id} 和 ${locations.get(key)} 指向同一原件&#96; | ACM 自加 | 保留。ACM 装配来源及生成计划。 |
| [162](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/plan.mjs#L162) | 支持文件使用了私密、隐藏或保留的文件名 | ACM 自加 | 保留。ACM 装配来源及生成计划。 |
| [166](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/plan.mjs#L166) | 支持文件含二进制内容或疑似密钥 | ACM 自加 | 保留。ACM 装配来源及生成计划。 |
| [170](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/plan.mjs#L170) | 装配内容超过 16 MiB | ACM 自加 | 保留。ACM 装配来源及生成计划。 |
| [185](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/plan.mjs#L185) | 工作区有多个别名，无法确定指令选择 | ACM 自加 | 保留。ACM 装配来源及生成计划。 |
| [225](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/plan.mjs#L225) | ACM 策略与设备文件必须由操作者在受管工作区及其 Git 根之外明确指定；不能使用项目配置或文件链接 | ACM 自加 | 保留。ACM 装配来源及生成计划。 |
| [234](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/plan.mjs#L234) | ACM 策略、设备文件及其父目录不得由其他用户写入（系统粘滞目录除外） | ACM 自加 | 保留。ACM 装配来源及生成计划。 |
| [265](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/plan.mjs#L265) | 无法在预算内核对原生技能发现目录的链接 | ACM 自加 | 保留。ACM 装配来源及生成计划。 |
| [278](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/plan.mjs#L278) | Unreachable discovery volume | ACM 自加 | 保留。ACM 装配来源及生成计划。 |
| [298](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/plan.mjs#L298) | 技能来源需选择 personal 或 third-party | ACM 自加 | 保留。ACM 装配来源及生成计划。 |
| [299](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/plan.mjs#L299) | 技能 ID 需要安全的目录名 | ACM 自加 | 保留。ACM 装配来源及生成计划。 |
| [302](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/plan.mjs#L302) | 技能库须由设备明确指向既有本机实体目录 | ACM 自加 | 保留。ACM 装配来源及生成计划。 |
| [305](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/plan.mjs#L305) | 自研与第三方技能库不能重叠 | ACM 自加 | 保留。ACM 装配来源及生成计划。 |
| [321](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/plan.mjs#L321) | 资产库必须独立于引擎自动发现目录 | ACM 自加 | 保留。ACM 装配来源及生成计划。 |
| [326](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/plan.mjs#L326) | 技能目标含大小写冲突 | ACM 自加 | 保留。ACM 装配来源及生成计划。 |
| [335](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/plan.mjs#L335) | Expected a local home directory | ACM 自加 | 保留。ACM 装配来源及生成计划。 |
| [337](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/plan.mjs#L337) | Missing or reserved skill | ACM 自加 | 保留。ACM 装配来源及生成计划。 |
| [341](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/plan.mjs#L341) | Duplicate skill ID | ACM 自加 | 保留。ACM 装配来源及生成计划。 |
| [347](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/plan.mjs#L347) | Expected one matching SKILL.md | ACM 自加 | 保留。ACM 装配来源及生成计划。 |
| [357](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/plan.mjs#L357) | Existing discovery entry differs | ACM 自加 | 保留。ACM 装配来源及生成计划。 |
| [370](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/plan.mjs#L370) | ACM HOME 整体软链必须指向设备 policyRoot 固定的绝对实体目录 | ACM 自加 | 保留。ACM 装配来源及生成计划。 |
| [380](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/plan.mjs#L380) | 共享 ACM HOME 必须使用外置设备 TOML | ACM 自加 | 保留。ACM 装配来源及生成计划。 |
| [388](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/plan.mjs#L388) | ACM config.toml 必须是独立的实体文件 | ACM 自加 | 保留。ACM 装配来源及生成计划。 |
| [396](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/plan.mjs#L396) | 引擎入口不能来自受管工作区；请使用操作者信任的 PATH 或设备入口 | ACM 自加 | 移除两处原生启动调用。保留此函数对 ACM 版本探测、ACM 配置的 MCP 可执行来源及旧显式 run 模式的检查。 |
| [401](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/plan.mjs#L401) | 指令为空、过大或含疑似密钥 | ACM 自加 | 保留。ACM 装配来源及生成计划。 |
| [433](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/plan.mjs#L433) | 设备未配置指令资产根 | ACM 自加 | 保留。ACM 装配来源及生成计划。 |
| [435](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/plan.mjs#L435) | 指令原件不能来自已登记的业务工作区或其 Git 根 | ACM 自加 | 保留。ACM 装配来源及生成计划。 |
| [439](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/plan.mjs#L439) | &#96;指令内容重复：${id} / ${digestIds.get(sha256)}&#96; | ACM 自加 | 保留。ACM 装配来源及生成计划。 |
| [467](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/plan.mjs#L467) | Codex skills.config 不与旧 registry 选择模式同时使用 | ACM 自加 | 保留。ACM 装配来源及生成计划。 |
| [476](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/plan.mjs#L476) | skills.config 的 @根 ID 必须引用已登记设备资产根 | ACM 自加 | 保留。ACM 装配来源及生成计划。 |
| [479](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/plan.mjs#L479) | skills.config 不得来自项目 | ACM 自加 | 保留。ACM 装配来源及生成计划。 |
| [488](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/plan.mjs#L488) | skills.config 不是可核验的 SKILL.md | ACM 自加 | 保留。ACM 装配来源及生成计划。 |
| [493](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/plan.mjs#L493) | skills.config 链接越出可信根；外部原件用独立设备映射 | ACM 自加 | 保留。ACM 装配来源及生成计划。 |
| [494](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/plan.mjs#L494) | skills.config 不得来自项目 | ACM 自加 | 保留。ACM 装配来源及生成计划。 |
| [495](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/plan.mjs#L495) | &#96;skills.config 在 ${origin} 重复指向同一规范化原件&#96; | ACM 自加 | 保留。ACM 装配来源及生成计划。 |
| [506](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/plan.mjs#L506) | &#96;设备未指向既有 ${kind} 来源&#96; | ACM 自加 | 保留。ACM 装配来源及生成计划。 |
| [523](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/plan.mjs#L523) | 可信技能库含同名目录冲突 | ACM 自加 | 保留。ACM 装配来源及生成计划。 |
| [528](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/plan.mjs#L528) | 可信技能库条目缺少 SKILL.md | ACM 自加 | 保留。ACM 装配来源及生成计划。 |
| [533](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/plan.mjs#L533) | 自研与第三方技能库中存在同一 ID | ACM 自加 | 保留。ACM 装配来源及生成计划。 |
| [548](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/plan.mjs#L548) | 装配需要明确 --engine | ACM 自加 | 保留。ACM 装配来源及生成计划。 |
| [567](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/plan.mjs#L567) | &#96;Codex ${id} 未登记可复用的个人来源&#96; | ACM 自加 | 保留。ACM 装配来源及生成计划。 |
| [573](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/plan.mjs#L573) | Codex 个人技能不能来自受管项目 | ACM 自加 | 保留。ACM 装配来源及生成计划。 |
| [577](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/plan.mjs#L577) | 不能核对原件身份 | ACM 自加 | 保留。ACM 装配来源及生成计划。 |
| [585](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/plan.mjs#L585) | 缺少旧选择集的可信原件根 | ACM 自加 | 保留。ACM 装配来源及生成计划。 |
| [588](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/plan.mjs#L588) | 合同技能不能来自受管项目 | ACM 自加 | 保留。ACM 装配来源及生成计划。 |

### `core/portable-files.mjs`

| 调用 | 校验内容 | 归类 | 处理与依据 |
| --- | --- | --- | --- |
| [11](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/portable-files.mjs#L11) | message（code，由调用者提供条件或细节） | ACM 自加 | 保留。ACM 运行时或工具自身契约。 |

### `core/program-launch.mjs`

| 调用 | 校验内容 | 归类 | 处理与依据 |
| --- | --- | --- | --- |
| [20](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/program-launch.mjs#L20) | Invalid ACM env name. | ACM 自加 | 保留。ACM 启动变量及取钥。 |
| [26](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/program-launch.mjs#L26) | names.length ? &#96;ACM env does not exist: ${names[0]}.&#96; : 'The ACM configuration root does not exist.' | ACM 自加 | 保留。ACM 启动变量及取钥。 |
| [42](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/program-launch.mjs#L42) | The local device TOML is missing or is not a regular file. | ACM 自加 | 保留。ACM 启动变量及取钥。 |
| [46](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/program-launch.mjs#L46) | Invalid device TOML version or platform. | ACM 自加 | 保留。ACM 启动变量及取钥。 |
| [56](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/program-launch.mjs#L56) | Launch variable declarations exceed 64 KiB. | ACM 自加 | 保留。ACM 启动变量及取钥。 |
| [68](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/program-launch.mjs#L68) | agent-key references require the Linux agent-key integration. | ACM 自加 | 保留。ACM 启动变量及取钥。 |
| [74](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/program-launch.mjs#L74) | agent-key approval must use a device TOML outside the ACM env config root. | ACM 自加 | 保留。ACM 启动变量及取钥。 |
| [80](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/program-launch.mjs#L80) | &#96;No matching local agent-key approval for ${name}.&#96; | ACM 自加 | 保留。ACM 启动变量及取钥。 |
| [110](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/program-launch.mjs#L110) | A managed agent discovery or loader variable requires a plain string. | ACM 自加 | 保留。ACM 启动变量及取钥。 |
| [120](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/program-launch.mjs#L120) | An approved agent-key lookup failed. | ACM 自加 | 保留。ACM 启动变量及取钥。 |
| [175](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/program-launch.mjs#L175) | Direct program launch on Unix requires Node.js 22.15 or a later version with process.execve. | 引擎原生要求 | 保留。[Node.js process.execve](https://nodejs.org/docs/latest-v22.x/api/process.html#processexecvefile-args-env) 自 22.15 起可用于 Unix 原地替换。 |
| [200](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/program-launch.mjs#L200) | Launch variable declarations exceed 64 KiB. | ACM 自加 | 保留。ACM 启动变量及取钥。 |

### `core/project-env.mjs`

| 调用 | 校验内容 | 归类 | 处理与依据 |
| --- | --- | --- | --- |
| [75](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/project-env.mjs#L75) | Invalid ACM env name in the launch selection. | ACM 自加 | 保留。ACM 选择器语法。 |

### `core/run.mjs`

| 调用 | 校验内容 | 归类 | 处理与依据 |
| --- | --- | --- | --- |
| [34](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/run.mjs#L34) | Windows command line exceeds the native launch limit | 引擎原生要求 | 保留。[CreateProcessW](https://learn.microsoft.com/windows/win32/api/processthreadsapi/nf-processthreadsapi-createprocessw) 与 [SetEnvironmentVariableW](https://learn.microsoft.com/windows/win32/api/processenv/nf-processenv-setenvironmentvariablew) 的启动传输限制。 |
| [60](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/run.mjs#L60) | plan.view.issues.join(' ') | ACM 自加 | 保留。ACM 执行模式、选定装配和变更检测。 |
| [71](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/run.mjs#L71) | &#96;运行已拒绝：${plan.view.issues.join('；')}&#96; | ACM 自加 | 保留。ACM 执行模式、选定装配和变更检测。 |
| [74](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/run.mjs#L74) | projection | ACM 自加 | 保留。ACM 执行模式、选定装配和变更检测。 |
| [75](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/run.mjs#L75) | 普通 ACM Codex 不使用 --native；先检查旧指令是否已迁移，再用同一项目/角色运行 | ACM 自加 | 保留。ACM 执行模式、选定装配和变更检测。 |
| [76](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/run.mjs#L76) | Pi 已有环境必须显式传 --native；未登记原生绑定不允许使用 --native | ACM 自加 | 保留。ACM 执行模式、选定装配和变更检测。 |
| [77](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/run.mjs#L77) | 保留式入口沿用调用者原生环境/认证；不要传隔离模式的 --auth | ACM 自加 | 保留。ACM 执行模式、选定装配和变更检测。 |
| [78](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/run.mjs#L78) | 预览已漂移；请重新预览 | ACM 自加 | 保留。ACM 执行模式、选定装配和变更检测。 |
| [79](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/run.mjs#L79) | &#96;请先阅读 doctor 中的限制，再显式使用 --allow-limited：${plan.view.limitations.join('；')}&#96; | ACM 自加 | 保留。ACM 执行模式、选定装配和变更检测。 |
| [80](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/run.mjs#L80) | dsh 首期仅支持 headless，请在 -- 后提供单个 prompt | ACM 自加 | 保留。ACM 执行模式、选定装配和变更检测。 |
| [93](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/run.mjs#L93) | 启动前工作区改变 | ACM 自加 | 保留。ACM 执行模式、选定装配和变更检测。 |
| [96](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/run.mjs#L96) | 启动前原生计划或发现源已改变；未运行引擎 | ACM 自加 | 保留。ACM 执行模式、选定装配和变更检测。 |

### `core/session-assembly.mjs`

| 调用 | 校验内容 | 归类 | 处理与依据 |
| --- | --- | --- | --- |
| [33](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/session-assembly.mjs#L33) | Skill must be a bounded regular file. | ACM 自加 | 保留。ACM 会话投影与元数据核对。 |
| [41](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/session-assembly.mjs#L41) | Skill changed during inspection. | ACM 自加 | 保留。ACM 会话投影与元数据核对。 |
| [47](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/session-assembly.mjs#L47) | Skill frontmatter has a duplicate field. | ACM 自加 | 保留。ACM 会话投影与元数据核对。 |
| [50](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/session-assembly.mjs#L50) | Complex Skill frontmatter requires native verification. | ACM 自加 | 保留。ACM 会话投影与元数据核对。 |
| [53](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/session-assembly.mjs#L53) | Skill invocation metadata is ambiguous. | ACM 自加 | 保留。ACM 会话投影与元数据核对。 |
| [57](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/session-assembly.mjs#L57) | Skill must declare a name and description. | 待核 | 保留。两引擎的名称缺失时的后备行为未按当前安装版本分别核对。 |
| [102](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/session-assembly.mjs#L102) | Skill is missing from the configured libraries. | ACM 自加 | 保留。ACM 会话投影与元数据核对。 |
| [104](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/session-assembly.mjs#L104) | Skill name differs from its ACM ID. | ACM 自加 | 保留。ACM 会话投影与元数据核对。 |
| [107](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/session-assembly.mjs#L107) | Native metadata disables user invocation. | 引擎原生要求 | 保留。[Claude Code Skills](https://code.claude.com/docs/en/skills#control-who-invokes-a-skill) 定义 `user-invocable: false` 的原生行为。 |
| [120](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/session-assembly.mjs#L120) | ACM does not enable implicit invocation against the source metadata. | 引擎原生要求 | 保留。[Pi Skills](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/skills.md) 与 [Claude Code Skills](https://code.claude.com/docs/en/skills#control-who-invokes-a-skill) 都支持 `disable-model-invocation`。 |
| [122](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/session-assembly.mjs#L122) | New Claude Skills with unverified frontmatter or command expansion stay in the library. | ACM 自加 | 保留。ACM 会话投影与元数据核对。 |
| [131](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/session-assembly.mjs#L131) | The current instruction content has no device approval. | ACM 自加 | 保留。ACM 会话投影与元数据核对。 |
| [153](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/session-assembly.mjs#L153) | The Pi and Claude env entry requires ACM config version = 2. | ACM 自加 | 保留。ACM 会话投影与元数据核对。 |
| [204](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/session-assembly.mjs#L204) | Invalid managed Pi version marker. | ACM 自加 | 保留。ACM 会话投影与元数据核对。 |
| [207](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/session-assembly.mjs#L207) | Invalid managed Pi version marker. | ACM 自加 | 保留。ACM 会话投影与元数据核对。 |
| [325](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/session-assembly.mjs#L325) | reason（SESSION_BINDING，由调用者提供条件或细节） | ACM 自加 | 保留。ACM 会话投影与元数据核对。 |

### `core/store.mjs`

| 调用 | 校验内容 | 归类 | 处理与依据 |
| --- | --- | --- | --- |
| [16](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/store.mjs#L16) | 装配目录缺失或指向其他位置 | ACM 自加 | 保留。ACM 会话清单、锁及回收。 |
| [17](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/store.mjs#L17) | 装配目录必须由当前用户独占 | ACM 自加 | 保留。ACM 会话清单、锁及回收。 |
| [29](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/store.mjs#L29) | 会话 ID 无效 | ACM 自加 | 保留。ACM 会话清单、锁及回收。 |
| [33](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/store.mjs#L33) | 预览有阻塞；先运行 doctor 或 resolve | ACM 自加 | 保留。ACM 会话清单、锁及回收。 |
| [34](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/store.mjs#L34) | 预览已漂移；请重新预览 | ACM 自加 | 保留。ACM 会话清单、锁及回收。 |
| [35](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/store.mjs#L35) | 装配根不能和资产/工作区重叠 | ACM 自加 | 保留。ACM 会话清单、锁及回收。 |
| [47](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/store.mjs#L47) | 非法装配目标 | ACM 自加 | 保留。ACM 会话清单、锁及回收。 |
| [60](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/store.mjs#L60) | 会话 ID 冲突 | ACM 自加 | 保留。ACM 会话清单、锁及回收。 |
| [74](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/store.mjs#L74) | 会话清单缺失或不安全 | ACM 自加 | 保留。ACM 会话清单、锁及回收。 |
| [77](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/store.mjs#L77) | 会话清单结构异常 | ACM 自加 | 保留。ACM 会话清单、锁及回收。 |
| [94](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/store.mjs#L94) | 指令生成目标不安全 | ACM 自加 | 保留。ACM 会话清单、锁及回收。 |
| [98](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/store.mjs#L98) | 会话清单包含非法目标 | ACM 自加 | 保留。ACM 会话清单、锁及回收。 |
| [103](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/store.mjs#L103) | 生成物缺失或已被替换（保留现场） | ACM 自加 | 保留。ACM 会话清单、锁及回收。 |
| [109](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/store.mjs#L109) | 生成物漂移（保留现场） | ACM 自加 | 保留。ACM 会话清单、锁及回收。 |
| [120](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/store.mjs#L120) | 技能目录已被替换（保留现场） | ACM 自加 | 保留。ACM 会话清单、锁及回收。 |
| [128](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/core/store.mjs#L128) | 生成物缺失（保留现场） | ACM 自加 | 保留。ACM 会话清单、锁及回收。 |

### `packaging/prebuilt/install.mjs`

| 调用 | 校验内容 | 归类 | 处理与依据 |
| --- | --- | --- | --- |
| [62](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/packaging/prebuilt/install.mjs#L62) | 'An install directory is linked, owned by another user or writable by others: ' + dir | ACM 自加 | 保留。ACM 安装器及发行目录。 |
| [68](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/packaging/prebuilt/install.mjs#L68) | 'Expected a regular file: ' + file | ACM 自加 | 保留。ACM 安装器及发行目录。 |
| [75](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/packaging/prebuilt/install.mjs#L75) | Invalid ACM release manifest. | ACM 自加 | 保留。ACM 安装器及发行目录。 |
| [79](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/packaging/prebuilt/install.mjs#L79) | Invalid program file in the ACM release manifest. | ACM 自加 | 保留。ACM 安装器及发行目录。 |
| [83](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/packaging/prebuilt/install.mjs#L83) | ACM release version does not match the packaged program. | ACM 自加 | 保留。ACM 安装器及发行目录。 |
| [92](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/packaging/prebuilt/install.mjs#L92) | 'Invalid release directory: ' + folder | ACM 自加 | 保留。ACM 安装器及发行目录。 |
| [96](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/packaging/prebuilt/install.mjs#L96) | 'Program file failed verification: ' + name | ACM 自加 | 保留。ACM 安装器及发行目录。 |
| [100](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/packaging/prebuilt/install.mjs#L100) | Unexpected files in the ACM program directory. | ACM 自加 | 保留。ACM 安装器及发行目录。 |
| [106](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/packaging/prebuilt/install.mjs#L106) | 'Package platform/architecture does not match Node.js: ' + process.platform + '/' + process.arch | ACM 自加 | 保留。ACM 安装器及发行目录。 |
| [108](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/packaging/prebuilt/install.mjs#L108) | The Linux x64 package requires an x86_64 machine. | ACM 自加 | 保留。ACM 安装器及发行目录。 |
| [110](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/packaging/prebuilt/install.mjs#L110) | The Windows x64 package requires an x64 machine. | ACM 自加 | 保留。ACM 安装器及发行目录。 |
| [112](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/packaging/prebuilt/install.mjs#L112) | Node.js 22.15+ is required. | ACM 自加 | 保留。ACM 安装器及发行目录。 |
| [119](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/packaging/prebuilt/install.mjs#L119) | 'ACM requires Python 3.11+ at ' + python + '.' | ACM 自加 | 保留。ACM 安装器及发行目录。 |
| [124](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/packaging/prebuilt/install.mjs#L124) | ACM requires a local user install directory. | ACM 自加 | 保留。ACM 安装器及发行目录。 |
| [154](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/packaging/prebuilt/install.mjs#L154) | Unexpected entry in the ACM program directory. | ACM 自加 | 保留。ACM 安装器及发行目录。 |
| [157](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/packaging/prebuilt/install.mjs#L157) | ACM program instances are still running. Retry cleanup after they exit. | ACM 自加 | 保留。ACM 安装器及发行目录。 |
| [164](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/packaging/prebuilt/install.mjs#L164) | Unexpected files in the ACM launcher directory. | ACM 自加 | 保留。ACM 安装器及发行目录。 |
| [168](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/packaging/prebuilt/install.mjs#L168) | Existing launcher differs. It has been preserved. | ACM 自加 | 保留。ACM 安装器及发行目录。 |
| [178](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/packaging/prebuilt/install.mjs#L178) | Unexpected file in the ACM releases directory. | ACM 自加 | 保留。ACM 安装器及发行目录。 |
| [181](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/packaging/prebuilt/install.mjs#L181) | Installed release does not match this device. | ACM 自加 | 保留。ACM 安装器及发行目录。 |
| [187](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/packaging/prebuilt/install.mjs#L187) | Unexpected files in the ACM program root. | ACM 自加 | 保留。ACM 安装器及发行目录。 |
| [197](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/packaging/prebuilt/install.mjs#L197) | Existing ACM release differs from the package. | ACM 自加 | 保留。ACM 安装器及发行目录。 |
| [215](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/packaging/prebuilt/install.mjs#L215) | Usage: install [install &#124; update &#124; status &#124; rollback FULL_REVISION &#124; deactivate &#124; uninstall] | ACM 自加 | 保留。ACM 安装器及发行目录。 |
| [230](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/packaging/prebuilt/install.mjs#L230) | There is no ACM program installation to update. | ACM 自加 | 保留。ACM 安装器及发行目录。 |
| [259](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/packaging/prebuilt/install.mjs#L259) | 'An earlier cleanup is pending at ' + detached + '. Inspect that program directory before retrying.' | ACM 自加 | 保留。ACM 安装器及发行目录。 |
| [262](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/packaging/prebuilt/install.mjs#L262) | There is no installed ACM release. | ACM 自加 | 保留。ACM 安装器及发行目录。 |
| [266](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/packaging/prebuilt/install.mjs#L266) | The ACM program directory belongs to another installer. | ACM 自加 | 保留。ACM 安装器及发行目录。 |
| [270](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/packaging/prebuilt/install.mjs#L270) | Invalid active ACM revision. | ACM 自加 | 保留。ACM 安装器及发行目录。 |
| [276](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/packaging/prebuilt/install.mjs#L276) | An ACM program install is already in progress. | ACM 自加 | 保留。ACM 安装器及发行目录。 |
| [316](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/packaging/prebuilt/install.mjs#L316) | Package launcher is missing or linked. | ACM 自加 | 保留。ACM 安装器及发行目录。 |
| [320](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/packaging/prebuilt/install.mjs#L320) | Existing launcher differs. It has been preserved. | ACM 自加 | 保留。ACM 安装器及发行目录。 |
| [337](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/packaging/prebuilt/install.mjs#L337) | Package launcher changed during installation. | ACM 自加 | 保留。ACM 安装器及发行目录。 |
| [343](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/packaging/prebuilt/install.mjs#L343) | Requested rollback revision is not installed. | ACM 自加 | 保留。ACM 安装器及发行目录。 |
| [346](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/packaging/prebuilt/install.mjs#L346) | Requested rollback revision does not match this device. | ACM 自加 | 保留。ACM 安装器及发行目录。 |
| [349](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/packaging/prebuilt/install.mjs#L349) | Installed launcher is missing. | ACM 自加 | 保留。ACM 安装器及发行目录。 |

### `plugin/worker.mjs`

| 调用 | 校验内容 | 归类 | 处理与依据 |
| --- | --- | --- | --- |
| [23](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/plugin/worker.mjs#L23) | 请配置受信任的 Node.js 可执行文件路径 | ACM 自加 | 保留。Orca 插件接入和绑定。 |
| [25](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/plugin/worker.mjs#L25) | Node.js 路径不是文件 | ACM 自加 | 保留。Orca 插件接入和绑定。 |
| [33](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/plugin/worker.mjs#L33) | Orca 工作区映射无效 | ACM 自加 | 保留。Orca 插件接入和绑定。 |
| [46](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/plugin/worker.mjs#L46) | 请在 Orca 插件设置中配置策略和设备 TOML 绝对路径 | ACM 自加 | 保留。Orca 插件接入和绑定。 |
| [57](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/plugin/worker.mjs#L57) | Orca 工作区类型不一致 | ACM 自加 | 保留。Orca 插件接入和绑定。 |
| [60](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/plugin/worker.mjs#L60) | Orca 映射的 ACM Profile 不存在 | ACM 自加 | 保留。Orca 插件接入和绑定。 |
| [63](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/plugin/worker.mjs#L63) | Orca 工作区真实路径和绑定不一致；未接管 | ACM 自加 | 保留。Orca 插件接入和绑定。 |
| [79](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/plugin/worker.mjs#L79) | 启动命令或参数未经验证，不接入 ACM | ACM 自加 | 保留。Orca 插件接入和绑定。 |
| [81](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/plugin/worker.mjs#L81) | 可选 Codex 引擎配置与启动事件不一致 | ACM 自加 | 保留。Orca 插件接入和绑定。 |
| [83](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/plugin/worker.mjs#L83) | 附带启动环境的命令未经过兼容验证 | ACM 自加 | 保留。Orca 插件接入和绑定。 |
| [90](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/plugin/worker.mjs#L90) | 控制字符不能出现在启动参数中 | ACM 自加 | 保留。Orca 插件接入和绑定。 |
| [114](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/plugin/worker.mjs#L114) | 当前引擎只能在独立终端显式接受限制，不接入 Orca 启动 | ACM 自加 | 保留。Orca 插件接入和绑定。 |
| [118](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/plugin/worker.mjs#L118) | Orca 启动校验超时；未接管 | ACM 自加 | 保留。Orca 插件接入和绑定。 |
| [133](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/plugin/worker.mjs#L133) | 面板选择意图与参数不一致 | ACM 自加 | 保留。Orca 插件接入和绑定。 |
| [149](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/plugin/worker.mjs#L149) | 未知面板操作 | ACM 自加 | 保留。Orca 插件接入和绑定。 |
| [150](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/plugin/worker.mjs#L150) | 可选 Codex 引擎配置名无效 | ACM 自加 | 保留。Orca 插件接入和绑定。 |
| [151](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/plugin/worker.mjs#L151) | ACM Profile 不能同时指定项目 | ACM 自加 | 保留。Orca 插件接入和绑定。 |
| [161](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/plugin/worker.mjs#L161) | 仅本机原生候选可以生成显式启动命令 | ACM 自加 | 保留。Orca 插件接入和绑定。 |

### `scripts/install-acm.mjs`

| 调用 | 校验内容 | 归类 | 处理与依据 |
| --- | --- | --- | --- |
| [9](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/scripts/install-acm.mjs#L9) | 用法 node scripts/install-acm.mjs install&#124;status&#124;uninstall | ACM 自加 | 保留。ACM 运行时或工具自身契约。 |
| [12](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/scripts/install-acm.mjs#L12) | 安装需要本机实体 HOME 和支持符号链接的 Unix 系统 | ACM 自加 | 保留。ACM 运行时或工具自身契约。 |
| [15](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/scripts/install-acm.mjs#L15) | 安装目标不是普通文件 | ACM 自加 | 保留。ACM 运行时或工具自身契约。 |
| [26](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/scripts/install-acm.mjs#L26) | 入口父目录是链接、非本用户所有或允许他人写入 | ACM 自加 | 保留。ACM 运行时或工具自身契约。 |
| [31](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/scripts/install-acm.mjs#L31) | 已有 ~/.local/bin/acm 由其它来源维护，保留现状 | ACM 自加 | 保留。ACM 运行时或工具自身契约。 |

### `scripts/migrate-acm-config.mjs`

| 调用 | 校验内容 | 归类 | 处理与依据 |
| --- | --- | --- | --- |
| [8](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/scripts/migrate-acm-config.mjs#L8) | 用法：migrate-acm-config.mjs policy OLD.json NEW_DIRECTORY &#124; device OLD.json NEW.toml | ACM 自加 | 保留。ACM 运行时或工具自身契约。 |
| [14](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/scripts/migrate-acm-config.mjs#L14) | 设备输出须为新 .toml 文件 | ACM 自加 | 保留。ACM 运行时或工具自身契约。 |

### `scripts/native-metadata.mjs`

| 调用 | 校验内容 | 归类 | 处理与依据 |
| --- | --- | --- | --- |
| [12](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/scripts/native-metadata.mjs#L12) | Usage: node scripts/native-metadata.mjs /absolute/local-device.toml | ACM 自加 | 保留。ACM 运行时或工具自身契约。 |

### `scripts/stage-codex-native-migration.mjs`

| 调用 | 校验内容 | 归类 | 处理与依据 |
| --- | --- | --- | --- |
| [13](https://github.com/dexsoft04/agent-capability-manager-/blob/11906571ef8f06a0b0083e100f7cb7634fed5aa7/scripts/stage-codex-native-migration.mjs#L13) | message（MIGRATION_INPUT，由调用者提供条件或细节） | ACM 自加 | 保留。ACM 运行时或工具自身契约。 |
