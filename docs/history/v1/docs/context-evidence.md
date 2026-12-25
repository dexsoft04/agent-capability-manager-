# Codex 指令迁移的隔离对照

对照使用隔离用户根、同一工作树和相同模型设置，比较旧的原生命名配置与 ACM 注入同一份开发者指令后可见的消息、Skill 索引及工具 schema。两侧保持审批、账号和会话状态隔离。

```sh
node scripts/context-probe.mjs
```

默认使用合成平台指令。指定用户授权的本机暂存目录时，脚本读取 `demogame.md` 和 `demoweb.md` 作为本次对照输入，结果只含测量值。用户可在隔离目录复查项目、角色、指令 SHA-256 与文件来源。[设备侧暂存方法](platform-migration.md)

隔离渲染只能核对两个入口的可见输入和原生工具定义。首次模型请求、真实 MCP、Hook/Workflow 运行与 Orca 运行时需要同条件验收。
