# microbeam：保留原生 `-p`，只选择技能

已有 `codex -p microbeam` 可继续读取**原 profile 的 `developer_instructions`**，ACM 只筛选该工作区/角色的个人技能，不注入第二份开发者指令。使用独立的 [技能选择策略](../examples/microbeam-native.policy.json)，不要把原 [试点策略](../examples/note-gen-pilot.policy.json) 里的必需指令删掉或设成可选来消除报错。两份策略是两个明确不同的入口；原策略要求额外角色指导时仍拒绝叠加。

## Agent 只读试用

```sh
V="$HOME/myspace/note-gen/07_AI-Assets"
W=/实际的/microbeam/worktree
node scripts/native-metadata.mjs "$V" "$W"
```

此命令只查现有资产、Codex 配置字段和路径元数据，不进入项目、不运行项目代码、不启动引擎。它同时报告 Codex 开发/审查候选与 Pi 诊断。要用同一策略走标准 CLI，在真实配置目录以外登记设备文件（将绝对路径替换为实际值）：

```json
{
  "version": 1,
  "platform": "linux",
  "roots": { "vault": "/absolute/note-gen/07_AI-Assets" },
  "workspaces": { "mcbeam": ["/absolute/microbeam/worktree"] },
  "native": { "mcbeam": { "codex": { "root": "/absolute/home/.codex", "profile": "microbeam" } } }
}
```

```sh
D=/tmp/acm-microbeam.device.local.json
node bin/acm.mjs preview --policy examples/microbeam-native.policy.json --device "$D" \
  --project mcbeam --bot terminal --engine codex --role reviewer --workspace "$W"
```

`candidate` + `developerInstructions: native-unchanged` 表示已验证路径和配置形状，预览不输出开发者指令原文。开发和审查都复用 `gameplay-e2e-testing`、`project-plan-tracker`；仅审查保留 `backend-plan-reviewer`。原生未登记的系统/插件/个人技能不由该策略接管。已有用户禁用、审批及 Hooks 原样保留；实际项目/系统 `.codex/config.toml`、同名及禁用冲突仍会拒绝。唯一放宽的是：若工作区在 HOME 下，祖先检查遇到与绑定**完全同一路径**的用户 `config.toml`，不把它误认成第二个项目层；不同配置或别名不豁免。

**真实试用须另获授权。** 先确认一个实际 cwd、原 `microbeam` profile/账号和预览摘要；真实引擎会运行原生启动链并可写自己的会话状态，工具调用和模型费用不由这次只读验收授权。获准后可将 `preview` 换为 `run --native --expect "$DIGEST"`（参数放在 `run` 后），或用已授权 Orca 面板生成同一条显式本机命令。不会替换已存在会话或自动改写 Orca 启动。禁止把未叠加角色指令误报为已组合：当前 `-c developer_instructions` 会替换该字段，不是原生 append；本轮不把原始配置文字抽出塞进 argv，也未取得可在真实环境复核这种组合的授权。需要额外指导且必须以开发者级合并的任务，继续使用原入口，等待可验证的追加接口。

## Pi：发现原件不等于可以安全复用

`native.reuse` 是**只读、未认证**的诊断。`literalPaths` / `registeredPathSeen` 仅表明按登记名找到目录或文件，以及符号链接的原件身份；不会推测有效名称、唯一性、启用或显式调用状态。该机 `settings.json` 和 `extensions` 都是外部软链，诊断不读取其目标；有效启用和调用为 `unknown`。不能通过 `--skill` 重新显式装入这些同名原件来绕过禁用，也不能用 `--no-extensions` 丢掉现有扩展/Hooks 来通过测试。

可用的最小路径是**保留现用原生 Pi**，在已经授权的原生会话中查看 `/skill:` 命令补全并由原生入口选择；这不筛掉别的角色技能，也不是 ACM 已复用或已验证无碰撞。Pi 1.10.0 的 `resources_discover` 在扩展 `session_start` 之后执行；对照测试里，两个动态来源同名与只返回胜出来源的 `get_commands` 结果完全相同（含来源信息），原生禁用项也不在该列表。单看最后目录无法排除被遮蔽候选、区分缺失与禁用；不能把执行扩展本身当成只读检查。

要推进受管复用，最小可验证范围是：由 Pi 在**同次原生会话**中提供去重前来源、禁用/显式决议和扩展贡献，并在发送任务前验证所选路径；也要验证 reload 后的行为。对真实扩展复现至少需要单独同意读取它们的资源声明，以及在隔离副本中执行明确许可的扩展和项目启动逻辑，关闭网络、不给真实账号、不复制凭据；如果发现依赖登录或在线 MCP，隔离结果不能外推到实际用户会话。本轮没有获得或使用这些权限，不打开受管 Pi。

## 验收记录

- **真实 cwd，只读：**`mcbeam-authen-srv/diatom`、`mcbeam-pay-api/periwinkle` 和 `mcbeam-observation-analysis/portfolio-skill-entry-migration` 的实际 Orca worktree 均以原 `-p microbeam` 得到开发/审查候选，保留用户 18 条技能规则，未读原指令内容作组合。三个 cwd 的 Pi 名义路径均命中登记原件且外部设置/扩展未读；三个均保持 `blocked`。
- **真实已安装引擎，非空临时环境：**Codex 0.178.0 在同一个 `debug prompt-input` 启动面用 `-p microbeam` 对照原始/开发/审查三次，均看到了原 profile 指令和项目 AGENTS，开发的会话技能禁用实际生效，审查保留该项，原生已禁用项不出现。必需 ACM 指令叠加继续失败。Pi 1.10.0 RPC 已验证同名动态来源会被有效目录折叠。目录/渲染命令受已验证的 `strace` syscall 故障注入约束，未提交模型任务。
- **自动回归：**`node --test test/*.test.mjs` 32 项通过；Orca 临时副本 `validate/inspect/check/test` 成功，8 项 SDK 测试通过。真实离线复现为 `ACM_PI_ENTRY=/absolute/pi/dist/bundle/cli.js ACM_PI_SDK=/absolute/pi/dist/index.js node scripts/native-probe.mjs`。未在真实 cwd 启动任何引擎、启用或安装实际插件，未验证真实账号、真实 Hooks 执行或桌面端到端。