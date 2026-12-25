# Agent Capability Manager（ACM）

ACM 为新会话选择规则、Skill、MCP 等能力，并注入本次启动使用的环境变量。

## 三步开始

1. **安装 ACM。** 下载对应平台的 [预构建包](releases/prebuilt/)，按 [安装指南](docs/prebuilt-install.md) 校验并安装。将程序入口目录加入当前终端的 PATH。
2. **初始化公共配置。** 运行 `acm init`。默认在 `~/.agents/acm/` 下创建 `config.toml` 和 `profiles/`，已有文件会保留。编辑模板时，去掉所需示例的注释并按本机实际资产填写。
3. **启动 Codex。** 在项目目录运行 `acm -- codex`。也可以把 `codex` 换成已安装的其他程序。

运行 `acm preview` 查看当前选择和装配摘要。用 `acm preview --skills --mcp --hooks` 展开清单，用 `acm preview --json` 或 `acm preview --porcelain=v1` 取得完整数据。

在多个工作场景间切换时，运行 `acm init --env demo` 创建 `profiles/demo.toml`，只写与公共配置的差异。在项目根目录的 `.env` 中加入：

```dotenv
ACM_ENVS=demo
```

运行 `acm` 查看找到的 `.env`、所选 env 和本机可用 env。用 `acm preview --env demo` 预览指定环境，用 `acm --env demo -- codex` 临时覆盖项目选择。

更多命令见 `acm --help --advanced` 和 [高级用法](docs/advanced.md)。
