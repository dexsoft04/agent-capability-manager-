# Agent Capability Manager（ACM）

ACM 在**新启动**时按工作区和任务选择业务能力。Codex 仍使用调用者的原生账号、登录、默认配置、权限和发现规则。ACM 不编辑项目规则、不安装技能、不更换用户状态根。独立 CLI 不要求安装 Orca；本机实测 Node.js 22+、Python 3.11+（`tomllib`）、Linux Codex 0.178.0。

## 配置入口与第一次预览

```text
ACM 配置根（不是 Codex 的用户目录）
├── config.toml          # 共享资产、项目选择和安全要求
├── profiles/            # 每个 ACM Profile 一个 TOML；只写差异
│   ├── devops.toml
│   └── notebook.toml
└── device.toml          # 本机资源路径、工作区、批准与可选 Orca 绑定；不提交
```

默认读取 `$ACM_CONFIG_DIR/config.toml`；未设置时用 `$XDG_CONFIG_HOME/acm/config.toml` 或 `~/.config/acm/config.toml`。也可显式传 `--policy FILE.toml` 和 `--device FILE.toml`；不传设备时用共享文件旁的 `device.toml`。**不指定 ACM Profile 就只用共享层。** 选择 `--acm-profile NAME` 才读取同根的 `profiles/NAME.toml`，按目录约定发现，无需维护名单；本机仍必须明确批准该工作区。`-p` / `--profile` 始终是独立的 Codex 自身选项。

只做合成预览，不启动模型：

```sh
node scripts/native-fixture.mjs
# 将 F、P、D、W 设为夹具输出中的 home、policy、device、microbeam（隔离账号演练）
HOME="$F" node bin/acm.mjs preview --policy "$P" --device "$D" \
  --project mcbeam --bot terminal --engine codex --role reviewer --workspace "$W"
```

使用实际资料前先读[已有入口等价核对](docs/codex-entry-parity.md)。目前 Codex 合同保留旧工程 119 项和 notebook 29 项默认可见用户技能，**不裁剪、不切换真实入口**；实际 Hook、Workflow、MCP 等仍须验收。ACM Profile 不是另一个账号，也不表示绕开必需能力。实际配置从 [Codex 共享 config.toml](policies/codex-entry-parity/config.toml)、[单环境文件](policies/codex-entry-parity/profiles/mcbeam.toml) 与[设备占位示例](examples/devices/codex-entry-parity.linux.toml) 开始。

## CLI、Orca、配置和回退

- [配置设计与 TOML 字段](docs/configuration.md)：默认、覆盖、权限、冲突、Codex 原生技能字段、Claude Code 元数据及 JSON 一次性迁移。
- [部署、CLI 和 Orca](docs/deploy.md)：显式切换只影响新启动，现有会话、账号、状态及记忆继续由原生入口负责。停止使用 ACM 即回到旧入口；`rollback --session` 仅清理 ACM 投影。
- [本机适配范围](docs/native-pilot.md) 与 [Hook 边界](docs/hooks.md)：本期先交付 Codex，其他引擎的现有适配不作为切换前置；不接管配置、Hooks 或 Workflow 运行时，MCP 静态登记不等于会话可用。
- [上轮窄试点迁移](docs/microbeam-migration.md)、[上轮合成上下文配对](docs/context-evidence.md) 和 [历史四引擎证据](docs/evidence.md)：是历史验证，不充当本轮全目录等价证明。

用户只维护 TOML。机器输出、会话投影记录、Orca 清单和引擎要求的 JSON 仍是各自的协议格式。不要把账号密钥写进策略、设备、命令行或指令；Memory 不在 ACM 迁移范围。
