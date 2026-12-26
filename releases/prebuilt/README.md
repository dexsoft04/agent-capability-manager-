# ACM 预构建包与安装验收

| 目标机 | 安装包 |
| --- | --- |
| Linux x86_64 | [acm-linux-x64.tar.gz](acm-linux-x64.tar.gz) |
| macOS Apple Silicon 或 Intel | [acm-macos-arm64-x64.tar.gz](acm-macos-arm64-x64.tar.gz) |
| Windows 10 x64 | [acm-win10-x64.zip](acm-win10-x64.zip) |

整包摘要见 [SHA256SUMS](SHA256SUMS)。依赖、解包、安装、更新、回退和清理命令见 [用户级安装指南](../../docs/prebuilt-install.md)。

这三个包由 `main` 的源码提交 `8e85b925dd81d43a400cbc5c64be404eeb0583e5` 于 2026-12-26 UTC 构建。

```sh
python3 scripts/build-prebuilt.py 8e85b925dd81d43a400cbc5c64be404eeb0583e5 /path/to/output
```

## 本次验证

三个包通过 SHA-256 校验。用同一源码提交重复打包，三个包与摘要清单逐字节一致。

**Linux x64。** 空 HOME 安装并初始化成功，现用入口更新至本次源码。使用现用入口在另一个空 HOME 中运行 `acm init`，`acm -- codex` 在 PTY 中进入欢迎或登录界面。`acm init demo` 后用 `acm use demo` 选定 env，`acm -- printenv ACM_ENVS` 返回 `demo`。重复初始化后两份 TOML 的摘要一致，现用配置目录和链接的核对结果一致。默认帮助显示三步，`--advanced` 与 `--all` 的输出一致，v1 机器帮助列出 22 个命令。

**测试。** `npm test` 共 94 项，87 项通过，5 项跳过，2 项失败。两项失败均在改动前的 `0c8451b` 复现，涉及原生 Skill 别名验证和发现范围。

**macOS 和 Windows 10。** 已构建和校验安装包，实机待验。

## 历史验收（源码 2fa5d1d）

`npm test` 通过 88 项，按条件跳过 5 项。Orca 插件测试通过 98 项，按条件跳过 5 项。三个包通过 SHA-256 校验。

**Linux x64。** 现用入口通过用户级安装器更新。`mcbeam`、`devops`、`zigo2048` 的 `check` 保持 `ready`。`izhangxin` 的预览与 doctor 标出缺少的 `cls-mcp-server`。Codex stdio、Pi RPC 和 Claude 流式 JSON 均完成初始化或状态握手，退出 0，stderr 均为空。Orca 的 Codex 结构化 worker 接收并完成启动探针。Codex 和 Pi 进入交互界面，Codex 的 `--yolo` 在原生界面生效。三引擎显示两行启动提示，`codex-notebook` 返回版本并进入原生信任界面。

**Win10 与 macOS。** 本次验证构建产物。Win10 主机只做只读记录。

## 历史验收（源码 e6239a7）

`npm test` 共 130 项，125 项通过，5 项按平台或环境条件跳过。三个包通过整包 SHA-256 和内部清单校验。

**Linux x64。** 用户级现用入口升级后，`desc mcbeam`、`check mcbeam`、`doctor --engine codex --env mcbeam` 和 `registry` 默认分别输出 9、1、9、12 行。`check mcbeam` 返回 `ready`。`doctor` 显示 Codex 0.180.0 与 22 个可核对的原生 Hook 注册。旧版和新版在同一运行状态下的 `desc`、`doctor`、`registry` JSON 逐字节一致。高级帮助按四组列出命令。对现用 env 执行删除预览后，定义文件的内容、权限、inode 和修改时间一致。临时 HOME 中，文本和 porcelain 计划均列出引用的 `.env`，两种模式均须使用 `--yes` 才删除。

**macOS 和 Windows 10。** 实机安装和启动尚未验收。

## 历史验收（源码 e317752）

在 Linux x64 上用 Python 3.14.4、zlib 1.3.1 和 Go 1.26.4 同日构建两次，三个包和摘要清单逐字节一致。用 `SOURCE_DATE_EPOCH` 指定前一 UTC 日后，三个包的内部文件仅 `release.json` 中的 `buildDate` 不同。

`npm test` 共 129 项，124 项通过，5 项按平台或环境条件跳过。

**Linux x64。** 用户级现用入口升级后，空 HOME 中公共模板的九组示例分别去注释，均可由预览解析。命名模板创建后，`acm --env demo -- printenv ACM_ENVS` 输出 `demo`。`mcbeam` 默认预览输出 8 行，机器预览与更新前逐字节一致。在已有 `.env` 的目录运行 `acm` 显示该路径、所选 `mcbeam` 和本机 env。程序版本及启动提示均显示 `acm(0.1.0 2026-12-25)`。本机公共和命名 TOML 的内容摘要、权限及修改时间均一致。

**macOS 和 Windows 10。** 已构建并校验本版安装包，实机安装和启动尚未验收。

## 历史验收（源码 4e48af6）

`npm test` 共 128 项，123 项通过，5 项按平台或环境条件跳过。回归用例覆盖 Codex wrapper 的组可写状态目录、失效的规则链接、原生禁用的 Skill、不可解析的原生配置，以及 ACM 自身策略的权限与解析检查。预览的 `native.warnings` 列出无法装配的原生能力，入口仍可启动。

## 历史验收（源码 0be49e3）

**Linux x64。** 本次 `npm test` 共 128 项，123 项通过，5 项按平台或环境条件跳过。用户级现用入口更新后，在含 `.env` 的验收目录核对了 Codex、Pi 和 Claude 的两行提示。最终包的 Codex 与 Pi 进入交互界面后无输入退出 0；Claude 仅确认了提示。`codex-dev` 和 `codex-devops` 均返回 `codex-cli 0.180.0` 且 stderr 为空。`mcbeam` 与 `devops` 的 Codex Skill 分类与 `desc` 一致。独立目录和原生参数使用隔离的带前缀入口验证。此前 `3ef0a70` 实机用用户级安装器更新现用入口后，Codex 的 `--yolo` 及 `--no-daemon -C` 均进入交互界面并退出 0。Pi RPC 的 `get_state` 返回成功，Claude Code 的原生帮助与未知选项错误均通过 ACM 返回。preview 标注了 `-p`、`--add-dir` 及配置覆盖。

Orca 的 Codex 和 Pi worker 均通过已更新的 ACM 入口进入结构化模式。Codex worker 完成回报。Pi worker 的模型请求收到提供方用量上限错误，独立的 Pi RPC 实测通过。

历史验收在隔离用户根从 `8e91cb2` 更新到 `5c9fe57`，经用户级入口验证全局帮助、20 个子命令、零配置和错误流。执行了 sh、bash、zsh 和 Codex 0.180.0、Pi 1.11.0、Claude Code 2.1.357 的版本探针。15 组现有 env 的只读预览与基线一致。回退只改版本指针，清理移除全部 84 个程序路径，配置、资产真源、导入 ZIP 和原生配置的样本逐字节一致。

**macOS。** 已构建并校验 arm64/x64 脚本包。安装、启动和清理仍待 macOS 实机验收。

**Windows 10 x64。** 在 Orca 新终端和单一临时目录实测基线 `8e91cb2` 包的更新、回退和清理。清理在模拟的在用程序标记存在时拒绝操作，移除标记后清空该程序根。该包的零配置 CMD、PowerShell、argv/cwd、退出码及三引擎裸名版本均通过。

基线包的 Codex 0.180.0 核对了 14 个原生 Hook 注册与 121 个所选 Skill 和工作流入口。Codex、Pi 0.84.2、Claude Code 2.1.357 的 `mcbeam` 新会话均进入交互界面并退出 0。此前的 CreateProcess 拒绝访问未复现，历史数值错误码和触发条件仍未知。复测中的两个候选 EXE 字节相同，均无网络下载标记。Win10 现用 r3 短入口仍保留。

该次验收包含 PE32+ x64 控制台启动入口。包通过现用短入口更新，普通 CMD 与裸 Codex 版本启动退出 0。隔离空 ACM 配置下，`codex-notebook` 预览为 candidate，原生版本启动退出 0；尚不存在的 wrapper 状态根和 profile 不再被 ACM 提前拒绝，账号资产未改动。真实 env 下空 notebook 账号目录缺少所选 Skills、MCP 和 Hooks 时仍按设计 fail closed。真实取钥与原生 Hook/MCP 的端到端执行需实机验证。
