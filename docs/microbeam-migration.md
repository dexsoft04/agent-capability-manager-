# 上轮 Codex 窄试点：平台指导迁移

此页只描述历史三项技能试点；当前完整目录核对见 [Codex 等价合同](codex-entry-parity.md)。这里的 Python 指令暂存方法仍通用。

ACM 用登记的工作区、项目、设备平台和角色选业务能力。默认启动普通 Codex，项目不会选择另一份用户状态或覆盖配置。个人显式传入 `-p` / `--profile` 仍是 Codex 的独立功能：它不决定 ACM 业务范围，也不是迁移的前提。不要删除旧配置或改变原生登录、会话、记忆、权限、Hook 信任或官方插件来消除报错。

## 先按实际来源拆分

| 旧入口 | 只读对照 | ACM 去处与限制 |
| --- | --- | --- |
| Microbeam 平台层 | 现有文件仅含开发者指令。覆盖平台身份、按需知识检索、测试与只读观测入口、目标/授权核验、项目证据和缺口处理；没有环境选择或操作授权。旧说明提及 MCP，但实际文件没有该注册。 | `mcbeam-platform` 必需片段；将完整原文留在独立本机资产，项目内的 AGENTS 继续由 Codex 加载。现有业务工具和 `NOTE_GEN_VAULT` 环境照常由用户提供，未安装/未授权的工具不视为可用。 |
| Zigo2048 平台层 | 当前文件同样只有开发者指令；环境档案和 adapter 的实际调用不能由入口名称证明。 | `zigo2048-platform` 必需片段；仍须核验环境及授权。 |
| iZhangXin 平台层 | 同时包含指令和 CLS MCP；本机与知识库配置结构可能不同，依赖可执行入口、环境变量、服务和凭据。 | `cls-mcp-server` 在迁移策略标为必需且未经验证，阻止装配/运行。不能用只迁指令、忽略 MCP 当作等价；不复制定义、凭据或自动安装/运行旧命令。 |
| `codex` / `codex-dev` / `codex-devops` | Linux/macOS 现用普通 Codex 根继承工程基线；旧合同选择工程 Hook、Workflow、Custom Agents 和广泛技能；开发模型、记忆、审批和服务档不等于业务规则。 | 普通 Codex 继承，不接管这些文件。ACM 支持项目/角色范围的已登记技能和指令，不宣称迁完原工程全目录、Workflow 或硬门禁。 |
| `codex-notebook`、旧 `dev` / `doc` 引擎选项 | notebook 有不同基础指令、Hook、技能可见性、模型/记忆及独立状态。可选引擎层还有个人模型/工具设置。 | 不能把切根后的差异当业务选择下的等价迁移。保留现用入口和可选原生设置；在安全禁用、原生指导和治理等价验证之前不切换 notebook。真正用户边界可由调用者单独保留。 |

## 在独立私有暂存目录演练（不修改旧配置）

1. 新建自己的私有目录，复制本仓 [ACM 平台迁移策略](../policies/codex-platform-migration.toml) 到其中，并保留 `0600` 权限。策略和设备必须由操作者在受管工作区及其 Git 根之外配置，不能由项目提供。方案仅包含已登记的后端业务技能，**不是 107/13 项旧技能集合的完整映射**。
2. 明确用哪一份现有私有指令作基线。下面只迁移确认只有 `developer_instructions` 的旧平台层：不读任何登录/记忆资料，不修改输入，不生成引擎配置。脚本只输出摘要与长度，遇到其他字段退出且不落文件。

```sh
D=$(mktemp -d)
install -m 600 policies/codex-platform-migration.toml "$D/config.toml"
mkdir -m 700 "$D/guidance"
# OLD_MCB / OLD_ZIGO 由操作者填为已核实的本机旧输入文件路径；仅此一次。
python3 scripts/stage-platform-guidance.py "$OLD_MCB" "$D/guidance/mcbeam.md"
python3 scripts/stage-platform-guidance.py "$OLD_ZIGO" "$D/guidance/zigo2048.md"
```

3. 在 `$D/device.toml` 登记实际工作区、资产目录和逐内容批准。下例中的占位符必须替换；每个技能根指向含对应技能文件夹的真实目录。优先 `personal` / `third-party` 稳定目录；实际只有旧目录时可显式映射到现有个人原件，启动不扫描旧业务分组。Codex 只复用同名、已安装、身份可验证的个人原件，不能强行装入、改成隐式或重新启用已经禁用的技能。需修正策略时，核对实际状态，不解除原生保护。

```toml
version = 1
platform = "linux"

[workspaces]
mcbeam = ["/example/worktrees/actual"]

[roots]
guidance = "/example/private/staging"
gameplay-skill = "/example/trusted/gameplay-skill-parent"
review-skill = "/example/trusted/review-skill-parent"
plan-skill = "/example/trusted/plan-skill-parent"

[instructionApprovals]
```

4. `chmod 600 "$D/device.toml"`；先 `preview`，审阅独立原件并人工填写对应 `instructionApprovals` 摘要，再预览。两个角色分别检查；`developerInstructions: acm-selected` 仅是通过配置检查的计划，不代表当前模型已看到。

```sh
acm_platform() {
  action=$1; shift
  node bin/acm.mjs "$action" --policy "$D/config.toml" --device "$D/device.toml" \
    --project mcbeam --bot terminal --engine codex --workspace "$WORKTREE" "$@"
}
acm_platform preview --role developer
acm_platform doctor --role reviewer
acm_platform apply --role reviewer --expect "$DIGEST"  # 仅私有装配，可 rollback
```

获准真实启动后才换成 `run`。普通命令不用引擎配置名；如果本就有要主动使用的独立引擎选项，可在同次 `preview` / `run` 传 `--profile NAME`。与已有 `developer_instructions` 冲突、选项缺失、已有的技能禁用或不可证明安全的项目/系统设置会明确阻止，不改写、不回落。旧 `device.native.<项目>.codex` 要先迁移业务规则再移除；不能仅删除这一字段并沿用只选技能的旧策略。旧文件可保留以便回退或继续主动使用。

## 切换门槛与回退

- 验收每个真实工作区的旧/新指令、技能、MCP/工具、Hook/Workflow、官方能力及审批；确认新启动和原有会话恢复分别走的是预期入口。非空隔离探针不能替代真实账号、可信 Hook 执行、Orca Bot/Worker 或最终请求 schema 验证。
- 回退有两层：用 `rollback --session ID` 删除未启动的私有投影；停止用 ACM 命令或在 Orca 关闭已授权接入，不改变原生命令、旧 HOME、账号或配置。已有原生会话由原入口恢复，不运行同步器或清退脚本。
- 将来确认迁移后，note-gen 只保留资产原件及版本同步。将旧选择集和 wrapper 控制交给负责人；切换前保留原配置与同步器清单的本机可恢复备份，先在隔离环境验证，然后逐工作区且可回退地调整入口。这里没有改变同步器、真实共享目录或 Orca 运行态。
