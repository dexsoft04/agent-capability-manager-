# 从原生配置独立迁移平台指令

[平台迁移示例](../policies/codex-platform-migration.toml) 使用合成的项目、角色和 Skill ID。旧环境的工作区、规则、原生 Hook、Workflow、参与者、MCP 与已安装 Skill 由操作者本机盘点。[订立检查合同](codex-entry-parity.md)

迁移前先核对独立原生入口的登录、状态根和 Hook 信任。旧命名引擎配置仍叠加在各自状态根，迁移或撤回 ACM 能力时保留原入口。[账号、原生配置与 ACM 能力](configuration.md#codex-账号原生配置与-acm-能力)

## 暂存并检查

先确认旧配置的字段。只有 `developer_instructions` 的输入可通过脚本原样暂存正文。其他字段需要单独核对。对于带单项 MCP 定义的输入，可显式用 `--defer-mcp SERVICE` 只暂存指导，并保留服务未验收的阻断。

```sh
D=$(mktemp -d)
install -m 600 policies/codex-platform-migration.toml "$D/config.toml"
mkdir -m 700 "$D/guidance"
python3 scripts/stage-platform-guidance.py "$REVIEWED_INPUT" "$D/guidance/demogame.md"
```

设备文件在项目之外维护。登记工作区和可信资产根，人工审阅正文并填写对应的 `instructionApprovals` 摘要。以下路径均为示例。

```toml
version = 1
platform = "linux"

[workspaces]
demogame = ["/example/worktrees/game"]

[roots]
guidance = "/example/private/guidance"
gameplay-skill = "/example/trusted/game-skill"
review-skill = "/example/trusted/review-skill"
plan-skill = "/example/trusted/plan-skill"

[instructionApprovals]
```

```sh
node bin/acm.mjs preview --policy "$D/config.toml" --device "$D/device.toml" \
  --project demogame --engine codex --workspace "$WORKTREE" --role reviewer --json
```

核对两个角色、项目原生规则和已有的同源 Skill。保留原生发现及签核。存在指令冲突、不可核对的项目或系统来源，或已登记的必需 MCP 未验收时，需保留旧入口，继续处理具体阻断。
