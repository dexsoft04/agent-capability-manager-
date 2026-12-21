# Agent Capability Manager（ACM）

ACM 用 `config.toml` 声明公共能力，用独立的 `profiles/NAME.toml` 声明命名差异。设备库存和新会话装配分别核验。

## 启动新会话

```sh
acm -- codex
acm --profile NAME -- codex
```

工作区授权、Codex 原生 `-p` 和 Hook 信任按现有会话规则生效。见[会话配置](docs/configuration.md)。

## 浏览能力

```sh
acm list
acm list --names
acm desc notebook
```

`list` 显示环境名称与英文简介，`--names` 每行只输出名称。把名称原样交给 `desc`，即可按类别查看能力、资产来源、日期和公开简介。用 `--origin self-developed` 或 `--origin third-party` 筛选可核实来源。两个命令都可加相同的 `--source /path/to/07_AI-Assets` 浏览尚未部署的本地配置。脚本可显式使用 `--json`，`describe` 仍是 `desc` 的别名。

## 安装或更新本机库存

```sh
acm preview --device-sync --profile NAME --source /path/to/07_AI-Assets
acm apply --profile NAME --source /path/to/07_AI-Assets
```

后续可省略 `--source`，沿用设备收据中的本地来源。库存中的 Skill 和 Workflow 需要另行核对原生会话装配。见[设备库存](docs/deploy.md#设备库存)。

## 定向移除

```sh
acm remove NAME --dry-run
acm remove NAME
```

指定部署移除后，公共层和其他部署仍引用的文件会保留。需要恢复时再次显式运行 `acm apply --profile NAME`。
