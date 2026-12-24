# Codex 旧入口等价核对

[示例迁移策略](../policies/codex-entry-parity/config.toml) 以合成的工程与笔记场景说明如何核对 Codex 的有效 Skill 目录、原生 Hook、Workflow、参与者与 MCP。实际清单和设备授权由操作者单独维护。ACM 预览不会注册能力，也不会改变原生发现、账号根或权限。

- `selected` 列出需要保留的原选择集。用 `visible`、`explicit`、`disabled` 核对有效用户目录，包括调用模式、可信原件和路径。其他引擎的 Skill 元数据不决定 Codex 的隐式调用策略。
- `nativeHooks` 记录 Hook 事件、脚本相对路径和登记数；`workflows` 和 `agents` 核对文件存在；`mcp` 和 `projectMcp` 核对必要服务登记。原生加载与审批仍由 Codex 决定。
- 命名 env 与审计项目通过示例中的 `profiles/demogame.toml` 等文件关联。设备必须将同一规范路径登记到 `workspaces` 和 `acmProfiles`。独立开发者指令还需要设备逐内容审批。

## 预览与验证

在项目之外拷贝需要的示例 TOML 并维护本机授权。目录和文件应仅可由操作者写入。先用私有设备文件与 [Linux 设备示例](../examples/devices/codex-entry-parity.linux.toml) 对照，再在获准工作区查询。

```sh
node bin/acm.mjs preview --policy "$PRIVATE_ACM_DIR/config.toml" --device "$PRIVATE_ACM_DIR/device.toml" \
  --engine codex --env demodev --workspace "$WORKTREE" --json
```

`native.contract.skillsStatus = matched-static` 表示静态 Skill 检查通过。`native.contract.gate = blocked` 持续阻止未验收的真实替换。报告区分已登记 MCP、Hook 引用和 Workflow/参与者文件存在。原生 `-p` 可改变 Skill 索引，用户规则、根 Hook 及参与者仍由实际原生根加载。单独核对同源的项目链接与显式 Skill，独立状态规则或不同原件会阻断。

`test/codex-contract.test.mjs` 使用合成配置覆盖匹配、漂移和阻断。具备固定 Codex 版本及运行依赖时，`node scripts/codex-ordinary-root-probe.mjs` 以合成用户目录对照原生命名参数和独立原生根。探针只渲染本地目录，实际 Hook、Workflow、MCP 与会话加载仍需独立验收。
