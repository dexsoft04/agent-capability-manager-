# Agent Capability Manager（ACM）

ACM 用两层 TOML 为新会话选择既有能力。公共层是 `config.toml`，命名层是同根的 `profiles/<name>.toml`。终端或 Orca 可按名称选择，设备授权单独生效。

## 知识库接入

共享配置在 `07_AI-Assets/acm/`，能力原件位于同级的小写分类目录。见 [设备映射和固定技能入口](docs/configuration.md#知识库目录映射)。配置和启动不修改原生发现目录。新技能完成设备安装后，重新运行 `acm -- codex` 或 `acm --profile NAME -- codex`。

## 最小使用

在未安装资产的空白配置目录中，创建 `~/.agents/acm/config.toml` 并写入 `version = 2` 即可预览公共层。也可从[最小示例](examples/minimal/config.toml)及[命名差异](examples/minimal/profiles/foo.toml)开始。

```sh
node bin/acm.mjs preview --policy examples/minimal/config.toml
node bin/acm.mjs preview --policy examples/minimal/config.toml --acm-profile foo
acm preview --engine codex --acm-profile foo -p dev
acm --profile foo -- codex -p dev
```

前两条只解析示例，第三条核对本机装配，最后一条启动新会话。设备 TOML 需要独立授权实际工作区和所选名称。Codex 原生 `-p` 继续由 Codex 消费。

**新增 Skill 后，请通过 ACM 重新启动 Codex 会话。** 使用公共配置运行 `acm -- codex`，使用命名配置运行 `acm --profile foo -- codex`。ACM 在启动时计算选择，无需热加载。直接运行 `codex` 由引擎自行加载。若重启后仍找不到技能，见[技能发现与重启](docs/configuration.md#技能发现与重启)。

[ACM 多端安装与更新](docs/deploy.md#多端安装与更新) 只读取本地目录。首次使用 `node bin/acm.mjs install --source /path/to/note-gen/07_AI-Assets`，知识库更新后运行 `acm update`。macOS（Apple Silicon 和 Intel）使用相同的本地目录安装命令，见[设备要求](docs/deploy.md#macos-设备)。原生 Codex CLI 装配验证版本为 Linux 0.178.0、0.179.0 和 Windows x64 0.179.0（兼容已验证的 0.177.4）。设备授权、资产来源和 Hook 信任按机器独立核对。

- [配置查找、覆盖、授权与操作示例](docs/configuration.md)
- [CLI 安装、Orca 接入及撤回](docs/deploy.md)
- [独立的旧 Codex 迁移审计](docs/codex-entry-parity.md)
