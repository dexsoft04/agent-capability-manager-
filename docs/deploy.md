# 部署和撤回

## 多端安装与更新

每台设备先用原有的知识库版本管理方式更新本地检出。ACM 只从本机实体目录读取资产，支持相对路径或绝对路径。它不会自动拉取 Git、下载文件、读取压缩包或运行旧同步脚本。初次安装和更新均使用默认入口，不设置 `ACM_CONFIG_DIR` 或 `ACM_DEVICE_FILE`。

### 首次安装

将可信 ACM 程序放在固定位置，进入程序目录执行。依赖 Node.js 22+ 和 Python 3.11+。

Linux 和 macOS 示例

```sh
node bin/acm.mjs install --source "$HOME/myspace/note-gen/07_AI-Assets" --dry-run
node bin/acm.mjs install --source "$HOME/myspace/note-gen/07_AI-Assets"
~/.local/bin/acm preview
```

#### macOS 设备

支持 Apple Silicon 和 Intel 的原生 Node.js 22+。设备平台由安装器写为 `darwin`。使用本地实体目录，首次安装前确认 `$HOME/.local/bin` 已加入 PATH。ACM 按架构优先检查 Homebrew 的 Python，再检查 python.org、`/usr/local/bin/python3` 和系统 Python。首个可用位置需提供 Python 3.11+ 和 `tomllib`。Hook 使用的 `python3` 也需在登录环境中可执行。

安装后检查 `~/.config/acm/device.toml` 的工作区及命名授权。运行 `acm doctor --engine codex --workspace "$PWD"`。在获准目录用 `acm -- codex --version` 验证原生启动。命名选择使用 `acm --profile devops -- codex --version`。适配目标是 Codex CLI 0.178.0 和 0.179.0。每台设备单独审阅 Hook 并绑定 MCP。多机共享 TOML 不携带上述授权。

#### Windows PowerShell 示例

先核对目标设备上的 Python 3.11+、Node.js 22+ 和原生 codex.exe。ACM 优先使用设备指定的引擎或 PATH 中的可执行文件，也支持用户级 npm 的标准 x64 安装布局。引擎启动直接传递参数，无须启动 codex.cmd。使用 `acm doctor --engine codex --workspace <已授权目录>` 检查版本与来源，命名层另加 `--acm-profile NAME`。Windows 的用户 Skill 目录按登录账户发现，独立测试必须避开真实用户目录中的配置层。原生 Hook 审批仍由 Codex 完成。

```powershell
node .\bin\acm.mjs install --source "$HOME\note-gen\07_AI-Assets" --dry-run
node .\bin\acm.mjs install --source "$HOME\note-gen\07_AI-Assets"
& "$HOME\.local\bin\acm.cmd" preview
```

- 安装仅复制 `acm/` 的公共与命名 TOML、`rules/`、`instructions/`、`skills/{personal,third-party,references}/`、`agents/`、`hooks/`、`workflows/` 和 `mcp/`。排除旧 Profile、同步器、记忆和设备授权。最多 12000 个文件、64 MiB。修改原件请回本机知识库。
- Linux 和 macOS 使用 `~/.local/bin/acm` 软链，Windows 使用 `~/.local/bin/acm.cmd`。将该目录加入用户 PATH 后可直接运行 `acm`。更新只处理资产，不升级 CLI。
- `~/.agents/acm` 通过 Linux 或 macOS 软链或 Windows 目录联接固定到 `~/.local/share/acm/vault/07_AI-Assets/acm`。外置 `~/.config/acm/device.toml`（可用 `XDG_CONFIG_HOME` 指定配置基目录）固定真实路径和本机授权。初次只登记平台与根目录，保留既有授权。安装不接管原生 Codex。
- 查看 `externalSkills` 中未随本机目录提供的技能，包括禁用项。检查 `unboundRoots` 中尚未由本机配置绑定的目录。Linux 和 macOS 可以用 `--npx` 指定已批准的绝对可执行路径。Windows x64 已验证原生 Codex CLI 0.179.0（兼容已验证的 0.177.4）。指定 `--npx (Get-Command npx.cmd).Source` 后，ACM 用同目录的 node.exe 和 npm 内的 npx-cli.js 生成 MCP 参数。审计 Hook 使用本机 Python 和已安装脚本。未能绑定的模板列入 `pendingBindings`。已安装设备核对 `unboundRoots` 后再补外置设备文件，更新不代授信任。
- 安装不批量写原生发现目录。Linux、macOS 或 Windows 获准使用新技能时执行一次 `acm link-skill --kind third-party --id ID` 或使用 `--kind personal`。同路径更新沿用链接。直接启动引擎也可能发现已链接项。需要限定 ACM 选择时，在公共层禁用并用命名层覆盖。新增或更新后重新启动目标会话，无需热加载。

### 更新与恢复

```sh
acm update --dry-run
acm update
acm preview
acm preview --acm-profile mcbeam
```

更新默认复用首次安装或上次显式提供的本地目录。换路径时加 `--source`。旧版来源记录为文件或网址时，首次更新须显式指定本地目录。可用 `--expect` 固定本次预览返回的 `sha256`，该摘要对应受管相对路径、文件内容和链接目标，不含设备生成的绑定。更新前检查来源和权限，避免与运行中会话或并发启动交叠。

同源同版本且绑定未变返回 `unchanged`。本机副本被改写、链接冲突、发现入口失效或校验失败时停止。Linux 通过支持 `--exchange --no-copy` 的 `/usr/bin/mv` 和文件系统交换目录。macOS 使用同卷的 `renamex_np(RENAME_SWAP)` 原子交换，文件系统不支持时保留原版本并报错。Windows 在同卷先保留旧目录再切入新目录，切入失败会尝试恢复旧目录，切换期间存在短暂间隔。换版返回 `backup` 和 `previous`。回退时先预览，再执行 `acm update --source "<backup>/07_AI-Assets" --expect "<previous>"`。旧版压缩文件摘要不适用于目录校验。回退后下一次更新需重新指定知识库目录。设备授权、原生信任和凭据独立维护。

## 独立终端

标准入口是 `acm [--profile NAME] -- AGENT [原生参数...]`。例如 `acm -- codex`、`acm --profile foo -- codex -p dev`。Codex 使用[调用者原生根](native-pilot.md)，不传 `--native`；Pi 的保留式试点仍需显式 `--native`。

1. 安装资产并核对默认入口。已有命令或目录冲突时安装失败，保留原入口。
2. 按[配置查找顺序](configuration.md#查找与设备信任)准备共享 TOML 和外置设备授权。共享启动使用 `allowedWorkspaces`，v2 命名启动还需以设备 `[acmProfiles]` 为该名称明确授权真实目录。先审看 `preview --engine codex`，可用 `acm --expect <digest> -- codex` 或 `apply --expect <digest>` 在装配时复核。
3. 每次启动都核验生成物与来源，用参数数组（无 shell）启动引擎，退出后清理投影。Codex 保留原生权限、MCP、Hooks 和账号；新会话接受已验证的原生 Profile、模型/图片、展示参数和位置参数。`-c`、绕过审批或 Hooks、改 cwd、切云端/远程、恢复会话及未知选项不在受控新启动的支持范围，明确拒绝，不吞参数也不回退。隔离引擎的 `--auth` 须另行确认；非 Codex 原生参数尚未验证，可保留旧管理命令。遇到现有门禁，**不要通过关闭门禁或更换真实项目 HOME 来绕过**。

临时生成根是操作系统临时目录下 `acm-sessions-v1-<本机用户标识>`；Unix 上核对所有者及 `0700`，Windows 依赖用户临时目录的系统 ACL。每个会话都有随机 ID；只有全部验证通过的 staging 目录才会原子发布。`apply` 只做装配，不隐含 `run`。普通引擎和工具进程仍运行在调用者的 OS 身份下：这不是文件系统沙箱，不阻止引擎或其工具写工作区；应保留原生权限设置/审批。在同一用户可主动篡改文件系统时，漂移检测不是防篡改边界。

## Orca（可选；本次未安装、未启用）

先离线运行 `orca plugin validate . --json`、`orca plugin inspect . --json`、`orca plugin check . --json`。插件声明 `trusted-worker`，代码以 Orca 用户身份运行，授予 `workspace:read` 和 `settings:own`；没有申请终端输入、密钥、UI 写项目或 agent launch 能力。只应在审阅来源并明确同意这些权限之后，通过本机 Orca 的插件管理流程从已审阅目录加载；不要用已有活动配置做验证。Orca 至少 1.4.248，实测 1.4.312。

1. 在 Orca Settings → Plugins 设置 `policyPath`、`devicePath`（本机绝对路径）。先不打开 `launchEnabled`。侧栏 **Agent 能力管理** 可查注册表、当前可验证的本机 Workspace ID、按 Profile 和引擎做预览、诊断和对比空会话。面板不写生成物；与某个实际会话对比、组装和回滚走 CLI。
2. Orca 适配器在本机设备 TOML `[orca]` 读取 `Workspace ID → {workspace, acmProfile?, engines}`；省略名称用共享基线，旧映射可用 `project`、`role`。Bot 路由在调用端决定，并非核心授权。真实目录必须与 Orca 返回精确匹配且单独通过设备授权。设定受信任的 `nodePath` 后才考虑 `launchEnabled`；`inheritAuth` 默认关闭。
3. 自动接入只考虑明确 `hostId: "local"` 的受支持终端新启动，并核对已登记工作区真实路径。Codex 只识别精确普通命令或带一个简单显式引擎配置名的命令；其他参数、恢复和已有事件环境留给原生入口，不声称已接入。隔离 Pi 只允许无参数、无环境事件；Pi 保留式试点只从面板生成显式命令。接入使用相同 CLI 校验，不运行原命令的任意 shell 参数。Claude/dsh 不接入。
4. 对 `SSH`、`runtime:*`、WSL、未知/空/截断的工作区映射不注入。Windows 桌面整体不接入：Orca 文档说明普通 Windows 盘符可能实际在 WSL runtime，当前事件无法证明。未绑定、平台不可判定、Orca 超时/worker 故障等可原样通过，这是非全局安全门禁；一旦替换成 ACM，核心失败不会回退到原命令。恢复会话、直接键入命令、未证明触发终端 Hook 的 Bot / structured worker 不纳入保证。

关闭面板中的 **关闭接管** 或将 `launchEnabled` 设为 false 即停止新接入；也可以在 Orca 禁用插件。不会停止已启动的会话，也不改 Agent 工作区。清理已结束的应用会话使用下面的回滚。

## 本机终端与 Orca 切换

CLI `preview --acm-profile NAME --engine codex --workspace DIR` 和 Orca 面板使用同一 TOML 解析和当前目录授权。面板明确提供工作区映射、共享配置和指定名称三种选择。选共享时不读取映射的命名层，自动接入继续使用工作区映射。旧项目策略仍可在面板选择。原生 `-p` 可独立选择。生成命令保留同一次预览的授权和摘要要求。设置路径留空时 CLI 与 Orca 按各自调用者环境寻找共享和外置设备文件。

## 回滚与故障

- 用 `node bin/acm.mjs rollback --session "$id"` 清理 `apply` 返回的 ID。回滚验证清单、文件摘要、目录边界和会话锁，不接受目录路径。只删除该会话；没有全局或项目改动可撤销。回滚不会还原引擎或用户主动做出的业务改动。
- 并发使用不同会话；运行中 `rollback` 返回 `SESSION_BUSY`。被 `SIGKILL` 之类中断的进程可能留下 `.lock-*`、`.stage-*` 或 `.trash-*`，CLI 不猜测锁是否失效。先确认对应进程已退出，再检查属于本次会话的残留；不要递归删除共享根或资产源。
- `SESSION_DRIFT` / `SESSION_RETAINED` 保留现场。先检查 `acm-manifest.json` 中的文件与摘要、重复或异常目录，不要自动覆盖、强删不明文件或回写原件。重新预览、创建新会话；旧目录交给设备所有者在确认进程已停止且路径/所有权正确后清理。
- `PLAN_BLOCKED` 查看同一 ACM Profile 的 `preview` / `doctor`：项目发现目录、必需 Hook、门禁/权限、未批准的必需指令、缺资产依赖要分别处置。`ENGINE_WRAPPER` 需要选直接启动入口。实际失败不意味着配置被覆盖。
