# 首期隔离验证记录与证据边界

本页记录 `2873c36` 的历史隔离适配，不是当前 Codex 入口。当前普通 Codex 与 Pi 保留式试点、验证范围及命令见 [本机入口](native-pilot.md)。`scripts/offline-probe.mjs` 现在只验证 Pi/Claude/dsh，Codex 见 `scripts/native-probe.mjs`。

验证在 Linux x64、Node.js 22.22.2、Orca CLI 1.4.312 上进行。核心回归 26 项通过，覆盖 Linux/macOS/Windows **模拟**路径、来源冲突、策略优先级、技能依赖和冲突、污染和门禁、不同角色并发、session 锁、预览漂移、失败原子性、回滚和 argv/env 边界；没有在 macOS 或 Windows 真机验证。Orca `validate`、`inspect`、`check`、`test` 只对临时插件副本执行：1 个面板通过检查，7 个 SDK 测试通过（启动参数、路径、SSH/runtime/WSL、默认关闭、真实 worker 请求、面板交互）。没有加载、安装、启用桌面插件；没有实测真实终端命令样式、Bot/structured worker 触发或已保存会话恢复。

| 引擎 / Linux 版本 | 离线实际观察 | 指令原生接口与边界 |
|---|---|---|
| Codex 0.178.0 | app-server `skills/list`：2 个 ACM 技能来自私有 `$HOME/.agents/skills`；制造项目技能污染后，裸 app-server 确实发现它，ACM 拒绝。显式策略生成 `agents/openai.yaml` 的 `policy.allow_implicit_invocation: false`；RPC 返回可用目录，但不显示隐式策略字段，未走模型触发。 | `$CODEX_HOME/AGENTS.md` 为文档规定的全局目标，保留项目原生发现；只验证产物与路径，不声称 TUI/模型已加载。按尺寸预检查留出原生预算。 |
| Pi 1.10.0 | 真实 RPC `get_commands` 恰好显示 2 个指定技能，未发现污染技能，显式技能仍可手动选择；SDK 观察 `disableModelInvocation: true`。ACM 对负例项目拒绝切换，尽管手动探针证实 `--no-skills --skill …` 能过滤。 | 私有 `PI_CODING_AGENT_DIR/AGENTS.md`；真实 SDK loader 顺序是私有角色指令在前、项目 `AGENTS.md` 在后。未验证模型行为，也没有关闭原生上下文发现。 |
| Claude Code 2.1.351 | 原生 `--version` 和 `--bare --setting-sources user --strict-mcp-config --help` 成功；按文档生成 `disable-model-invocation: true`，未观测技能真正被扫描、出现或调用。必须显式接受受限模式；Orca 不接入。 | Claude 原生支持 `CLAUDE.md` 和当前版本文档规定的 `AGENTS.md`；`--bare` 抑制自动发现，为避免丢弃原生要求，发现相应祖先/子目录文件、无法确认遍历结果或有既有设置时拒绝。ACM 指令仅合成预览，不转为系统提示。 |
| DeepSeek dsh 0.3.0-rc.3 | `headless --dump-config` 确认关闭 upstream 技能供应者并严格指定技能目录，已安装的真实文件系统 provider 直接测试只显示两个 ACM 技能，显式项允许用户调用、不向模型开放。未启动 headless 模型会话，`tui` profile 在该发行包的空 DSH_HOME 中不存在。 | 已发行文档规定 `$DSH_HOME/AGENTS.md` 加项目原生链；headless 配置中有 `agent-instructions`，合成目标已检查，未观察进入实际 Session 消息。 |

## 官方技能：全新隔离会话不等于现有环境等价替换

| 引擎 | 内置技能 | 官方插件 / 已安装官方技能 / 同名项 |
|---|---|---|
| Codex | 有无 ACM 技能的两个干净 home 都看到同样 **6** 个 `system` 项：`create-statusline`、`imagegen`、`openai-docs`、`review-agent`、`skill-creator`、`skill-installer`。未禁用 bundled，也不拷贝；拒绝这六个同名 ACM ID。只验证该 Linux 版本和离线目录。 | `plugins = false` 不加载官方插件，切换 home 也不会带入本来已安装的官方技能/插件。检测已有技能、插件、marketplace 和配置后拒绝，不读取或重放其中的禁用/显式策略；未验证企业或官方插件组合。 |
| Pi | 本机 RPC/SDK 测试只验证直接发现两个 ACM 技能；不证明发行包或其他版本所有官方能力都保留。 | `--no-skills`/`--no-extensions` 可隐藏全局、项目、包或随扩展提供的官方技能；已有发现目录/配置被检测就拒绝切换。没有验证未见的扩展技能，也不宣称不会发生其他名称碰撞。 |
| Claude Code | 内置功能在 `--bare` 下可能仍在，目录和同名排序未实测。 | 隔离用户配置不继承已安装或同步的官方技能；管理员托管插件可能仍适用。合成会话不可作为保留原环境的生产证明；不接管 Orca。 |
| dsh | 测到的是本地 provider，未证明其它内置/官方 provider 保留。 | `includeDefaultRoots: false` 与关闭 `upstream-skills` 会排除原有官方和上游插件技能，官方插件/重名优先级未实测。不接管 Orca；依赖官方 provider 的会话应继续走原生启动。 |

没有修改原来安装的启用/禁用或显式调用策略，也没有执行转换、迁移或重新安装。只要能发现既有配置、技能或不明发现源，就不承诺、也不自动切换。目录探测不是官方技能完整性扫描；默认检测范围之外的来源仍要审查。不要把 4 项离线探针算成 4 项模型运行验收。

## 复现命令

```sh
node --test test/*.test.mjs
# 指向本机直接 Pi 入口，绕开可能修复真实 settings.json 的安装包装器。
ACM_PI_ENTRY=/path/to/pi/dist/bundle/cli.js \
ACM_PI_SDK=/path/to/pi/dist/index.js node scripts/offline-probe.mjs
orca plugin validate /path/to/temporary/plugin-copy --json
orca plugin inspect /path/to/temporary/plugin-copy --json
orca plugin check /path/to/temporary/plugin-copy --json
orca plugin test /path/to/temporary/plugin-copy --json
```

探针使用临时目录、独立 home 和环境白名单，不传凭据，没有 `turn/start`、Agent prompt 或模型请求；不是操作系统级网络阻断。插件 SDK 测试是 stand-in host，不是桌面端到端。一轮验证中，早期调查辨认到本机 Pi 包装器可能修复真实设置软链接；其设置链接与备份原本一致、时间戳未变。正式探针绕过该包装器，直接调用安装中的 Node CLI；ACM 也会拒绝这类 Pi shell 包装器。版本探测不使用当前真实登录。引擎或工作区拥有的其它日志不由 ACM 控制；ACM 不记录密钥和原始引擎 stderr。早期直接使用 `npm` test 命令时，npm 留下了其默认缓存目录中的常规 debug 日志；正式复现可直接用 `node`，不写 npm 缓存。未编辑实际用户/引擎配置。

## 依据

- `orca skills get orca-plugin-authoring` 与本机 manifest、CLI、host API、recipes、events、components、testing、workflow references；生成类型仅在临时目录查看。
- [Codex Skills](https://learn.chatgpt.com/docs/build-skills)、[Codex Instructions](https://learn.chatgpt.com/docs/agent-configuration/agents-md)、[Codex App Server](https://learn.chatgpt.com/docs/app-server)。
- Pi 1.10.0 安装包 `docs/skills.md`、`docs/rpc.md`、CLI help 与 resource loader；Claude Code [Skills](https://code.claude.com/docs/en/skills)、[Memory](https://code.claude.com/docs/en/memory) 及本机 CLI help。
- dsh 0.3.0-rc.3 安装包 `README.md`、`docs/subsystems/skills.md`、`docs/config-catalog.md`、`@deepseek-ai/dsh-agent-instructions` 包说明和真实 profile dump。
