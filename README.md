# Agent Capability Manager（ACM）

**业务和宿主依赖 ACM，ACM 核心不反向依赖它们。** ACM 是个人能力装配工具，不知道一个 Profile 的用途。终端、Orca、Bot 或业务启动器可按逻辑名称选择配置；它们不需要登记在 ACM，也不因此取得工作区权限。[设计决定与核查](docs/profile-boundary.md)

## 最小使用

配置根按 `$ACM_CONFIG_DIR`、`$XDG_CONFIG_HOME/acm`、`~/.config/acm` 查找，或显式 `--policy /可信路径/config.toml`。不使用当前仓库中的配置作为默认。最低只需 `config.toml`：

```toml
version = 1
```

如需差异，新增 `profiles/foo.toml`（文件名就是逻辑名称，不重复登记）：

```toml
[[skills.config]]
path = "/绝对路径/已安装的个人技能/SKILL.md"
enabled = false
```

```sh
acm preview                              # 只有配置时：静态解析，不验权
acm preview --acm-profile foo             # 同上，按文件名选叠加层
acm -- codex                              # 仅共享 config.toml，从当前目录启动
acm --profile foo -- codex -p dev         # foo 是 ACM；dev 是 Codex 原生 Profile
```

运行前，由操作者在私有配置根放置 `device.toml`，明确批准当前目录（绝对真实路径，不能由父目录继承）：

```toml
version = 1
platform = "linux"
allowedWorkspaces = ["/本机已批准的工作区"]
```

普通工作区授权适用于可信配置根下的通用 Profile；在同一根复制改名无需二次配置。若设备为名称指定了更窄的范围，则不回退到通用授权。可用 `preview --engine codex [--acm-profile NAME]` 生成经过工作区核对的计划。原生 argv 采用数组传递，按经验证选项原样转交；可能改变信任、授权目录、配置保护或加载器的原生参数会拒绝，不回退到裸启动。

ACM 不更换 Codex 账号、不编辑项目或引擎配置、不安装技能。独立 CLI 不要求安装 Orca；本机验证 Node.js 22+、Python 3.11+、Linux Codex 0.178.0。停用 ACM 入口即可使用原生命令；旧会话和记忆由引擎负责，`rollback --session` 仅清理 ACM 投影。

## 配置与独立迁移审计

- [配置、覆盖与权限](docs/configuration.md)、[CLI / Orca 接入](docs/deploy.md)。Orca 映射由适配层处理，不能代替设备授权。
- [Codex 旧入口等价核对](docs/codex-entry-parity.md)：独立迁移策略保留旧工程 119 项和 notebook 29 项默认可见用户技能，不裁剪、不切换真实入口。隔离探针不构成真实 Hook、Workflow、MCP 的验收或权限。
- [本机引擎适配](docs/native-pilot.md)、[Hook 边界](docs/hooks.md)、[历史四引擎证据](docs/evidence.md)。其他适配器不作为 Codex 使用的前置条件。

用户维护 TOML；协议、清单和会话清理记录仍使用相应机器格式。不写入账号密钥。设备和配置批准不应提交到业务仓库。
