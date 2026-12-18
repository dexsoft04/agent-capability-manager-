# ACM 配置、Profile 与本机授权

## 日常使用：只有共享基线，可选差异

只有 `version = 1` 的 `config.toml` 即可预览，不需要项目、角色、Bot、工作区标识、技能注册表或迁移合同。[最小示例](../examples/minimal/config.toml) 与[只写技能差异的 Profile](../examples/minimal/profiles/foo.toml)。不要把这里的 `config.toml` 当成 Codex 自己的配置。

- 基线不读 `profiles/`；`--profile foo`（标准启动）或管理命令的 `--acm-profile foo` 才按文件名读取 `profiles/foo.toml`。用小写字母、数字和连字符。显式 `default` 也只是普通名称，不代表共享层。不得提供文件路径、内部 `id` 或链接。每次重新从共享层合并，未指定的能力保留，不从上一次会话继承。未知文件和键报错。
- 通用 Profile 可按稳定键覆盖 `defaults`、`platforms`，以及 `[[skills.config]]` 按原件路径覆盖；不允许移除共享的必需 Hook、工具、指令、安全限制。用 `acm --profile foo -- codex -p dev` 启动；`-p dev` / Codex 的 `--profile dev` 属于首个 `--` 后面的引擎。老的显式 `--project` 和 `--role` 只用于数据驱动的旧作用域或专用迁移策略。
- `preview` 或 `resolve` 没有引擎或设备时只返回配置解析，`executionAllowed: false`、无计划摘要。需要工作区核对再提供 `--engine codex` 与可信设备配置；标准启动不要求 `run` 或 `--engine`。

## 本机权限与调用端

在操作者独立控制的配置根维护 `device.toml`（建议目录 `0700`，文件 `0600`，不提交）。需要 `version = 1`、`platform` 和工作区授权。`allowedWorkspaces` 是共享基线及可信根中通用 Profile 的精确真实目录列表。一次授权后复制、改名无需二次登记；可用 `[acmProfiles]` 为给定名称配置更窄的授权，该键存在时只认其列表。已登记 `[workspaces]` 项目专属路径不能用普通授权取代；历史迁移需要独立的设备 Profile 授权及工作区登记。设备可另外映射资产 `roots`、本地引擎入口 `engines` 和按内容 SHA-256 的 `instructionApprovals`，这些不从 Profile 推导。

`[orca]` 是同文件内可选的 **Orca 适配器**映射，不是核心权限。用 Orca Workspace ID 匹配本机目录，再选择 `acmProfile`（旧入口可传 `project`）和允许的 `engines`。Bot 路由由调用方自己转换成逻辑 Profile 名称；不向 ACM 传宿主身份充当授权。预览或启动都必须通过同一设备与可信配置检查。工作区及其 Git 根内的操作人配置、符号/硬链接文件和非受信路径不会用于运行。外置根、指令和执行入口的保护不随复制而转移。

## 技能差异

`[[skills.config]]` 每条只接受 `path` / `enabled`。相对路径以**共享配置根**为准而非 `profiles/` 或 cwd；`@资产根ID/…` 使用设备绑定；绝对路径须与唯一、已安装、可信的个人原件匹配。同一层的规范化重复拒绝。通用 `enabled = false` 只在不与原生明确启用及更高层冲突时生成会话级禁用；`true` 不安装、不解禁。资产冲突、项目同名、官方/插件来源、无法证明的引擎层和调用限制冲突拒绝。Codex sidecar 的 `allow_implicit_invocation` 与 Claude Code `disable-model-invocation` 按各自语义审查，`user-invocable=false` 不等于禁止模型调用。

## 完整 Codex 配置的装配预览

独立配置根在共享文件中设置 `version = 1`、`engines = ["codex"]` 和 `[codex]`。每份 `profiles/<name>.toml` 按表键递归叠加差异，数组整体替换，事件内的 Hook 顺序随数组保留。配置名只用于定位文件。设备授权、Orca 映射与旧目录审计使用独立入口。

| 配置字段 | 装配结果 |
| --- | --- |
| `codex.instructions` | 依次拼接 `common`、`user` 得到原生 AGENTS，`developer` 单独进入开发者指令 |
| `codex.skills.<id>` | 保存发现路径、源码和 sidecar 摘要。状态为 `inherit`、`visible`、`explicit` 或 `disabled`。仅把 `disabledPaths` 转为原生禁用规则，显式调用由原生 sidecar 控制 |
| `codex.selectedSkills` | 保留原作者选定的子集，目录中的其他项继续按实际状态装配 |
| `codex.settings`、`codex.nativeRefs` | 原生模型、功能开关、插件、记忆策略等进入配置预览。账号、信任、设备及其余原生设置按原位置引用 |
| `codex.mcp.<id>` | 保存启动参数、工具环境变量名称、超时和启用状态。`environmentRefs` 指向原生设置，预览只列绑定，不获取凭据或启动服务 |
| `codex.hookSource`、`codex.hooks` | 按来源生成内存中的 hooks.json 或 TOML 事件组，保留 matcher、命令与超时 |
| `codex.participants`、`codex.workflows`、`codex.dependencies` | 生成参与者 TOML，检查显式工作流的参与者、入口与依赖摘要引用。脚本和工作流文件由原生根提供 |

```sh
node bin/acm.mjs preview --policy "$PRIVATE_ACM_DIR/config.toml"
node bin/acm.mjs preview --policy "$PRIVATE_ACM_DIR/config.toml" --acm-profile "$NAME"
```

输出中的 `codex` 是完整合并内容，可能包含私有指令和命令。`codexAssembly` 列出内存装配的文档摘要、技能状态计数和外部依赖。默认视图只含共享值，`inherit` 等待原生环境提供实际状态。完整装配处于 `preview-only`，缺少逐内容批准、原生服务及权限验证、工作流验收和受信放行时，不能用于替换原生配置。`apply`、`run` 和 Orca 本机启动均受门禁保护。

## 旧设置迁移与审计隔离

1. 不要为过校验直接删旧 `[bots]`、Hook `profiles[].bot`、指令 `when.bot` 或 `[orca].*.bot`。解析器/转换器拒绝旧字段并报 `BOT_MIGRATION`，不会静默移除。列出旧 Bot 实际启用、禁用、必需 Hook 及指令选择，用新的**调用端路由**选明确 Profile；将作用范围和能力限制保留在显式项目/角色/工作区策略。有禁用或专属限制（例如局限于某个项目的技能）时，用旧策略同时对授权与未授权入口做差异核对，不能把它变成无条件共享默认。
2. 旧 JSON 可用 `node scripts/migrate-acm-config.mjs policy OLD.json NEW_DIRECTORY` 或 `… device OLD.json NEW.toml` 一次性转换，不覆盖旧文件、不创建授权、不自动补项目 Profile。旧普通 Profile 自带项目或角色限制时拒绝自动迁移，先由操作者明确保留该限制；只有专用迁移策略例外。
3. 将[Codex 专用审计策略](../policies/codex-entry-parity/config.toml)放独立私有根，用显式 `--policy` 审计；不要与日常根混合。`codexContracts` 是可选专用数据，加载它必须选被合同覆盖的审计目标；只删条目、换 Profile 或退回共享层不能构成迁移验收。机器输出、运行投影、引擎协议不是用户维护的配置格式。
