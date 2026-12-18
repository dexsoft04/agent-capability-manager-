# 已有环境试点：Linux Codex / Pi

ACM 可以在**既有原生环境**上做一次性装配，不必换干净 HOME。设备文件明确选原生状态根；普通原生命令、旧会话和原有设置继续可用。`candidate` 意味着**当前输入符合本版试点合同**，不是已切流、已验证真实账号或桌面端已接管。

实际 `codex -p microbeam` 请选择 [保留原生指令、只选择技能的配置与验收](microbeam-native.md)。旧试点策略的必需角色指令仍不能覆盖平台原指令；同页也列出 Pi 只读诊断和保持原入口的原因。

## Agent 最短试用

```sh
# 生成非空临时夹具，只打印各路径；不启动任何引擎。
node scripts/native-fixture.mjs
# 将 H/P/D/W 分别设为上一步的 home / policy / device / microbeam。
HOME="$H" node bin/acm.mjs preview --policy "$P" --device "$D" \
  --project mcbeam --bot terminal --engine codex --role reviewer --workspace "$W"
```

将角色换成 `developer` 预览差异，或将项目、cwd 换成 `notebook`。Pi 预览用夹具的 `piHome` 和 `--engine pi`，而不是同名 Codex 技能已存在的 `home`。`doctor` 另做隔离的版本探测；`apply` 只生成临时文件。只有明确需要新会话时才将 `preview` 换成 `run --native --expect <digest>`（可执行地写作 `… acm.mjs run --native --expect "$DIGEST" …`）。`--native` 保留原生账号和调用者环境，不传 `--auth`；原生引擎照常管理自己的会话/缓存，不把它们复制到 ACM。退出只清理它自己的投影，或用 `rollback --session` 清理 `apply` 返回的 ID。停止使用 ACM 入口即回退，不重写 HOME，不迁移 `resume`。

实际设备可用 [note-gen 策略例](../examples/note-gen-pilot.policy.json)：将 `roots.vault` 设为 `07_AI-Assets`、`roots.acm` 设为本仓的 `examples/assets`；用 `workspaces` 登记实际绝对 cwd，`native.mcbeam.codex.root` / `native.devops.codex.root` 指向实体 `.codex`，`native.notebook.codex.root` 指向实体 `.codex-profiles/notebook`，`native.<项目>.pi.root` 指向实体 `.pi/agent`。`project` 是显式登记标识，不按目录名或提示猜测平台。审阅指令片段后一次性记录 `instructionApprovals` 的摘要；内容变化必须重新预览，不自动批准。已审计的 `Skills/active` 原件可只读登记；不迁移选择、授权或插件目录。Pi 若使用本机安装 shell wrapper，`engines.pi` 须登记 Node 可执行文件和直接 CLI `nodeEntry`；不重放 wrapper 自定义行为。Codex 也必须使用直接 CLI，不把 `codex-notebook` wrapper 当二进制路径。

**Orca 本地入口：**已授权的插件配置好本机路径后，在当前本机工作区选择项目/引擎/角色，点 **本机启动命令**；由人或 Agent 在当前本机 Orca 终端显式执行。它带 `--expect` 和 `--native`，Core 启动前重新校验。原生绑定不会走 `agent.launch.before` 的自动改写，以免 Orca 丢掉隐藏的启动选项。Bot/Chat、恢复、远端和 WSL 不借用此入口；没有连接或替换桌面配置。

## 可装配与明确拒绝

| 引擎 | 支持的原生增量 | 停在原入口的情况 |
|---|---|---|
| Codex 0.178.0 | 保留 HOME、原生 AGENTS、命名 profile（若登记）、插件、规则、权限和 Hooks。只复用与登记原件一致且唯一的已发现个人技能；只为策略管理的未选原件追加路径级禁用，完整保留原有禁用。批准的角色指导用进程局部 `developer_instructions`，不占原生项目 AGENTS 的发现路径。 | 缺命名文件、同名、失效或未安装来源、已禁用项被请求启用、原生显式/隐式模式不匹配、项目/系统配置层或已有 `developer_instructions` 的冲突。不会用 `--add-dir` 放宽写范围，也不会临时安装技能。现有 `-p microbeam` 自带平台指令：可使用独立的技能选择策略，**带必需 ACM 角色指导的叠加仍被拒绝**；不带 `-p` 的候选不是等价替换。需要系统 Python 3.11+ 读取受限 TOML 字段。 |
| Pi 1.10.0 | 保留用户/项目信任、设置、原生发现和原生 `APPEND_SYSTEM.md`；通过 `--skill` 追加不同名的私有技能，通过 `--append-system-prompt` 追加批准的角色指导。不抑制原生资源、MCP 或内置扩展，不让已禁用的同名原件重新出现。 | 选择技能时若有包、动态扩展、未知资源过滤、同名（包括已禁用）、不能确认既有发现源，则拒绝；需要项目级 `APPEND_SYSTEM.md` 信任判断时不猜测。单纯指导且没有选配技能的策略可以保留扩展，并非带扩展的选配验收。**本机现有 Pi 自定义扩展还不能进入技能试点**；保持现用 Pi。 |
| Claude Code / dsh | 保留首期独立隔离适配、预览和限制说明。 | 不接管既有环境，不从 Orca 原生入口装配。 |

本轮不改装配生命周期，也不自动启用额外的 Hook、MCP、插件或第三方依赖。原生启动显式保留本机原权限，不为 `reviewer` 自动设置另一个沙箱；若必须技术上限制只读，仍用已有原生权限配置。个人试点仅支持 Linux 本地精确版本。其他账号、企业/远端配置、版本升级、原生恢复和模型遵循都没有外推。

## 验收记录

| 层级 | 实际观察 | 未证明 |
|---|---|---|
| 本机真实元数据，只读 | `node scripts/native-metadata.mjs "$HOME/myspace/note-gen/07_AI-Assets"`：合成 cwd 对照实际公共技能原件与两套 Codex 根，原生 18 条/198 条规则保留；devops、notebook、microbeam 开发/审查 4 个候选。`-p microbeam` 角色增量因已有指令拒绝；真实 Pi 有自定义扩展而拒绝。 | 没用真实 cwd、真实账号运行引擎；扫描的是文件路径和有限元数据，不是有效目录。没有读认证文件、真实会话或 Pi 私有设置目标。 |
| 真实 Codex，非空临时环境 | `skills/list` 对照 13 条，保留 6 个发行内置、1 个实际由临时 marketplace 安装的合成插件能力、项目项和用户原有禁用。两套角色同时变更各自选择，回滚后原生目录等于基线；真实负例目录能看到同名项，ACM 拒绝接入。`config/read` 的审批、沙箱、Hook 功能开关不变；`debug prompt-input` 看到 devops/notebook、microbeam/角色及原生项目标记。 | 命名 profile 和角色指令由 `debug prompt-input` 验证；`app-server` 不吃 `-p`，技能/控制对照单独用不带 `-p` 的同源 CLI 覆盖。显式项的原生 YAML 与目录可见性一致，未提交模型请求或验证实际自动/手动触发；未执行实际 Hook 拒绝。 |
| 真实 Pi，非空临时环境 | RPC 看到 4 个既有技能，禁用的仍不出现；原生 RPC 能看到同名对照项，ACM 拒绝追加；并发三组角色/工作区的附加目录精确，回滚回到基线。真实 SDK 看到原生与 ACM 显式技能 2 项、用户/项目 context 及原生和角色的两段附加指导。合成动态扩展确实贡献额外技能；指导-only 不丢它，有选配技能时拒绝。 | 无模型、未执行技能正文、未改变真实安装包或 Hook，也未验证真实账号。 |
| Core 与 Orca SDK | 首轮 31 项核心测试 + 8 项 SDK 测试；含缺 profile、禁用、同名、未知扩展/包、限制、漂移、并发和清理；临时副本 `validate/inspect/check/test` 成功。原生运行 argv 测试是模拟引擎；面板生成命令/自动入口保持原样由 SDK stand-in 验证。 | 未安装插件或启动真实桌面终端；不将 SDK 结果记作 Orca 桌面端到端。 |

```sh
node --test test/*.test.mjs
# 直接用已安装 Pi 的入口，不走会修原生配置的 shell wrapper。
ACM_PI_ENTRY=/absolute/pi/dist/bundle/cli.js \
ACM_PI_SDK=/absolute/pi/dist/index.js node scripts/native-probe.mjs
node scripts/native-metadata.mjs "$HOME/myspace/note-gen/07_AI-Assets"
```

两项原生探针使用临时 HOME、临时工作区、合成无凭据环境；目录/RPC/渲染用 `strace` 注入 socket syscall 失败，先验证注入确实生效，不发送模型 turn。既有四端隔离探针另行回跑：强制注入包住整套脚本时 Codex/Pi/dsh 三项通过，Claude 的 `--help` 返回空 stdout（单独同条件启动已安装 Claude CLI 则有 `--bare` 帮助）；不记作四项强制离线通过，也不把帮助、插件文件、Hook 注册或技能清单当作已调用。旧记录见 [evidence.md](evidence.md)。