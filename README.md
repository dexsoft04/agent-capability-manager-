# Agent Capability Manager（ACM）

ACM 用两层 TOML 为新会话选择既有能力。公共层是 `config.toml`，命名层是同根的 `profiles/<name>.toml`。终端或 Orca 可按名称选择，设备授权单独生效。

## 知识库接入

共享配置在 `07_AI-Assets/acm/`，能力原件位于同级的小写分类目录。见 [设备映射和固定技能入口](docs/configuration.md#知识库目录映射)。配置和启动不修改原生发现目录。新技能完成设备安装后，重新运行 `acm -- codex` 或 `acm --profile NAME -- codex`。

## 最小使用

在 `~/.agents/acm/config.toml` 写入 `version = 2` 即可预览公共层。也可从[最小示例](examples/minimal/config.toml)及[命名差异](examples/minimal/profiles/foo.toml)开始。

```sh
node bin/acm.mjs preview --policy examples/minimal/config.toml
node bin/acm.mjs preview --policy examples/minimal/config.toml --acm-profile foo
acm preview --engine codex --acm-profile foo -p dev
acm --profile foo -- codex -p dev
```

前两条只解析示例，第三条核对本机装配，最后一条启动新会话。设备 TOML 需要独立授权实际工作区和所选名称。Codex 原生 `-p` 继续由 Codex 消费。

**新增 Skill 后，请通过 ACM 重新启动 Codex 会话。** 使用公共配置运行 `acm -- codex`，使用命名配置运行 `acm --profile foo -- codex`。ACM 在启动时计算选择，无需热加载。直接运行 `codex` 由引擎自行加载。若重启后仍找不到技能，见[技能发现与重启](docs/configuration.md#技能发现与重启)。

独立命令可通过 `node scripts/install-acm.mjs install` 安装到 `~/.local/bin/acm`，通过 `status` 检查，通过 `uninstall` 撤销。支持 Node.js 22+、Python 3.11+。当前 v2 装配适配在 Linux Codex 0.178.0 验证。

- [配置查找、覆盖、授权与操作示例](docs/configuration.md)
- [CLI 安装、Orca 接入及撤回](docs/deploy.md)
- [独立的旧 Codex 迁移审计](docs/codex-entry-parity.md)
