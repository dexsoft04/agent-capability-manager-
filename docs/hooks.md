# 历史 Hook 声明与原生门禁

本页记录早期通用 Hook 声明。现行 `SessionStart` 由原生 Agent 在进程启动后按事件和信任执行。ACM 原样传递原生 Hook 参数，包括 Orca 提供的 Codex `-c hooks.state=…`。preview 只标注有原生配置覆盖，Hook 的定义、信任、审批及执行由引擎和用户决定。ACM 的 [启动变量](env-design.md#启动变量) 在创建进程前装配，并通过授权取值接口处理声明的密钥引用。

Hooks 是一类独立能力，不和技能注册目录、任务角色 Instructions 或 Orca 的固定 `agent.launch.before` 适配代码混用。示例来源是 `Hooks/personal/<id>/` 与 `Hooks/third-party/<id>/`，也可登记外部源；注册表用稳定 ID、逻辑根和版本联结来源。第三方原件保持只读；预览中的 `present-unreviewed` 仅表示发现目录，不证明版本内容、签名或审批。首期不读取、拷贝、注册或运行这些目录的脚本。

每条声明配置一个 `surface` 和该面的事件、`scope`、`order`、profile 选择器、`conflicts`、设备依赖 ID、人工审批要求、`timeoutMs`、`onFailure: pass|deny` 与 `required`。选择器可独立约束项目、平台和引擎；不匹配宿主或 Bot 身份。设备用 `hookDependencies` 绑定本地依赖位置；预览只检查路径可读，不探测脚本行为。排序以 `order` 为主，稳定 ID 次之；同面、同域、同事件、同顺序同时选中时拒绝，不在面之间定义全局时序。冲突、来源重复、不一致的原生事件或失败策略也会报错。必需 Hook 必须声明 `onFailure: deny`，当前永远阻断匹配 profile；可选 Hook 明确标 `declared-not-executed`。

| 作用面 | 原生含义 | 本期支持 |
|---|---|---|
| Orca 生命周期 | Orca `agent.launch.before`、`agent.prompt.before` 等，Orca 带实际作用范围、2 秒约束及不同事件的拒绝语义 | ACM 自身采用受控终端启动适配；通用 Hook 声明只预览。观察事件不能改成阻断门禁。 |
| Codex | 版本相关 `SessionStart`、`PreToolUse`、`PostToolUse`、`Stop` 等原生 Hook | 声明名称校验，不生成 `hooks.json` 或恢复真实 home Hook。 |
| Pi | 扩展事件 `session_start`、`before_agent_start`、`tool_call`、`tool_result` 等 | 声明名称校验，不装载声明中的扩展；不禁用已有门禁来强行运行 profile。 |
| Claude Code | 原生 `SessionStart`、`PreToolUse`、`PostToolUse`、`Stop` 等，与策略/managed settings 一起工作 | 声明名称校验，不写 `.claude/settings.json`，不以用户 Hook 覆盖管理员门禁。 |
| DeepSeek dsh | Cordis 事件如 `tool/call`、`tool/result`，监听不证明可以阻断 | 只描述事件，不把通知当作安全拒绝。 |
| Git | `pre-commit`、`commit-msg`、`pre-push` 等仓库生命周期 | 只读；不写 `.git/hooks`、`core.hooksPath` 或 Git 配置。 |

面向后续的执行边界：按原生面逐一验证事件、阻断能力、事件数据最小化和权限；为每个受信任版本固定来源摘要，人工审批后才可注册；定义单面顺序、超时/失败测试、并发锁和审计。任何适配器不能实现要求时先拒绝，不把 `deny` 转成 `pass`。审计应只记录版本/摘要、作用域、时序、决策、失败代码，不记录 prompt、凭据或完整工具输入；原生管控应保留，回滚只移除 ACM 自己注册的实体。**这些注册、运行时审计与回滚均未实现**；本期会话清单只记录声明快照和产物摘要，`rollback` 仅清会话目录，没有 Hook 副作用需要撤销。
