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

将共享合同和需要的 `profiles/*.toml` 同时复制到项目之外、仅操作者可写的本机配置根（目录权限 `0700`、文件 `0600`）。用[本机设备 TOML](../examples/devices/codex-entry-parity.linux.toml)登记 `[acmProfiles]` 工作区授权和 `workspaces` 和 `roots.skill-catalog`（包含选中技能文件夹的可信根），以及平台指导所需 `guidance` 根和人工批准值。保留已知旧目录为可引用资产，适用时，再经授权迁它们的物理位置。用下例预览，不运行项目代码或引擎：

```sh
node bin/acm.mjs preview --policy "$PRIVATE_ACM_DIR/config.toml" --device "$PRIVATE_ACM_DIR/device.toml" \
  --engine codex --acm-profile devops --bot terminal --workspace "$WORKTREE"
```

`native.contract.skillsStatus: matched-static` 表示只读技能核对通过，不是所有能力已经运行验证。`native.contract.gate: blocked` 为真实替换门槛；CLI `apply` / `run` 和 Orca 启动命令不能越过。`native.contract` 区分 `configured-not-connected`、脚本名称/事件引用计数和 `file-present-not-executed`。这些字段不含命令、权限令牌、配置值或原文。不执行真实 Hook、Workflow、自定义 Agent、MCP 服务或真实插件。

仅当需要把含非指令字段的 iZhangXin 输入拆开做演练，并已明确逐项盘点时：

```sh
python3 scripts/stage-platform-guidance.py "$REVIEWED_LEGACY_FILE" "$PRIVATE_GUIDANCE/izhangxin.md" \
  --defer-mcp cls-mcp-server
```

该选项只允许一个精确登记的剩余服务，没有其它字段；只输出 `blocked-pending-tool` 和摘要，不承接服务配置、变量和任何批准。普通导入命令仍拒绝混合文件。不要把真实服务配置塞进 argv 或用任意 `npx` 下载/执行绕过现有门禁。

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
node scripts/codex-mcp-contract-probe.mjs
```

`before` 的旧侧直接用 Codex 自身的技能规则，不套 ACM 过滤；新侧观察上轮已提交窄策略。`after` 核对新合同技能等价、无 `-p` 或技能覆盖参数，再独立渲染隔离数据；同时断言现实合同的运行门槛没有被跳过。用实际 Codex 0.178.0、同一模型/推理模式、相同 cwd、空历史、相同短提示。`indexBytes` 是所有可见技能索引行（包含同一组系统项），`messageBytes` 是消息内 UTF-8 文本字节，`toolSchemaBytes` 是 renderer 可见工具结构的独立序列化，不能相加冒充 token。未发真实模型请求、不测实时账号工具或 Orca 桌面首请求。合成 MCP 探针只核对 app-server 实际返回的 schema，拒绝调用工具，不证明 CLS、浏览器或真实 node_repl 服务可用。

旧选择集与实际用户索引已经在脱敏隔离夹具按原规则复现：工程 119 → 119、notebook 29 → 29；Microbeam、Zigo2048 的开发和审查均 119 → 119，所有可见技能索引字节相同。仅平台指导合成标题让消息多 106–108 字节；可见的 2 个内置工具结构不变。不宣称真实账号工具、真实 Orca 首请求或 token 等价。

## 切换与回退

1. 保留原入口、账套、导入源和可恢复快照。已核对 Linux 静态路径与隔离目录，不先换原生命令、不裁剪技能、不把旧 notebook 根当业务路由重新实现。
2. 对每条真实终端及 Orca Codex 入口，审核本机指导与设备摘要；另行授权验证现有 Hook 的 trust、触发/拒绝/恢复，Workflow 的参与者与中断恢复，以及 MCP 已钉定的本机入口、环境变量引用、请求权限和有效 schema。iZhangXin 要验证 CLS 只在授权项目可用，不得为通过把它全局启用；保留现用入口直到验收。下一步需要把这些验收落实为受信放行机制，不得手工删合同条目“解锁”。不在本轮启用插件或更改真实服务。
3. 逐入口验收才可切换。异常立即关闭已启用的 ACM Orca 接入或停止使用 ACM CLI，用原生命令与原有状态恢复；`rollback --session` 只删除 ACM 自己的私有投影，不改投影以外的任何原配置。其他引擎保留原适配，不是本任务的前置条件。
