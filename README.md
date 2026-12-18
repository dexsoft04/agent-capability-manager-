# Agent Capability Manager（ACM）

独立 CLI 和可选的 Orca 管理面板。ACM 按工作区和任务装配技能与指令，把生成物放进每次启动独有的目录；不安装上游资产、不编辑项目配置。需要 Node.js 22+，无 npm 依赖；不需要先安装 Orca。

**Codex 默认走普通入口**：账号和安全设置仍由 Codex 管理；ACM 按工作区和角色选择业务能力。[本机入口](docs/native-pilot.md) · [旧业务迁移](docs/microbeam-migration.md)。下面用隔离的 Pi 示例上手。

## 五分钟上手：只用合成数据，不启动模型

```sh
node scripts/demo.mjs
```

把输出中的 `root` 填到 `D`，以下命令只读示例或写系统临时目录。建议在干净的测试环境执行；若检查发现已有权限策略、项目发现源或其他可能承载安全门禁的设置，ACM 会拒绝装配，不应移除这些设置来让测试通过。

```sh
D=/填入上一步生成的临时目录
acm() { node bin/acm.mjs "$@"; }
pi_demo() {
  action=$1; shift
  acm "$action" --policy "$D/policy.json" --device "$D/demo.device.local.json" \
    --project mcbeam --bot terminal --workspace "$D/microbeam" --engine pi --role reviewer "$@"
}
acm registry --policy "$D/policy.json"
pi_demo preview                           # 模式、原因、发现污染、指令来源及内容摘要；不写入
pi_demo doctor                            # 同上，另在临时 home 运行引擎 --version；不询问模型
pi_demo diff                              # 对比空会话
digest='替换为预览中的 digest'
pi_demo apply --expect "$digest"
session='替换为上一步返回的 id'
pi_demo diff --against "$session"
acm rollback --session "$session"
```

实际进入引擎需另行授权，例如 `pi_demo run --auth`。不传 `--auth` 时不继承已知 API key；传入时仅按引擎白名单临时继承已有同名环境变量，不读取或复制登录文件/会话。不要把密钥写进 JSON、启动参数或 prompt。不同引擎自己的认证仍生效；需要 OAuth、企业登录或认证助手的现有配置不会迁入，先在独立授权环境确认认证。`dsh` 首期是 headless，需 `pi_demo run` 的 `--engine dsh` 等价配置加 `--allow-limited -- '单行任务'`；不传未经验证的引擎选项。`--allow-limited` 只接受已报告的功能缺口，不豁免安全拒绝、必需 Hook/指令、版本或工作区检查。

## 配置职责

- **共享业务策略**：`examples/policy.json` 演示将选择规则集中在 ACM。选择是平台、Bot 策略、项目、任务角色的组合；不再维护 `Skills/profiles/` 或各引擎的业务 profile。模式从 `defaults → platforms → bots → projects → workspaceSkills → roleSkills → device.overrides[project]` 逐项覆盖；`projects`/`platforms`/`engines` 硬限制最终生效。依赖不会偷偷启用，通用项不能依赖仅显式项；缺依赖、冲突和循环报错。
- **本机设备**：存放在 Git 外，用 `*.device.local.json`；只记录 `platform`（可选 `id`）、资产源的本机绝对路径、项目允许的真实工作区路径、可选工作区别名 `aliases`、引擎入口、局部覆盖、逐内容指令批准和 Orca 绑定。不共享凭据。Windows 用常规本机盘符；不接受 UNC、WSL 路径、`.cmd` / `.bat` shell 包装器。Pi 若检测到会碰全局配置的 shell 安装包装器，须登记真实 Node CLI 文件。例如 `"pi": {"executable":"/absolute/path/to/node", "nodeEntry":"/absolute/path/to/pi/dist/bundle/cli.js"}`，也可用直接可执行的 Node shebang 入口。其他 Node 引擎同样支持 `nodeEntry`。
- **引擎自己的配置**：普通 Codex 始终使用调用者的状态根和默认配置，主动选择的原生引擎选项与 ACM 业务策略独立。Pi 可显式选择保留原生设置的试点；其余受限隔离适配不替代既有环境。不要把临时生成物复制进引擎用户配置。
- **外部资产**：可把 note-gen 的 `07_AI-Assets` 作为 `roots` 的值。正式技能路径是 `Skills/personal/<id>/SKILL.md` 与 `Skills/third-party/<id>/SKILL.md`；旧 `Skills/active/<id>/SKILL.md` 只是可登记的过渡输入。外部源同样靠逻辑根和明确相对路径登记。`source.kind` 描述来源，不决定可见性或平台。稳定 ID 重复、同一路径重复登记、多个逻辑根指向同一个选中原件都会报错。没有自动扫描或复制厂商目录；第三方原件保持只读。选定资产的 `SKILL.md` 正文及显式列出的 UTF-8 支持文件才进入会话，不带入上游 frontmatter、`agents/openai.yaml` 等许可配置。复制前仍应审查资产；密钥文件名和常见密钥样式检查不是保密扫描保证。

`microbeam` 工作区用项目 ID `mcbeam`；`gameplay-e2e-testing` 只在这里可选，即使其他项目在设备覆盖里强行选中也保持禁用。`notebook` 演示过渡来源；`film` 演示独立第三方来源和平台约束。模拟其他平台不触碰真实路径：

```sh
node bin/acm.mjs resolve --simulate --policy examples/policy.json \
  --device examples/devices/win32.json --project film --bot terminal --engine pi --role reviewer
```

## 能力与边界

**Instructions** 独立于技能。用 `instructions` 登记已审查的 Markdown 片段和可选 `when` 条件。所有条件同时匹配；顺序固定为基线 → 平台 → Bot → 项目 → 工作区别名 → 任务角色 → 引擎 → 设备；跨多层的片段按最具体层排序，同层按 `order`、稳定 ID 排序。示例在同一个 `mcbeam` 工作区用 `--role developer` 和 `--role reviewer` 并发装配，会得到两个不同的私有文件。重复原件、相同内容、相同 `slot` 和声明的 `conflicts` 不参与覆盖，直接报错。语义相反的任意文本无法可靠自动判定，发布前应人工审查。

预览列出来源、归一化内容的 SHA-256、设备批准状态和目标；默认不打印指令正文。从可信的独立来源审阅文本后，将预览中的摘要录入本机 `instructionApprovals[id]`，不要自动批量批准实际资产。拒绝从登记的工作区提升文本，也不改变其中的 `AGENTS.md`、`CLAUDE.md`、子目录指令或 Orca 生成的内容。不用 `--system-prompt` 替换安全规则。不批准、缺少可靠原生目标、或无法保留 Codex 原生指令预算时，只能产出私有 `bundle/instructions.preview.md`；设 `requiresNative: true` 的片段则阻塞。`native-target-planned` 只表示按文档放到了原生入口，不是模型已经读取/遵循的证明。

**MCP/Tools** 当前只做项目必需性诊断，不装载新服务；**Workflows** 不接管运行时调度、状态或门禁。**Memory** 明确排除：不读取、迁移、清理或同步引擎与 Orca 记忆。

**Hooks** 是另一个能力类型。`hooks` 声明可以校验、预览和对比，但首期不安装、不启动、不改原生 Hook。可选 Hook 明确标为 `declared-not-executed`；必需 Hook 一律阻止匹配的业务会话装配/运行，不以其他事件或一段指令替代。见 [Hook 边界](docs/hooks.md)。Orca 插件自身的终端启动接入不等于用户 Hook 注册器。

## 部署、回滚与证据

- [独立部署、Orca 权限及回滚](docs/deploy.md)
- [四引擎验证与未覆盖边界](docs/evidence.md)
- [终端固定上下文配对演练](docs/context-evidence.md)
