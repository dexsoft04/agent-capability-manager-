# Codex 自定义注册迁出演练

目标入口是 `acm [--env NAME] -- codex [原生参数...]`。ACM 在校验设备授权、来源与信任后组装原生参数。右边的 `-p` 仍只选择 Codex 命名层。下文的转换在脱敏离线副本执行，现场入口和配置继续暂停变更。

## 迁出和保留清单

| 分类 | 迁出判断 |
| --- | --- |
| 原生基础与身份 | 保留账号、历史、记忆、权限、审批、官方能力、系统和项目规则及原生命名文件中的非迁出字段。对继承关系分别核对工程和 demonotes；旧 demonotes 独立根的行为不能根据同一根的 ACM 名称推定。 |
| 强制安全 Hook | 原地保留通用安全 Hook、执行门禁、管理层规则及其原生信任关系。只有已明确判为可选且能唯一定位的单处理器分组才可迁出。分组占位保持剩余 Hook 的原生编号；已声明强制阻断的处理器拒绝迁出。 |
| 可选 Hook | 固定来源 `roots.hooks` 下的 `config.toml` 或 `hooks.json` 仍按原生格式保管。候选以唯一绝对脚本名的 basename 为 ID。一次性清单标记旧槽位及要退役的信任后缀，外置文件没有信任值。移到 SessionFlags 后由操作者重新原生审批。 |
| 子 Agent | 可迁出已有直接子目录 `agents/*.toml` 的可选定义，外置到 `roots.subagents`，只扫描根的直接 `*.toml` 文件，以 `name` 为 ID。带运行或权限覆盖、已有显式 `agents.<id>.config_file` 登记、内置角色及同名歧义保留归原生处理。 |
| MCP | 可迁出有唯一来源、使用绝对命令且能保留工具限制的可选 stdio 定义，固定来源 `roots.mcp/config.toml`。脱敏基线中的通用 Chrome/命名 CLS 裸 `npx` 和设备绑定的 node_repl 保留原生；实际 launcher 及权限另审。已有原生必需项也保持原样。 |
| 明确指令 | 从已盘点的原生 `<profile>.config.toml` 精确提取 `developer_instructions`，输出到 `roots.instructions/<profile>.md`。ACM 由人工逐内容批准后投递。模型等其他原生字段保持。知识库可分别提供 `demogame.md`、`demoservice.md`、`demoweb.md`，按真实旧层名称对照。 |
| 规则原件 | 公共配置引用 `rules/AGENTS.md`，五份命名配置均继承。旧的两份生成物只作基线和回退。原生用户级 `AGENTS.override.md` 优先于同层 `AGENTS.md`；`rules.file` 可指定这两种固定文件名之一。指向已生效同一原件时只读复用；指向不同原件则阻断。项目按目录独立遵循其 override 和顺序，ACM 不写入或切换任何覆盖文件。 |
| 已原生发现的 Skill | 保留原来的目录和链接。允许核对已发现的来源和受支持的会话禁用规则，保留原生强制禁用。裸启仍按原生规则发现这些既有资产。 |
| 新增 Skill | 安装时可以用 `acm link-skill` 建立逐 ID 固定发现入口，切换 Profile 时保持入口不变。完成安装和选择后[重新启动 ACM 会话](configuration.md#技能发现与重启)。迁出工具不创建链接。缺少可核验入口时保留原件并报告缺口。 |
| 独立 Workflow | 纯参数无法首次装配独立 Markdown Workflow。保留原件和未迁出记录，所需选择阻断。已有同 ID 的原生显式 Skill 可作为 Workflow 入口。 |

Codex 0.178.0 的离线 renderer 已确认，`skills.config` 的绝对路径启用项无法注册新 Skill；独立 `--workflow` 被拒绝；`model_instructions_file` 可改变模型指令，却仍同时保留原生用户和项目规则，因此不能用来切换用户级 AGENTS。同层 override 和项目规则的渲染顺序分别验证。 [固定版本 CLI 源码](https://github.com/openai/codex/blob/rust-v0.178.0/codex-rs/cli/src/main.rs) · [AGENTS.md](https://learn.chatgpt.com/docs/agent-configuration/agents-md)

## 一次性转换

提供位于 `/tmp` 的脱敏实体导出。只取固定格式的 `config.toml`、已有的 `<profile>.config.toml`、可选 `hooks.json` 及 `agents/*.toml`。别导出真实认证、记忆、运行目录或敏感参数。没有明确判为可迁出的项留在原生。下例是合成资产 ID，现场采用独立盘点后的选择。

```json
{
  "version": 1,
  "nativeProfiles": ["business"],
  "instructions": ["business"],
  "mcp": ["fixture"],
  "hooks": ["audit"],
  "protectedHooks": ["guard"],
  "subagents": ["migrated_agent"]
}
```

```sh
node scripts/stage-codex-native-migration.mjs /tmp/sanitized-codex-export /tmp/migration-decision.json
node --test test/codex-native-migration.test.mjs test/assembly-only.test.mjs
python3 scripts/codex-native-parameter-probe.py
```

第一条只生成权限为 `0700` 的临时目录。外置原生格式文件和 `migration.json` 按源文件摘要、拟执行编辑、外置输出摘要和保留理由列出；登记格式无效、漏盘点命名层、试图搬迁没有等价参数的声明时失败，不生成部分候选。转换器没有应用子命令，没有输出替代原生 HOME，也没有复制原生信任账本。输出中的源码、指令和参数仍是私有迁出素材；对外只随单提供判定和必要摘要。

第二条按清单在合成副本中演练。以源摘要校验每处修改，移除选定注册，把迁出 Hook 的分组换为空处理器占位，再按原注册文件的绝对路径加清单后缀核对默认和命名层的精确信任键。只退役这一旧键；其余条目和位置保持。测试专用的信任值只用于模拟“原生已审批”。公共和五个命名选择经过同一 CLI 路径并发启动模拟引擎，检查原生 `-p`、各自 argv、纯裸启差异、启动时省略待审 Hook、引擎失败收尾及按原始字节回退。原生参数探针全程使用临时 HOME 和断网夹具，调用 Codex renderer 及原生 Hook 审阅，零模型请求。

## 原生重新审批

`preview` 的 `native.selection.hooks.nativeReview` 报告待审的事件和分组/处理器位置。当前启动入口把这类装配问题作为诊断。运行 `acm -- codex` 时，即使该 ID 通过 `hooks.required` 选择，ACM 也会在投影失败后继续打开引擎，缺少该会话 Hook。仍依赖这项保护的入口须保留原生登记。

新迁移可使用 [`hooks.managed.codex`](managed-hooks.md)。该显式入口要求投递及审批条件满足后才启动 Codex。

在隔离演练中，先用与最终投影完全一致的 `-c hooks.<Event>=…` 打开原生交互式 Codex，核对事件和位置，完成引擎原生审阅后退出。再次预览同一 env，确认匹配，再执行测试请求。通用配置同时选中多组时，省略未选组的处理器仍需留空分组，以保留原生审批的位置。审批材料和命令保留在操作者本机。

Codex 原生审阅界面允许跳过进入会话。[原生 Hook 信任](https://learn.chatgpt.com/docs/hooks#review-and-trust-hooks)

在 Linux 用 `python3 scripts/codex-hook-migration-probe.py` 复验 Codex 0.180.0 的本地原生事件、单次触发、待审时的启动行为、env 优先级、裸启差异和按字节回退。加 `--installed` 可测试 PATH 上的 ACM。探针用临时 HOME，断开外部网络，通过原生交互界面仅审阅合成 Hook。

## 裸启差异与回退

迁出演练完成后，裸 Codex 仍携带保留的原生发现、强制 Hook、设备授权和历史；它不会自动得到已迁出的可选定义或已移走的开发者指令。未选的命名层同样不会收到相应会话参数。受控启动失败不会先写入一半原生配置。

现场应分别核对有效 HOME、cwd、原生 `-p` 以及每个操作主体的启动路由。若某个入口仍依赖该保护，继续保留原生登记。离线回退已验证输入备份按字节恢复、合成角色原位恢复，以及退出后清理 ACM 私有会话。

已用实际 CLI 将六份去重配置与 ZIP 逐类、逐 ID 核对。这个核验只证明静态选择；六种会话启动的可执行性证据来自合成迁出副本。核心回归为 59 项，Orca SDK 入口共运行 71 项，其中 59 项与核心重叠、12 项为 Orca 专项。原生参数探针独立运行。
