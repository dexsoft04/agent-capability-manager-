# 本机入口：保留 Codex 与 Pi 的原生环境

## Codex

ACM 选择业务能力，不选择账号，不按业务切换 `HOME` 或 `CODEX_HOME`。普通命令直接使用调用者正在使用的 Codex 配置/登录状态。有会话增量时才用 `--no-daemon` 避免复用其他启动的后台服务；不改变工作区、Hook 信任、权限或原生发现规则。真实独立账号边界可以由调用者原有方式选择；不要用它替代项目/角色选择。旧业务迁移见 [逐项迁移](platform-migration.md)。

已验证适配器限定 Linux 本机、Codex 0.178.0 或 0.179.0，以及 Python 3.11+。ACM 复用唯一、路径可核对、已有正确原生调用属性的个人技能；它只为 ACM 管辖且未被原生规则明确启用的条目添加会话级禁用，不写回用户配置。官方、插件、项目和未接管的个人技能留给原生发现。生效的用户/项目 AGENTS 仍由 Codex 原生加载。批准的额外 Markdown 作为开发者指令附带；不能与另一个已有开发者字段合并时停止。正文只留在本地私有投影和引擎启动参数，不进入 ACM JSON；同账户进程可以检查 argv，禁止把凭据或必须对本机进程保密的内容写成指令。项目/系统配置层不透明时宁可阻止重叠操作，也不绕过既有保护。

```sh
node scripts/native-fixture.mjs  # 合成非空用户环境，普通场景没有命名配置
# F、D、P、W 取自夹具输出，HOME 只隔离演练账号，不作为业务输入。
HOME="$F" node bin/acm.mjs preview --policy "$P" --device "$D" \
  --project demogame --engine codex --role reviewer --workspace "$W"
```

将角色切换到 `developer` 或改用另一个登记项目/工作区对比。预览不运行引擎；`doctor` 另在临时隔离环境运行版本检查，`apply` 只生成私有投影。运行要另行授权：`run --expect "$DIGEST"` 不附 `--native` 或 `--auth`。旧管理命令可用自身的 `-p NAME`（或 `--profile NAME`）指定装配计划的原生 profile。标准启动 `acm -- codex -p NAME` 由 Codex 解释 profile，preview 在 `--` 后只标注该来源。未使用 ACM 的 Codex 命令不受影响。

## 旧 Pi、Claude Code 与 dsh 试点

Linux 的公共/命名环境入口见 [Linux 原生入口](linux-native-launch.md)。以下版本和限制适用于早期项目试点。

- **Pi 1.10.0**：`device.native.<项目>.pi.root` + `run --native` 是可选试点，继承调用者环境和原生入口。仅对可证明无冲突的技能做私有追加，保留原 append 与 AGENTS。发现自定义扩展、包、同名（包括可能已禁用）或看不清项目 append 时阻止，不清除扩展/禁用项。`native.reuse` 的字面路径命中不是有效目录认证；不能从 RPC 去重后的目录推断动态来源、禁用或隐式调用。
- **Claude Code**：隔离入口只能确认受限命令参数；已有原生项目指导、门禁或配置时拒绝。没有验证真实模型可见技能或原生指令追加。
- **dsh**：仅验证 headless 的隔离装配和本地 provider，明确不提供 upstream 官方插件能力；有既有发现源时拒绝，不当作真实环境替代。

## Orca 与回退

面板使用同一核心预览与诊断，生成带摘要的本机命令，可留空或主动填写独立引擎配置。默认不拦截启动。若已授权 `launchEnabled`，在已绑定的本地工作区允许简单 `codex` / `codex -p NAME`，保留显式引擎选项；复杂命令、自带环境或恢复命令不接管。已绑定 Pi 的原生试点只生成显式本机命令；隔离 Pi 接入只接受无参数启动。Bot/Chat、Worker 路由、恢复、远端/WSL 不是替换入口。

退出只清理 ACM 投影，`apply` 返回的会话 ID 可用 `rollback --session` 清理。停止使用 ACM 入口即可撤回，不更改原生设置与登录，也不迁移 `resume`。

```sh
ACM_PI_ENTRY=<installed-pi-cli.js> ACM_PI_SDK=<installed-pi-sdk.js> node scripts/native-probe.mjs
# 只输出脱敏数字：实机旧指令可先单独暂存；省略目录则使用合成文本。
node scripts/context-probe.mjs "$STAGED_GUIDANCE_DIRECTORY"
```

实装器探针的权限/Hook/技能证据来自隔离环境的配置读取、真实离线目录或渲染，不等于真实 Hook 执行、真实账号等价或 Orca 桌面端到端。未启用插件，未发送模型请求。
