# 部署和撤回

## 独立终端

Codex 默认使用[普通本机入口](native-pilot.md)，不传 `--native`；Pi 的保留式试点仍用 `--native`。以下隔离步骤不适用于 Codex。

1. 将仓库放在可审阅的本机目录，用 Node.js 22+ 直接执行 `node /path/to/acm/bin/acm.mjs`；不需要 `npm install`。保持核心、CLI 和插件属于同一检出的版本。
2. 在 Git 外准备本机设备 TOML，将明确允许的业务工作区、只读资产根、可执行文件填入。共享策略可以版本化；本机设备配置和凭据不要提交。`doctor` 里的引擎版本必须与适配器合同精确匹配，不能用配置强行跳过。先审看 `preview`，再用 `apply --expect <digest>` 或 `run --expect <digest>` 防止批准和组装之间的内容漂移。
3. 每次 `run` 新建会话，先核验生成物及来源，再用参数数组（无 shell）启动引擎；退出后自动清理。启用 `--auth` 前须另行确认引擎账号、密钥权限和模型授权。新会话不继承真实 home 的 OAuth 状态、项目强制设置、MCP/扩展等，也不绕开引擎自身的授权检查。发现可能持有门禁的设置或企业/项目配置时，ACM 会保守地拒绝，**不要通过关闭门禁或更换真实项目的 HOME 来绕过**；在组织批准的独立运行环境中重新验证。

临时生成根是操作系统临时目录下 `acm-sessions-v1-<本机用户标识>`；Unix 上核对所有者及 `0700`，Windows 依赖用户临时目录的系统 ACL（没有在 Windows 实机验收）。每个会话都有随机 ID；只有全部验证通过的 staging 目录才会原子发布。`apply` 只做装配，不隐含 `run`。普通引擎和工具进程仍运行在调用者的 OS 身份下：这不是文件系统沙箱，不阻止引擎或其工具写工作区；应保留原生权限设置/审批。在同一用户可主动篡改文件系统时，漂移检测不是防篡改边界。

## Orca（可选；本次未安装、未启用）

先离线运行 `orca plugin validate . --json`、`orca plugin inspect . --json`、`orca plugin check . --json`。插件声明 `trusted-worker`，代码以 Orca 用户身份运行，授予 `workspace:read` 和 `settings:own`；没有申请终端输入、密钥、UI 写项目或 agent launch 能力。只应在审阅来源并明确同意这些权限之后，通过本机 Orca 的插件管理流程从已审阅目录加载；不要用已有活动配置做验证。Orca 至少 1.4.248，实测 1.4.312。

1. 在 Orca Settings → Plugins 设置 `policyPath`、`devicePath`（本机绝对路径）。先不打开 `launchEnabled`。侧栏 **Agent 能力管理** 可查注册表、当前可验证的本机 Workspace ID、按项目/Bot/角色/引擎做预览、诊断和对比空会话。面板不写生成物；与某个实际会话对比、组装和回滚走 CLI。
2. 在本机设备 TOML `[orca]` 显式绑定 `Workspace ID → {workspace, project, bot, role?, engines}`。`workspace` 既要在对应项目的 `workspaces` 里，也要和 Orca 返回真实路径完全匹配。设定受信任的 `nodePath` 后才打开 `launchEnabled`；`inheritAuth` 默认关闭。
3. 自动接入只考虑明确 `hostId: "local"` 的受支持终端新启动，并核对已登记工作区真实路径。Codex 只识别精确普通命令或带一个简单显式引擎配置名的命令；其他参数、恢复和已有事件环境留给原生入口，不声称已接入。隔离 Pi 只允许无参数、无环境事件；Pi 保留式试点只从面板生成显式命令。接入使用相同 CLI 校验，不运行原命令的任意 shell 参数。Claude/dsh 不接入。
4. 对 `SSH`、`runtime:*`、WSL、未知/空/截断的工作区映射不注入。Windows 桌面整体不接入：Orca 文档说明普通 Windows 盘符可能实际在 WSL runtime，当前事件无法证明。未绑定、平台不可判定、Orca 超时/worker 故障等可原样通过，这是非全局安全门禁；一旦替换成 ACM，核心失败不会回退到原命令。恢复会话、直接键入命令、未证明触发终端 Hook 的 Bot / structured worker 不纳入保证。

关闭面板中的 **关闭接管** 或将 `launchEnabled` 设为 false 即停止新接入；也可以在 Orca 禁用插件。不会停止已启动的会话，也不改 Agent 工作区。清理已结束的应用会话使用下面的回滚。

## 本机终端与 Orca 切换

CLI `preview --acm-profile NAME --engine codex --bot terminal --workspace DIR` 和 Orca 面板的 **ACM Profile（仅新启动）** 使用同一 TOML 解析和当前目录授权。`--project` 与 ACM Profile 二选一，原生 `-p` 可独立选择。面板切换只改变接下来预览或生成的本机命令，不热切、不修改自动启动默认或其他会话。缺少原生等价证据时只能查看诊断；不要通过手工删必需能力强行生成命令。设置路径留空时 CLI/Orca 按各自调用者的 ACM 配置根寻找 `config.toml` / `device.toml`，若宿主环境不同请指定同一组绝对路径。

## 回滚与故障

- 用 `node bin/acm.mjs rollback --session "$id"` 清理 `apply` 返回的 ID。回滚验证清单、文件摘要、目录边界和会话锁，不接受目录路径。只删除该会话；没有全局或项目改动可撤销。回滚不会还原引擎或用户主动做出的业务改动。
- 并发使用不同会话；运行中 `rollback` 返回 `SESSION_BUSY`。被 `SIGKILL` 之类中断的进程可能留下 `.lock-*`、`.stage-*` 或 `.trash-*`，CLI 不猜测锁是否失效。先确认对应进程已退出，再检查属于本次会话的残留；不要递归删除共享根或资产源。
- `SESSION_DRIFT` / `SESSION_RETAINED` 保留现场。先检查 `acm-manifest.json` 中的文件与摘要、重复或异常目录，不要自动覆盖、强删不明文件或回写原件。重新预览、创建新会话；旧目录交给设备所有者在确认进程已停止且路径/所有权正确后清理。
- `PLAN_BLOCKED` 查看同一 ACM Profile 的 `preview` / `doctor`：项目发现目录、必需 Hook、门禁/权限、未批准的必需指令、缺资产依赖要分别处置。`ENGINE_WRAPPER` 需要选直接启动入口。实际失败不意味着配置被覆盖。
