# 部署和撤回

## 多端安装与更新

知识库维护一份原件。发布端在审阅完成后用 ACM 打包。每台设备主动拉取同一版本，按 SHA-256 核对，再绑定本机路径。设备不向知识库回写，不需要完整克隆、后台同步进程、旧同步器或旧生成脚本。分发适用于 Linux，使用 Node.js 22+、系统 Python 3.11+。原子更新要求本机 `/usr/bin/mv` 和目标文件系统支持 `--exchange --no-copy`，不支持时保留现有版本。

### 发布端

在可信 ACM 程序目录运行。示例变量指向已审阅的知识库根和一个尚不存在的 ZIP 路径。

```sh
node bin/acm.mjs pack --source "$VAULT/07_AI-Assets" --output "$BUNDLE"
```

保留输出的 `sha256` 和原始 ZIP。检查 `externalSkills`，其中列出公共层或任一 Profile 引用但包内没有的技能，包括禁用项。需使用的外部项在目标设备另行核验，不能靠重新启动补齐。先审阅内容，再通过获准的私有渠道提供文件，摘要由独立可信渠道确认。ACM 不自动上传，也不把包内文件当作安装命令。打包范围为 `acm/` 的公共与命名 TOML、`rules/`、`instructions/`、`skills/{personal,third-party,references}/`、`agents/`、`hooks/`、`workflows/` 和 `mcp/`。排除旧 Profile 树、同步工具、记忆和设备授权。包内可能含私有规则和脚本，文件名过滤无法识别正文中的密钥。包与解压数据各限 64 MiB，最多 12000 个文件。

### 设备端

首次将可信 ACM 程序放在固定位置，在该目录执行。用本地 ZIP 路径或无凭据、无查询参数的 HTTPS 地址作为 `SOURCE`。HTTPS 每次都要传经核对的摘要，禁止跟随重定向。开发时可直接指定实体资产目录。安装和更新使用默认路径，不设置 `ACM_CONFIG_DIR` 或 `ACM_DEVICE_FILE`。

```sh
node bin/acm.mjs install --source "$SOURCE" --expect "$SHA256" --dry-run
node bin/acm.mjs install --source "$SOURCE" --expect "$SHA256"
~/.local/bin/acm preview
~/.local/bin/acm preview --acm-profile mcbeam
```

需要绑定 MCP 模板时，在预览与正式命令中都追加 `--npx "$APPROVED_NPX"`，使用已审核的绝对可执行路径。缺少路径时跳过该模板。Hook 模板绑定到设备上的脚本，仍须通过原生信任。安装不运行 npx 或 Hook。

- `~/.local/bin/acm` 连接到当前 ACM 程序。资产更新不升级程序本身。
- `~/.agents/acm` 固定指向 `~/.local/share/acm/vault/07_AI-Assets/acm`。其同级目录保存设备上的知识库发布副本和本机生成的 `bindings/`。修改原件请回知识库。
- `${XDG_CONFIG_HOME:-$HOME/.config}/acm/device.toml` 单独保存真实根和授权。首次只写路径与平台，保留既有设备文件。若返回 `unboundRoots`，逐项核对本机绑定。设备的工作区、指令内容审批、原生 Hook 信任及凭据须分别确认。预览成功只证明配置可解析。
- 安装不批量写原生发现目录。明确需要启用新技能时按设备执行一次 `acm link-skill --kind third-party --id ID` 或使用 `--kind personal`。同路径更新沿用原链接。直接启动引擎也可能发现已链接项。用公共层禁用、命名层开启来限定 ACM 会话。新增或更新后重新启动会话，无需热加载。

### 切换与恢复

避开在用会话和并发启动，先预览再更新。省略 `--source` 可复用上次来源。以下示例使用已获准的新包。

```sh
acm update --source "$NEXT_SOURCE" --expect "$NEXT_SHA256" --dry-run
acm update --source "$NEXT_SOURCE" --expect "$NEXT_SHA256"
```

对比各设备的 `sha256`。同源同版本且绑定未变返回 `unchanged`。发现本地资产被改写、链接冲突、已有技能入口将失效或校验失败时停止，先保留现场并核对差异。更新在同一文件系统暂存，交换目录后返回旧版路径 `backup` 和摘要 `previous`。需要回退时优先用保留的原始 ZIP 执行 `acm update --source "$OLD_ZIP" --expect "$OLD_SHA256"`。也可将 `"$BACKUP/07_AI-Assets"` 作为来源重新打包并核对原摘要。回退后下次更新显式指定新来源。设备授权和 CLI 版本单独管理。回退前先核对新增的固定链接及其消费者，不自动删除或改写。

## 独立终端

标准入口是 `acm [--profile NAME] -- AGENT [原生参数...]`。例如 `acm -- codex`、`acm --profile foo -- codex -p dev`。Codex 使用[调用者原生根](native-pilot.md)，不传 `--native`；Pi 的保留式试点仍需显式 `--native`。

1. 安装资产并核对默认入口。已有命令或目录冲突时安装失败，保留原入口。
2. 按[配置查找顺序](configuration.md#查找与设备信任)准备共享 TOML 和外置设备授权。共享启动使用 `allowedWorkspaces`，v2 命名启动还需以设备 `[acmProfiles]` 为该名称明确授权真实目录。先审看 `preview --engine codex`，可用 `acm --expect <digest> -- codex` 或 `apply --expect <digest>` 在装配时复核。
3. 每次启动都核验生成物与来源，用参数数组（无 shell）启动引擎，退出后清理投影。Codex 保留原生权限、MCP、Hooks 和账号；新会话接受已验证的原生 Profile、模型/图片、展示参数和位置参数。`-c`、绕过审批或 Hooks、改 cwd、切云端/远程、恢复会话及未知选项不在受控新启动的支持范围，明确拒绝，不吞参数也不回退。隔离引擎的 `--auth` 须另行确认；非 Codex 原生参数尚未验证，可保留旧管理命令。遇到现有门禁，**不要通过关闭门禁或更换真实项目 HOME 来绕过**。

临时生成根是操作系统临时目录下 `acm-sessions-v1-<本机用户标识>`；Unix 上核对所有者及 `0700`，Windows 依赖用户临时目录的系统 ACL（没有在 Windows 实机验收）。每个会话都有随机 ID；只有全部验证通过的 staging 目录才会原子发布。`apply` 只做装配，不隐含 `run`。普通引擎和工具进程仍运行在调用者的 OS 身份下：这不是文件系统沙箱，不阻止引擎或其工具写工作区；应保留原生权限设置/审批。在同一用户可主动篡改文件系统时，漂移检测不是防篡改边界。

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
