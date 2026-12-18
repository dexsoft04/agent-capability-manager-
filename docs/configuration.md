# ACM 配置与 Profile

## 共享层、本机权限、环境差异

- **`config.toml`**：共享能力的唯一维护入口。`registry` 登记共享资产；`projects` / `bots` / `instructions` / `tools` / `hooks` 和 `codexContracts` 按现有稳定键管理。指令仍需可信文件和本机逐内容批准。它不是 `~/.codex/config.toml`。配置根用 `ACM_CONFIG_DIR`、`XDG_CONFIG_HOME/acm` 或 `~/.config/acm`，也可用 `--policy` 指定本机文件。相邻 `device.toml` 是默认设备。
- **`profiles/<id>.toml`**：命名业务环境，相对同根查找。必需 `version = 1` 和 `project`（引用共享项目），可选 `id` 必须等于文件名；可限制 `roles` 和设定 `defaultRole`。不用 `extends`，不另设默认 Profile。复制并改名即可声明，未获设备授权不能启动。
- **`device.toml`**：`[roots]` 是设备真实资产根；`[workspaces]` 是唯一归属的真实项目路径；`[acmProfiles]` 是具体环境 ID 在哪些已登记路径获准；也可登记 `[instructionApprovals]` 等本机字段。工具认证由原有引擎提供，不把密钥放在 TOML，也不把本机设备文件提交。策略、设备及 Profile 文件由操作者维护在工作区和 Git 根外。

```toml
# profiles/backend-review.toml，文件名就是 ID
version = 1
project = "mcbeam"
roles = ["reviewer"]
defaultRole = "reviewer"
```

```toml
# device.toml 的授权片段；不是策略或启动默认
[acmProfiles]
backend-review = ["/example/workspaces/actual-checkout"]
```

## 合并规则

无 Profile 时仅共享层。显式选择时每次从共享层重算，不继承上一个环境或其他并发会话。`defaults`、`platforms`、`bots`、`projects`、`roleSkills`、`workspaceSkills` 允许环境按稳定键递归合并，冲突的标量以环境为准；非键控数组替换而不拼接（例如 Profile 的角色列表是该环境完整允许列表）。共享资产、指令、MCP、Hook、Workflow 合同仍放在共享配置，Profile 通过项目/角色引用；不能在环境覆盖中删除这些保护。继承不意味着安装。在共享计划里，原有旧式注册表模式仍按默认 → 平台 → Bot → 项目 → 工作区别名 → 角色 → 设备覆盖选择，并执行依赖检查。

对于使用 **Codex `[[skills.config]]`** 的配置，行只含 `path` 和布尔 `enabled`。绝对路径必须指向已安装 `SKILL.md` 的发现路径或同一真实原件；普通相对路径以共享 `config.toml` 所在目录为根（两层一致），不展开 `~`、环境变量或 glob。外部原件跨设备可用 ACM 专属 `@设备资产根ID/相对路径/SKILL.md`，这两者都不是原生 Codex 的相对路径约定。解析原件的真实规范化路径后，同层重复拒绝，环境同项显式覆盖（含 `false`），未列继承，不在总表不等于禁用。计划列出命中来源层和动作。此路径模式不可与历史 `registry` 三态筛选机制混用，以免同时管理同一目录。

```toml
[[skills.config]]
path = "@library/repo-practices/SKILL.md"
enabled = true
```

`true` 仅核对继续继承当前已安装原生技能，不安装、不重开用户禁用、不保证进入模型自动索引。`false` 仅为符合条件的唯一个人原件加新会话禁用，不写回文件，不覆盖明确原生启用规则，不接管官方、插件或项目技能。保留全目录的迁移合同会拒绝改变既有技能状态。可复制示例在 [共享层](../examples/codex-skill-overlay/config.toml)、[环境覆盖](../examples/codex-skill-overlay/profiles/without-example.toml)、[设备授权](../examples/codex-skill-overlay/device.toml)；这是语法演示，不是实际业务裁剪配置。

Codex 的隐式调用约束读取 `agents/openai.yaml` 的 `policy.allow_implicit_invocation`；Claude Code 格式读取 `SKILL.md` 的 `disable-model-invocation`（限制模型侧）和 `user-invocable`（用户入口可见性），不把后两者伪装成 Codex TOML 字段，也不启动 Claude Code 验证。报告区分明确 true、false 和缺失。如果共享正文限制模型调用而 Codex 侧缺少相应限制，或两端显式相反，`enabled=true` 预检拒绝并指明源文件；由资产负责人审核原件，不自动改 sidecar 或正文。单独的 `user-invocable=false` 不是禁模型。已经观察到的旧目录差异保留为迁移证据，不自动重写或削减全局清单。

## 切换与诊断

```sh
ACM_CONFIG_DIR="$PRIVATE_ACM_DIR" node bin/acm.mjs preview --acm-profile backend-review \
  --engine codex --bot terminal --workspace "$WORKTREE"
```

`--acm-profile` 和 `--project` 恰选一个；`--role` 受环境允许范围约束。显式 profile 文件找不到、字段引用缺失、TOML 语法和同层重复均报错，不回落共享层。独立原生 `-p NAME` 可和 `--acm-profile NAME` 一起使用，原生配置冲突仍拒绝。审阅同一选择的摘要后才能 `apply/run --expect …`。切换比对用同一个工作区，作用只在下次新启动；没有会话内热切或修改别的进程。Orca 面板仅列该工作区获准的名称，切换生成新的可审阅命令，不自动改写现有会话或该工作区原来的默认启动绑定。真实迁移合同门槛未过，仍留在原入口。

旧 JSON 只可一次性转换，不是运行入口，也不能和新配置并列维护：

```sh
node scripts/migrate-acm-config.mjs policy "$OLD_POLICY_JSON" "$NEW_DIRECTORY"
node scripts/migrate-acm-config.mjs device "$OLD_DEVICE_JSON" "$NEW_DIRECTORY/device.toml"
```

转换写入新目录/文件，不覆盖输入或原生引擎配置。旧共享和已声明 profile 转到独立 TOML；旧跨项目聚合若没显式 profile，会生成引用共享项目的同名 Profile，**不自动为工作区授权**。确认生成文件可供 CLI 和 Orca 读取后再做等价核对；JSON 的清单、机器输出和引擎原生规定不动。
