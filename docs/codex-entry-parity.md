# Codex 旧入口等价核对（先迁移，不裁剪）

[Codex 共享等价合同](../policies/codex-entry-parity/config.toml) 与其 `profiles/` 单环境文件 是 Codex 的五类业务职责迁移合同。它与上轮三项技能的窄试点是两条不同路径：窄试点继续用于历史复现，不是本轮等价策略。新合同不会被自动选用，不生成 profile、不切换账号根、不修改用户配置，也不发出 `skills.config` 覆盖。保留原来的有效目录，即便可见项多于旧静态选择集。**当前合同只作只读核对，仍阻止未经运行验收的替代启动。**

| 旧入口 | ACM 合同及行为 |
| --- | --- |
| devops / `codex`、`codex-dev`、`codex-devops` | 固化 107 个原选定技能的可信原件引用；检查实际 119 可见、1 显式、9 禁用，不屏蔽额外 12 项。保留原工程 AGENTS、Hook 注册和 task-execution Workflow/参与者引用；基础 MCP 只核对登记。 |
| notebook 的真实独立入口 | 固化 13 个原选定技能；检查实际 29 可见、1 显式、99 禁用，不屏蔽额外 16 项（包括 4 个只在工程选择集的已启用项）。用调用者原生根核对内联 Hook 和 3 个参与者。把 notebook 指向不等价的 devops 根只会阻塞，不为通过而切根或改变禁用。 |
| Microbeam / Zigo2048 的后端开发与审查 | 指令按 `mcbeam` / `zigo2048` 项目选择、独立逐内容批准；两个角色在本轮均继承旧工程完整目录，不沿用窄试点角色裁剪。原生项目 AGENTS 和已安装资产不改。 |
| iZhangXin | 继承工程合同并要求 `cls-mcp-server`。默认根若未登记该服务、旧引擎选项仅有登记但未验收，均明确阻塞。仅可在私有暂存提取指令并把 MCP 明确标成延后，不生成可用的替代启动。 |

`selected` 固化原选择集；`visible`、`explicit`、`disabled` 固化观测到的有效用户目录。身份核对包括选定原件的可信根、发现路径、原生禁用与 Codex sidecar；`SKILL.md` 的其他引擎控制标志不被当作 Codex 显式策略。新的/缺失的/漂移的用户技能会报告，既不禁用又不重启它们。官方目录及插件不纳入用户合同，当前保留由 Codex 自身掌控。技能原件不从知识库复制到真实引擎目录。策略不按名称猜用途、不迁移旧退役项、不排除游戏套件。

## 本地只读核对

将共享合同和需要的 `profiles/*.toml` 复制到项目之外、仅操作者可写的本机配置根（目录权限 `0700`、文件权限 `0600`）。在本机设备 TOML 中登记 `[acmProfiles]` 的 Profile 工作区授权，并在 `[workspaces]` 中把同一规范目录归给该 Profile 所选的审计项目。两项登记必须同时匹配。通过 `roots.skill-catalog` 指向包含所选技能目录的可信根，平台指导使用 `roots.guidance` 和逐内容人工批准。用下例做只读预览。 [本机设备示例](../examples/devices/codex-entry-parity.linux.toml)

```sh
node bin/acm.mjs preview --policy "$PRIVATE_ACM_DIR/config.toml" --device "$PRIVATE_ACM_DIR/device.toml" \
  --engine codex --acm-profile devops --workspace "$WORKTREE"
```

`native.contract.skillsStatus: matched-static` 表示只读技能核对通过，不是所有能力已经运行验证。`native.contract.gate: blocked` 为真实替换门槛；CLI `apply` / `run` 和 Orca 启动命令不能越过。`native.contract` 区分 `configured-not-connected`、脚本名称/事件引用计数和 `file-present-not-executed`。这些字段不含命令、权限令牌、配置值或原文。不执行真实 Hook、Workflow、自定义 Agent、MCP 服务或真实插件。

`native.contract.sameOriginProjectAliases` 列出已验证的显式技能目录别名。Codex 0.178.0 在项目技能发现开启时，对指向同一目录的个人与项目链接只保留一条有效目录记录，隐式索引保持一致。ACM 审计同时要求整个技能目录及 sidecar 同源，并拒绝别名路径上的独立状态规则。此处理只影响只读目录核对，原生加载仍由 Codex 决定。

仅当需要把含非指令字段的 iZhangXin 输入拆开做演练，并已明确逐项盘点时：

```sh
python3 scripts/stage-platform-guidance.py "$REVIEWED_LEGACY_FILE" "$PRIVATE_GUIDANCE/izhangxin.md" \
  --defer-mcp cls-mcp-server
```

该选项只允许一个精确登记的剩余服务，没有其它字段；只输出 `blocked-pending-tool` 和摘要，不承接服务配置、变量和任何批准。普通导入命令仍拒绝混合文件。不要把真实服务配置塞进 argv 或用任意 `npx` 下载/执行绕过现有门禁。

## 专用迁移配置如何选择 Microbeam

`profiles/mcbeam.toml` 在**此审计根**解析为 `project = "mcbeam"`，限定可选角色和默认角色；命名文件不是 Codex 原生配置，不选择另一个 HOME，也不直接读取旧 Microbeam 启动脚本。共享 `[projects.mcbeam]` 需要登记（当前没有技能覆盖），选择器由该 ID 匹配 `[instructions.mcbeam-platform.when]`（项目、引擎和设备逐内容批准参与实际计划）。`[codexContracts.engineering].projects` 用同一 ID 匹配唯一审计合同；`projectMcp` 只为对应项目加验证需求。`selected`、可见/显式/禁用目录、Hook 数量、Workflow/参与者路径是**旧基线**；但匹配、必需能力和未验收状态实际决定能否启动，不配置引擎，也不授予信任。调用者的原生根、Codex 基础/命名配置与原生权限决定运行时加载内容。

复制通用 Profile 只需文件改名和可信资产路径；复制此审计选择器若仍指向同一项目，仍对应原来的策略，不会创建新业务。新审计目标要显式登记新的项目 ID、独立确认适用的唯一合同及 projectMcp、指令选择与批准、目标设备工作区和按名称授权、引擎及原生状态根；若实际目录不同，先建立并审阅新基线，不以删减旧合同通过。在不改 TOML 格式的前提下，**把日常共享 `config.toml`/通用 `profiles/` 和本审计目录放两套私有根**，日常入口只指向前者，审计命令用显式 `--policy` 和专用 `device.toml`；保留原生旧命令作为回退。

## 复现全目录的离线证据

先在自己的私有临时目录，只读准备三项明确输入：用户技能根、工程基础 TOML 与 notebook 基础 TOML。夹具仅复制 `SKILL.md`、Codex sidecar 和重映射技能布尔规则；没有复制 Hook、脚本、插件包、配置其它字段、登录文件、会话或记忆。没有凭据和网络。夹具可能含私有文本，用完删掉；输出 JSON 才可随验收保存。

```sh
T=$(mktemp -d)
python3 scripts/catalog-fixture.py "$T/catalog" "$USER_SKILLS" "$DEVOPS_CONFIG" "$NOTEBOOK_CONFIG"
mkdir "$T/previous"
git archive fb58545 | tar -x -C "$T/previous"
node scripts/catalog-context-probe.mjs "$T/catalog" "$T/previous" \
  "$T/previous/policies/codex-platform-migration.json" before
node scripts/catalog-context-probe.mjs "$T/catalog" "$PWD" \
  "$PWD/policies/codex-entry-parity/config.toml" after
node scripts/codex-ordinary-root-probe.mjs
node scripts/codex-mcp-contract-probe.mjs
python3 scripts/codex-hook-workflow-probe.py    # pexpect、libseccomp；仅批准生成的临时夹具声明
```

`before` 的旧侧直接用 Codex 自身的技能规则，不套 ACM 过滤；新侧观察上轮已提交窄策略。`after` 核对新合同技能等价、无 `-p` 或技能覆盖参数，再独立渲染隔离数据；同时断言现实合同的运行门槛没有被跳过。用实际 Codex 0.178.0、同一模型/推理模式、相同 cwd、空历史、相同短提示。`indexBytes` 是所有可见技能索引行（包含同一组系统项），`messageBytes` 是消息内 UTF-8 文本字节，`toolSchemaBytes` 是 renderer 可见工具结构的独立序列化，不能相加冒充 token。未发真实模型请求、不测实时账号工具或 Orca 桌面首请求。合成 MCP 探针核对 app-server 返回的 schema、合法只读调用、错误类型由假服务拒绝、禁用写工具在到达服务前被 Codex 拒绝、缺登记的负例。不证明 CLS、浏览器或真实 node_repl 可用。

旧选择集与实际用户索引已经在脱敏隔离夹具按原规则复现：工程 119 → 119、notebook 29 → 29；Microbeam、Zigo2048 的开发和审查均 119 → 119，所有可见技能索引字节相同。仅平台指导合成标题让消息多 106–108 字节；可见的 2 个内置工具结构不变。不宣称真实账号工具、真实 Orca 首请求或 token 等价。

## 普通根装配的原生边界

- 工程以同一普通根开始，不需要更换账号或复制目录；目前“保留所见”不等于已独立装配/已验收，必需运行项仍阻塞。
- Notebook 的 104 个状态差异不是一个名称映射能解决的：要从工程根复现旧规则，需原生 `-p` 叠加 97 条禁用和 7 条重新启用。通用 ACM 技能配置不得解除原生禁用，也不为等价合同裁剪。合成原生叠加可以复现技能索引，但不会替换 `$CODEX_HOME/AGENTS.md`、根 Hook JSON 或根中自动发现的参与者。不能用任意 CLI overrides、覆盖信任、合并两套 Hook 或跨根复制账户状态冒充等价；当前安全可运行路径是保留审阅过的两个原生入口，ACM 仅核对，不代为路由 HOME。Codex 0.178.0 的 `app-server` 不接受全局 `-p`，命名配置用其支持的 `debug prompt-input` 或终端新会话核对；不把无此层的 app-server 证据冒充命名入口。
- 在生成的临时 HOME 中，真实 Codex JSON/TOML Hooks 都发生 `SessionStart` 与 `UserPromptSubmit`，后者能按 JSON/退出码 2 阻断，修改后的声明不沿用旧信任。实验只自动操作临时 TUI 的原生信任界面；不生成生产批准。固定假参与者在原生工具说明出现，进行中的 Hook turn 被中断，新进程恢复同一 thread 后重新触发 Hook 和拒绝。**不是**真实 task-execution 工作流、子 agent 发模型或业务任务提交的验收。

## 切换与回退

1. 保留原入口、账套、导入源和可恢复快照。已核对 Linux 静态路径与隔离目录，不先换原生命令、不裁剪技能、不把旧 notebook 根当业务路由重新实现。
2. 先选**一个**明确路径的现用环境、指定引擎版本和本机负责人。最小后续授权：逐项同意核对的指令摘要、Hook 脚本内容/声明及其无副作用测试输入、Workflow 指定的参与者和可中断样例任务；工具 owner 另行同意确切本机启动器、受限 credential 引用（不输出值）、授权工作区和只读资源。无需授权改全局配置、打开插件、上线或执行真实写操作。若实际参与者调度需要模型，则单独批准固定测试账户、模型和最小测试请求，不包含真实业务输入。iZhangXin 只在明确授权项目验证 CLS，另用未授权目录复核确实不可见/不可调用。
3. 单环境验收：保留原生备份和启动命令；同一 cwd 先跑前文 `preview` 检查合同快照。由操作者用原生命令新开验证会话（命名时保留其 `-p`），通过原生界面复核 Hooks 信任并测触发/拒绝/恢复；运行指定的最小无写 Workflow，记录有效参与者/权限并中断、恢复一次；对 MCP 只列 schema、测允许的只读输入、错误类型和拒绝写入，失败即停。只记录版本、摘要、事件/参与者 ID、权限结果和回退结果；不采集秘密、脚本正文或业务回答。现有 ACM 没有接纳实机验收证据的受信放行机制，不能手工删合同条目解锁。
4. 逐入口验收并具备受信放行机制才可切换。异常立即关闭已启用的 ACM Orca 接入或停止使用 ACM CLI，用原生命令与原有状态恢复；`rollback --session` 只删除 ACM 自己的私有投影，不改投影以外的任何原配置。其他引擎保留原适配，不是本任务的前置条件。
