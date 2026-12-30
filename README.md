# Agent Capability Manager（ACM）

ACM 按场景为新会话装配规则、Skill、MCP 等能力并注入启动变量，既节省默认上下文和 Token，也减少模型发现和选择能力的成本。取舍见 [ACM env 设计](docs/env-design.md#目的)。

ACM 装配支持 Pi、Codex（含独立 Notebook 账号）和 Claude Code。其他程序可用 `acm -- PROGRAM [参数...]` 启动，原生参数原样传递。

## 三步开始

1. **安装。** 下载对应平台的 [预构建包](releases/prebuilt/)，按 [安装指南](docs/prebuilt-install.md) 校验、安装并设置 PATH。
2. **初始化。** 运行 `acm init`。
3. **启动。** 在项目目录运行 `acm -- codex`。

按场景切换时，用 `acm init --env NAME` 建立 env，在项目目录的 `.env` 写入 `ACM_ENVS=NAME`。单独运行 `acm` 可查看当前选择和本机 env。

更多命令见 `acm --help --advanced` 和 [高级用法](docs/advanced.md)。
