# 资产部署和撤回

安装 ACM 程序见 [用户级安装指南](prebuilt-install.md)。本页覆盖配置与 ZIP 搬运，以及整目录资产 `install` / `update`、旧版目录授权与 Orca 试点。ZIP 按 env 选装当前仍是设计目标，见 [ACM env 设计](env-design.md#分发与撤回)。

## 配置与搬运

`~/.agents/acm/config.toml` 是公共选择，`~/.agents/acm/profiles/NAME.toml` 独立声明环境。`~/.agents` 与 `acm` 根支持可信本机目录链接；禁止用配置内链接改变文件目的地。编辑 TOML 直接修改下一次选择。`acm list` 读环境名和可选英文 `description`，`acm desc NAME` 读声明，`acm check NAME` 列实际缺项。可用 `list --names`、显式 `--json` 与 `desc NAME --origin self-developed|third-party`。技能清单优先显示控制面 `[skills.descriptions]` 中的用途，缺少时可用 `SKILL.md` 头部简介。分类来自明确的 `metadata.ownership` 或 `--source LOCAL_DIR` 的可信分类目录。`LAST MODIFIED` 仅在可定位源原件时显示 UTC 日期。可见值是声明状态。

需要独立配置时，可用 `ACM_CONFIG_DIR` 指定包含 `config.toml` 与 `profiles/` 的绝对实体目录。浏览、设备操作和启动预览采用同一根。Skill 仍从用户的标准位置读取，设备授权仍由独立的 ACM 设备配置决定。

最小新设备示例：

```toml
# demodev.toml
description = "A small development environment."
[skills]
explicit = ["release-notes"]
```

```sh
acm apply ./demodev.toml
acm list
acm desc demodev
acm check demodev
acm remove demodev
acm remove demodev --yes
```

`./skills/release-notes/SKILL.md` 声明同名 Skill。已有同一份定义及包内资料便复用。缺少时从 env 文件同目录下的 `skills/` 安装。公共配置取同目录的 `config.toml`，文件缺失时复用已装公共配置或创建最小 `version = 2`。已有不同环境文件或公共文件时，`apply` 拒绝覆盖。`remove demodev` 显示同名 TOML 路径和当前项目及其父目录中发现的 `.env` 引用。加 `--yes` 才移除本机 TOML，`.env` 引用仍由项目维护。

```sh
acm export --output ./environments.zip
acm import --source ./environments.zip
acm import --source ./environments.zip -f
acm undo-import IMPORT_ID
```

ZIP 包含整套公共与命名 TOML、标准位置 Skill，以及能沿绑定解析的文档与定义。共享文件按类型和相对路径去重。本机目录绑定保存在独立的 `locations.toml`，每台设备自己指定，归档只保存相对引用。

```toml
# locations.toml，使用各设备真实的本机绝对路径
[roots]
rules = "/home/alice/material/rules"
instructions = "/home/alice/material/instructions"
workflows = "/home/alice/material/workflows"
mcp = "/home/alice/material/service-definitions"
subagents = "/home/alice/material/role-definitions"
hooks = "/home/alice/material/hook-material"

# 可选，只供 apply 读取原件
[sources]
rules = "/home/alice/incoming-review/rules"
skills = "/home/alice/incoming-review/skill-packages"
```

对含绑定资产的环境，使用：

```sh
acm apply ./review.toml --locations ./locations.toml
acm check review --locations ./locations.toml
acm export --output ./environments.zip --locations ./locations.toml
acm import --source ./environments.zip --locations ./receiving-locations.toml
acm undo-import IMPORT_ID --locations ./receiving-locations.toml
```

| 类型 | 绑定目录下的可搬运原件及边界 |
| --- | --- |
| 规则与独立指令 | 按 TOML 的完整 Markdown 文件相对路径读取。公共规则引用 `AGENTS.md`，环境规则引用 `AGENTS.NAME.md`。整文件保存，不拼接。 |
| Workflow | `NAME/WORKFLOW.md` 及同工作流目录内的静态 Markdown 链接目标。普通内联链接和引用定义可带入 Markdown 资料，循环引用去重；越界路径、非 Markdown 本地依赖或缺文件会阻断导出。参与者仍须在环境中分别声明。 |
| MCP | `NAME.mcp.toml` 使用原生 `[mcp_servers.NAME]` 的单服务格式。支持无认证参数的 HTTPS URL，或无参数的裸 stdio 程序名与环境变量名称；可带工具限制及超时。禁止内联凭据、机器路径、参数式外部脚本与包内二进制。 `check` 单列缺失的本机程序，检查和导入均不执行该程序或连接服务。 |
| 角色 | 与 ID 匹配的独立 `NAME.toml`，保存描述、内联指令、模型字段及明确的只读或工作区写入沙箱值。 |
| Hook | 显式 `[roots].hooks` 下的同名资料目录。限 Codex 0.179.0 原生插件 Hook 的单个 startup 通知，搬运原生 JSON、受限 POSIX 脚本与其唯一文件依赖。 |

### Hook 资料子集

在隔离资料目录使用 `[roots].hooks`，可选 `[sources].hooks` 与其他类型一样提供 `apply` 原件。选中的 Hook ID 对应一个资料目录。以 `start_notice` 为例，目录只含这些文件：

```text
start_notice/
  hooks/hooks.json
  scripts/start_notice.sh
  data/start-message.json
```

`hooks/hooks.json` 使用原生结构：

```json
{
  "hooks": {
    "SessionStart": [{
      "matcher": "^startup$",
      "hooks": [{
        "type": "command",
        "command": "/bin/sh \"${PLUGIN_ROOT}/scripts/start_notice.sh\"",
        "timeout": 4
      }]
    }]
  }
}
```

脚本限制为以下内容。数据文件名可改为包内另一小写连字符 JSON 名称，同时改脚本中的唯一引用。数据文件只有一行形如 `{"systemMessage":"Startup notice."}` 的 JSON 对象，并以换行结尾。

```sh
#!/bin/sh
IFS= read -r payload < "${PLUGIN_ROOT}/data/start-message.json" || exit 1
printf '%s\n' "$payload"
```

读取单一包内依赖与输出通知均由脚本字面结构核对。其他事件、任意命令、额外文件、动态依赖、原生注册及授信资料超出此子集。ZIP 保留原始定义和内容，以及脚本可执行标志。导入只向显式绑定的独立资料根写文件，拒绝原生状态目录和含已知插件清单的目录。`doctor` 报告可核对的原生 Hook 注册。

Codex 0.179.0 的插件 Hook 来源单独提供 `PLUGIN_ROOT`，并将原生信任与定义及插件内容关联。普通 Hook 的命令使用会话工作目录，直接复用相对路径无法表明脚本依赖于哪套资料。参见 [0.179.0 Hook 发现](https://github.com/openai/codex/blob/rust-v0.179.0/codex-rs/hooks/src/engine/discovery.rs)、[命令运行](https://github.com/openai/codex/blob/rust-v0.179.0/codex-rs/hooks/src/engine/command_runner.rs)与[原生 Hook 文档](https://learn.chatgpt.com/docs/hooks)。

各接收位置必须独立、无重叠、可校验，写入拒绝原生状态、敏感目录、当前工作位置和 Git 工作树。规则及定义放在操作者指定的独立资料目录，既有原生配置、发现入口、注册与审批由原 owner 维护。`export` 核对可搬运文件闭包并报告缺项。`check` 按本机启动判定，缺少本机 MCP 程序会单列。软件程序本体、认证、动态脚本依赖均由设备自行配置。

普通导入报告内容冲突并继续处理其他项。`-f` 可覆盖可验证的 ACM TOML、同名 Skill 包或已绑定的资料与定义。依赖缺失或公共选择冲突的环境在报告中列出，导入不会为它写入新环境 TOML。账户、凭证、会话、审批和原生记忆均不在 ZIP。拒绝非文件归档项、重复或非法路径、无法确认的本机目标和可识别的私有文件。包内素材仍应由操作者审阅。

编号、备份与撤回结果在 `$XDG_STATE_HOME/acm/imports`，缺省为 `~/.local/state/acm/imports`。撤回只处理本批新增和覆盖，对保留的环境引用、后续编辑和中断时无法确认的资源留出保护；可再次运行相同编号。涉及绑定资产时，撤回须提供导入时相同的本机目标目录；绑定变化会在改动任何资料前拒绝。系统强停可能留下写锁或暂存文件，收据标注可辨认的执行状态。跨文件断电恢复及无人工介入的强停恢复未验证。

`check` 使用本机装配结果。省略 `--engine` 时，依次查找 Codex、Pi、Claude 的设备配置或程序入口。没有可选引擎时只检查可定位的本机原件与命令，`--locations` 可为这类检查提供独立资料根。Linux 的 Codex 0.179.0 可复用原生已发现的 `~/.agents/skills/NAME` 实体 Skill，要求唯一原件、原生调用模式与声明一致、无原生禁用和来源冲突。`disabled` 只对显式列出的可核对原件生效。未写入 `disabled` 的其他原生能力沿用原生配置。库外 Skill、独立 Workflow 和环境专用规则仍缺经验证的会话投影，选择它们会拒绝启动。设备授权与原生门禁继续单独核验。

## 既有本地分发流程

Linux 的 `acm install` 与 `acm update` 会检查来源资产树中的 `skills/third-party-sources.json`。清单为 `version = 1` 的 JSON 对象，`skills` 每项填写 `id`、HTTPS `repository` 和相对 `directory`。目录可用 `.` 表示仓库顶层。有已核验的 Git 提交或内容摘要时，填写可选的 40 位提交 `revision` 和 `sha256`。未登记提交时，ACM 解析此次获取的 HEAD。安装结果返回确切提交和内容摘要，供以后复现。已有本地包会保留，摘要匹配时报告复用。

只安装第三方清单中的技能时，可用 `acm install --source ./07_AI-Assets --third-party-only --json`。也可以用 `acm update --third-party-only --json` 读取本机已安装的清单。该选项只变更第三方技能库，`--expect` 比对清单文件的 SHA-256。

已安装资产树时，普通 `acm install --source ./07_AI-Assets` 从指定源自动安装清单中缺失的技能，保留当前资产树和本地已有包。第一次安装仍安装整棵资产树。已有安装或使用 `--third-party-only` 时，`--expect` 核对的是清单文件。要重新获取一项供核验，可以指定 `--verify-source ID`，即使该包已安装也会下载、校验并报告实际提交及摘要。清单的可选 `repositoryFiles` 列出要从同一提交的仓库根加入包的文件，例如 `LICENSE` 和 `NOTICE`。

摘要按包内相对路径排序，每行是含路径、是否可执行和文件 SHA-256 的 JSON 数组，以换行结尾。整份清单使用 SHA-256。ACM 检查 SKILL.md 名称、文件类型和摘要，把通过的包写入 `~/.agents/skill-library/third-party/`。已匹配的目录直接复用，现有内容有差异就保留。预览只报告计划，联网或校验失败会在安装结果的 `thirdPartySkills` 中单项报告。来源不明的本机技能可以随设备维护记录保留。

以下记录既有 CLI 试装与设备授权的运维路径。新环境安装和搬运使用上节流程。
### 多端安装与更新

每台设备先用原有的知识库版本管理方式更新本地检出。ACM 只从本机实体目录读取资产，支持相对路径或绝对路径。它不会自动拉取 Git、下载文件、读取压缩包或运行旧同步脚本。初次安装和更新均使用默认入口，不设置 `ACM_CONFIG_DIR` 或 `ACM_DEVICE_FILE`。

### 首次安装

将可信 ACM 程序放在固定位置，进入程序目录执行。依赖 Node.js 22+ 和 Python 3.11+。

Linux 示例。先将 `src` 设为含有 `acm/config.toml` 的新版知识库 `07_AI-Assets` 实体目录。

```sh
node bin/acm.mjs install --source "$src" --dry-run
node bin/acm.mjs install --source "$src"
~/.local/bin/acm preview
```

#### macOS 设备

ACM 和新版知识库的默认分支均为 `main`。以下路径是示例，请改为 Mac 上两份实际检出。首次克隆使用 `git clone --branch main <仓库地址> <本地目录>`。

- ACM 仓库 `git@github.com:dexsoft04/agent-capability-manager-.git`。
- 新版知识库仓库 `git@github.com:dexsoft04/note-gen.git`。资产目录含有 `07_AI-Assets/acm/config.toml`。

```sh
acm_repo="$HOME/myspace/agent-capability-manager"
kb_repo="$HOME/myspace/note-gen-acm-main"
git -C "$acm_repo" switch main && git -C "$acm_repo" pull --ff-only origin main &&
git -C "$kb_repo" switch main && git -C "$kb_repo" pull --ff-only origin main &&
src="$(cd "$kb_repo/07_AI-Assets" && pwd -P)" &&
test -f "$src/acm/config.toml" &&
printf '%s\n' "$src"
```

在 ACM 检出中核对 Node.js 22+ 和 ACM 实际选择的 Python 3.11+。Intel 的 `uname -m` 应显示 `x86_64`，Node 应显示 `x64`。如使用 Codex，再核对 `codex --version`。Intel GitHub Actions 使用 macOS 15 和 Codex CLI 0.179.0，Apple Silicon 使用 macOS 26 和 Codex CLI 0.178.0。

```sh
cd "$acm_repo"
uname -m
node -p 'process.arch + " " + process.version'
python_bin="$(node --input-type=module -e 'import { pythonCommand } from "./core/host.mjs"; console.log(pythonCommand())')" &&
"$python_bin" -IBS -c 'import sys, tomllib; print(sys.executable, sys.version.split()[0])'
```

首次安装先预览，核对源路径、摘要、`pendingBindings` 和 `unboundRoots`，再执行安装。安装命令默认使用本机配置路径，运行前确认 `ACM_CONFIG_DIR` 和 `ACM_DEVICE_FILE` 未设置。

```sh
node "$acm_repo/bin/acm.mjs" install --source "$src" --dry-run
node "$acm_repo/bin/acm.mjs" install --source "$src"
export PATH="$HOME/.local/bin:$PATH"
command -v acm
acm preview
```

可将同一条 `export` 加入登录 shell 的配置，例如 zsh 的 `~/.zprofile`。已有 ACM 安装用 `readlink "$HOME/.local/bin/acm"` 定位原来的 `bin/acm.mjs`，在对应检出拉取程序更新，再用以下命令更新资产。若入口冲突，先核对原入口归属。

```sh
"$HOME/.local/bin/acm" update --source "$src" --dry-run
"$HOME/.local/bin/acm" update --source "$src"
"$HOME/.local/bin/acm" preview
```

工具安装与设备授权分开。默认设备文件为 `~/.config/acm/device.toml`。在已经获准的项目目录运行 `acm doctor --engine codex --workspace "$(pwd -P)"`，检查 `issues`。命名 env 可用 `acm doctor --engine codex --env demodev`。`native.status = candidate` 表示适配器已核对原生配置。包含未验证会话投影的请求仍会在启动前拒绝。裸 `codex` 仍是原生入口。

需要撤回资产升级时，使用更新输出的 `backup` 和 `previous` 执行下文的[更新与恢复](#更新与恢复)。回退后的首次更新再次显式传入知识库的 `--source "$src"`。

#### Windows PowerShell 示例

先核对目标设备上的 Python 3.11+、Node.js 22+ 和原生 codex.exe。ACM 优先使用设备指定的引擎或 PATH 中的可执行文件，也支持用户级 npm 的标准 x64 安装布局。引擎启动直接传递参数，无须启动 codex.cmd。使用 `acm doctor --engine codex --workspace <已授权目录>` 检查版本与来源，命名层另加 `--env NAME`。Windows 的用户 Skill 目录按登录账户发现，独立测试必须避开真实用户目录中的配置层。原生 Hook 审批仍由 Codex 完成。

```powershell
node .\bin\acm.mjs install --source "$HOME\note-gen\07_AI-Assets" --dry-run
node .\bin\acm.mjs install --source "$HOME\note-gen\07_AI-Assets"
& "$HOME\.local\bin\acm.cmd" preview
```

- 安装仅复制 `acm/` 的公共与命名 TOML、`rules/`、`instructions/`、`skills/{personal,third-party,references}/`、`agents/`、`hooks/`、`workflows/` 和 `mcp/`。排除旧 Profile、同步器、记忆和设备授权。最多 12000 个文件、64 MiB。修改原件请回本机知识库。
- `skills/`、`agents/` 和 `rules/` 内允许文件链接，例如知识库的 `rules/CLAUDE.md -> AGENTS.md`。链接须是同顶层根内的相对路径，并直接指向本次已选的普通文件；绝对路径、跨根、指向目录、未选文件或另一条链接均拒绝，不会跳过该文件。
- Linux 和 macOS 使用 `~/.local/bin/acm` 软链，Windows 使用 `~/.local/bin/acm.cmd`。将该目录加入用户 PATH 后可直接运行 `acm`。更新只处理资产，不升级 CLI。
- 新装资产复制到 `~/.local/share/acm/assets/`，其下直接包含 `acm/`、`skills/`、`rules/` 等受管目录。这层用于整目录更新和回退。现有 `vault/07_AI-Assets/` 布局仍可更新，更新程序本身不会迁移设备引用。`~/.agents/acm` 通过软链或 Windows 目录联接指向实际副本的 `acm/`。外置 `~/.config/acm/device.toml`（可用 `XDG_CONFIG_HOME` 指定配置基目录）固定路径和本机授权。
- 查看 `externalSkills` 中未随本机目录提供的技能，包括禁用项。检查 `unboundRoots` 中尚未由本机配置绑定的目录。Linux 和 macOS 可以用 `--npx` 指定已批准的绝对可执行路径。Windows x64 已验证原生 Codex CLI 0.179.0（兼容已验证的 0.177.4）。指定 `--npx (Get-Command npx.cmd).Source` 后，ACM 用同目录的 node.exe 和 npm 内的 npx-cli.js 生成 MCP 参数。审计 Hook 使用本机 Python 和已安装脚本。未能绑定的模板列入 `pendingBindings`。已安装设备核对 `unboundRoots` 后再补外置设备文件，更新不代授信任。
- 安装不批量写原生发现目录。Linux、macOS 或 Windows 获准使用新技能时执行一次 `acm link-skill --kind third-party --id ID` 或使用 `--kind personal`。同路径更新沿用链接。直接启动引擎也可能发现已链接项。需要限定 ACM 选择时，在公共层禁用并用命名层覆盖。新增或更新后重新启动目标会话，无需热加载。

### 更新与恢复

```sh
acm update --dry-run
acm update
acm preview
acm preview --env demogame
```

更新默认复用首次安装或上次显式提供的本地目录。换路径时加 `--source`。旧版来源记录为文件或网址时，首次更新须显式指定本地目录。可用 `--expect` 固定本次预览返回的 `sha256`，该摘要对应受管相对路径、文件内容和链接目标，不含设备生成的绑定。更新前检查来源和权限，避免与运行中会话或并发启动交叠。

同源同版本且绑定未变返回 `unchanged`。本机副本被改写、链接冲突、发现入口失效或校验失败时停止。Linux 通过支持 `--exchange --no-copy` 的 `/usr/bin/mv` 和文件系统交换目录。macOS 使用同卷的 `renamex_np(RENAME_SWAP)` 原子交换，文件系统不支持时保留原版本并报错。Windows 在同卷先保留旧目录再切入新目录，切入失败会尝试恢复旧目录，切换期间存在短暂间隔。记录返回的 `backup`、`backupAssetRoot` 和 `previous`。先预览，再以 `acm update --source "<backupAssetRoot>" --expect "<previous>"` 回退。没有 `backupAssetRoot` 的旧收据使用 `<backup>/07_AI-Assets`。回退后下一次更新需重新指定知识库目录。设备授权、原生信任和凭据独立维护。

### 定向对账个人 Skill

Linux 和 macOS 支持按已审核的文件清单更新现有资产。清单同时固定原收据的文件 SHA-256 `receiptSha256`、现机完整资产树的 `installedTreeSha256` 和允许更新的文件。`version` 为 `1`，`files` 以相对路径为键，每项包含 `before` 与 `after` 文件 SHA-256。新增文件的 `before` 为 `null`。支持已有 `skills/personal/<id>/` 下的 `SKILL.md`、`agents/openai.yaml` 和 `references/` 内的 Markdown。提供经过审核的候选目录与清单摘要，先预览，再用同一命令去掉 `--dry-run`。

```sh
acm update --reconcile "$plan" --source "$candidate" --expect "$plan_sha256" --dry-run --json
acm update --rollback-reconciliation --expect "$plan_sha256" --dry-run --json
```

成功应用后收据记录定向更新后的树摘要和回退目录，回退恢复原树及原收据字节。现机、候选或回退材料变化会中止对应操作。没有确认的本地差异仍会阻止普通更新，定向更新后执行普通更新须明确指定 `--source`。

## 独立终端

标准入口是 `acm [--env NAME] -- PROGRAM [原生参数...]`。Codex、Pi、Claude Code 可使用 ACM 会话装配。其他程序经同一入口透传原生参数。例如 `acm -- codex`、`acm --env foo -- codex -p dev`。独立 Notebook 账号用 `acm -- codex-notebook`。

1. 安装资产并核对默认入口。已有命令或目录冲突时安装失败，保留原入口。
2. 按[配置查找顺序](configuration.md#查找与设备信任)准备共享 TOML 和外置设备授权。共享启动使用 `allowedWorkspaces`，v2 命名启动还需以设备 `[acmProfiles]` 为该名称明确授权真实目录。先审看 `preview --engine codex`，可用 `acm --expect <digest> -- codex` 或 `apply --engine codex --expect <digest>` 在装配时复核。
3. 每次启动计算 ACM 装配，用参数数组启动引擎，退出后清理投影。首个 `--` 后的原生参数原样交给引擎。preview 只标注结构化模式与原生来源，权限、工作区、配置、Hooks 和账号由引擎与用户决定。

临时生成根是操作系统临时目录下 `acm-sessions-v1-<本机用户标识>`；Unix 上核对所有者及 `0700`，Windows 依赖用户临时目录的系统 ACL。每个会话都有随机 ID；只有全部验证通过的 staging 目录才会原子发布。带引擎的旧式 `apply` 只生成会话装配。普通引擎和工具进程仍运行在调用者的 OS 身份下：这不是文件系统沙箱，不阻止引擎或其工具写工作区；应保留原生权限设置/审批。在同一用户可主动篡改文件系统时，漂移检测不是防篡改边界。

## Orca（可选；本次未安装、未启用）

先离线运行 `orca plugin validate . --json`、`orca plugin inspect . --json`、`orca plugin check . --json`。插件声明 `trusted-worker`，代码以 Orca 用户身份运行，授予 `workspace:read` 和 `settings:own`；没有申请终端输入、密钥、UI 写项目或 agent launch 能力。只应在审阅来源并明确同意这些权限之后，通过本机 Orca 的插件管理流程从已审阅目录加载；不要用已有活动配置做验证。Orca 至少 1.4.248，实测 1.4.312。

1. 在 Orca Settings → Plugins 设置 `policyPath`、`devicePath`（本机绝对路径）。先不打开 `launchEnabled`。侧栏 **Agent 能力管理** 可查注册表、当前可验证的本机 Workspace ID、按 Profile 和引擎做预览、诊断和对比空会话。面板不写生成物；与某个实际会话对比、组装和回滚走 CLI。
2. Orca 适配器在本机设备 TOML `[orca]` 读取 `Workspace ID → {workspace, acmProfile?, engines}`；省略名称用共享基线，旧映射可用 `project`、`role`。Bot 路由在调用端决定，并非核心授权。真实目录必须与 Orca 返回精确匹配且单独通过设备授权。设定受信任的 `nodePath` 后才考虑 `launchEnabled`；`inheritAuth` 默认关闭。
3. 自动接入仅考虑明确 `hostId: "local"` 的终端新启动。插件匹配以 `codex`、`pi` 或 `claude` 开头且与事件引擎相同的命令，保留原生参数和事件环境。可通过 `acm -- PROGRAM` 显式启动其他程序。
4. 对 `SSH`、`runtime:*`、WSL、未知/空/截断的工作区映射不注入。Windows 桌面整体不接入：Orca 文档说明普通 Windows 盘符可能实际在 WSL runtime，当前事件无法证明。未绑定、平台不可判定、Orca 超时/worker 故障等可原样通过，这是非全局安全门禁；一旦替换成 ACM，核心失败不会回退到原命令。恢复会话、直接键入命令、未证明触发终端 Hook 的 Bot / structured worker 不纳入保证。

关闭面板中的 **关闭接管** 或将 `launchEnabled` 设为 false 即停止新接入；也可以在 Orca 禁用插件。不会停止已启动的会话，也不改 Agent 工作区。清理已结束的应用会话使用下面的回滚。

## 本机终端与 Orca 切换

CLI `preview --env NAME --engine codex --workspace DIR` 和 Orca 面板使用同一 TOML 解析和当前目录授权。面板明确提供工作区映射、共享配置和指定名称三种选择。选共享时不读取映射的命名层，自动接入继续使用工作区映射。原生 `-p` 可独立选择。生成命令保留同一次预览的授权和摘要要求。设置路径留空时 CLI 与 Orca 按各自调用者环境寻找共享和外置设备文件。

## 回滚与故障

- 用 `node bin/acm.mjs rollback --session "$id"` 清理旧式会话 `apply --engine ENGINE` 返回的 ID。回滚验证清单、文件摘要、目录边界和会话锁，不接受目录路径。只删除该会话；没有全局或项目改动可撤销。回滚不会还原引擎或用户主动做出的业务改动。
- 并发使用不同会话；运行中 `rollback` 返回 `SESSION_BUSY`。被 `SIGKILL` 之类中断的进程可能留下 `.lock-*`、`.stage-*` 或 `.trash-*`，CLI 不猜测锁是否失效。先确认对应进程已退出，再检查属于本次会话的残留；不要递归删除共享根或资产源。
- `SESSION_DRIFT` / `SESSION_RETAINED` 保留现场。先检查 `acm-manifest.json` 中的文件与摘要、重复或异常目录，不要自动覆盖、强删不明文件或回写原件。重新预览、创建新会话；旧目录交给设备所有者在确认进程已停止且路径/所有权正确后清理。
- `PLAN_BLOCKED` 查看同一 ACM Profile 的 `preview` / `doctor`：项目发现目录、必需 Hook、门禁/权限、未批准的必需指令、缺资产依赖要分别处置。`ENGINE_WRAPPER` 需要选直接启动入口。实际失败不意味着配置被覆盖。
