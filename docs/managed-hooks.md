# 受管会话 Hooks

`acm -- ENGINE` 可显式要求本次会话由 ACM 投递 Hooks，由原生引擎加载和执行。该入口在选中 Hook 的来源、审批或已知加载条件缺失时停止。普通原生启动和原有 `hooks.enabled`、`hooks.required`、`hooks.require_native` 照常运行。Linux 已验证 Codex 0.180.0、Claude Code 2.1.358，以及 Pi 1.11.0 和 1.12.0。Pi 按同主版本的稳定 API 接受 `>=1.11.0 <2.0.0` 的正式发行版，审批和来源校验仍逐次执行。Codex 和 Claude 的受管 Hook 使用既有版本条件。未选中受管 Hook 时跳过该能力的版本检查。

```toml
version = 2

[hooks.managed]
codex = ["tool-policy", "session-audit"]
claude = ["workspace-policy"]
pi = ["session-policy"]
```

命名 env 可按引擎替换列表。未声明的引擎沿用前层选择。空列表表示当前 env 不投递该引擎的受管 Hook，原生配置仍由引擎加载。Codex Notebook 可用 `acm --env notebook -- codex-notebook` 选出专用列表，Notebook 的原生配置、账号、工作目录和审批保持各自归属。

若同一台设备上的 Codex 账号需要独立启用 Hook，可在公共配置使用 `[hooks.codex_accounts]`，例如 `default = []` 与 `notebook = ["tool-policy"]`。设备的 `[hookCodexHomes]` 将每个账号名绑定到各自的绝对实体目录。ACM 按传给引擎的 `CODEX_HOME` 选择，识别的账号 wrapper 优先，无 `CODEX_HOME` 时使用 `$HOME/.codex`。命名 env 与账号选择独立，无绑定账号不会获得任何受管 Codex Hook。启用账号配置时，各 env 中省略 `hooks.managed.codex` 或将其清空。用 `acm preview --entry codex-notebook --hooks` 与 `acm preview --engine codex --hooks` 核对 `Codex account`。

仅在本机启用时，在设备 TOML 的 `[managedHookAccounts.codex.notebook]` 或 `[managedHookAccounts.claude.local]` 中填写账号的绝对实体 `home` 和 `ids`。Claude 以实际 `CLAUDE_CONFIG_DIR` 或 `$HOME/.claude` 匹配。普通 ACM、业务 env 和识别的账号 wrapper 都按实际账号选择，同一引擎只用一种选择方式。公共配置、原生裸启和无绑定的独立账号不需要改动。

## 来源与识别

设备上的 `[roots].managed-hooks` 指向存放 `managed/codex.json`、`managed/claude.json`、`managed/pi.json` 的实体目录。省略时沿用 `[roots].hooks`。`[roots].hook-assets` 可指向独立的配套文件根。省略时使用清单根。清单和配套文件按 ACM 已有的本机资产来源规则检查。设备字段及批准均由操作者管理，受管 Hook 选择依赖设备来源，不能用可移植 ZIP 代替。

Codex 与 Claude 原生命令清单使用 `version`、`files`、`groups`，可增加 `nativeFiles`。`files` 逐项声明配套文件的相对路径和 SHA-256。`nativeFiles` 记录运行时引擎目录内的文件名及它应指向的同一份已核对资产。使用 `{"file":"...","ids":["..."]}` 可把这一关系限定到需要此文件的 Hook ID。部署原有脚本时应列齐导入、调用或配置依赖。选择与审批以清单声明范围为准，ACM 不推导任意 Shell 的间接依赖。

会话载荷可使用可信资产根内的私有入口，`assetLinks` 将相对别名绑定到已固定的文件或包含已固定文件的目录。可用 `executables` 核对必要的可执行位，用 `absentFiles` 确认会改变行为的可选配置仍未部署。迁移改了命令路径时，在相同事件分组用 `replaces` 列出旧的 `command` 和（如有）`args`。发现旧登记时 ACM 仍阻止受管启动。管理者应在移除旧登记前检查实际交给原生引擎的路径、完整依赖和原生审批效果。更新时制作新的可信快照，重新核对设备摘要或 Codex 的实际命令与槽位。

```json
{
  "version": 1,
  "files": {"personal/guard.py": "<SHA-256>"},
  "nativeFiles": {"hooks/guard.py": "personal/guard.py"},
  "groups": {
    "PreToolUse": [
      {
        "id": "tool-policy",
        "matcher": "Bash|exec_command",
        "hooks": [{"type": "command", "command": "python3 \"${CODEX_HOME:-$HOME/.codex}/hooks/guard.py\" pre", "timeout": 10}]
      },
      {
        "id": "tool-policy",
        "matcher": "apply_patch",
        "hooks": [{"type": "command", "command": "python3 \"${CODEX_HOME:-$HOME/.codex}/hooks/guard.py\" patch", "timeout": 5}]
      }
    ]
  }
}
```

ID 可标识多个事件、匹配组或同一组的多个处理器。命令、匹配器、超时和失败设置按原生契约投递。Codex 未选组保留空槽位，因此各 env 的选择不会使后面的审批键移位。Claude 的临时 settings 文件只包含该次会话的 Hook 及必要的 ACM Skill 设置。它沿用原生 settings 层的加载顺序。若调用者同时提供 `--settings` 或影响这一范围的设置来源，预览与启动会报告冲突，保留调用者的原生设置。

迁移期间，若旧 Codex 投递与受管投递生成完全相同的事件参数，ACM 只传递一次并沿用对应槽位的原生批准。旧投递还有其他或不同的 Hook 参数时，ACM 报告冲突。与独立原生登记的重叠仍会阻断。每次启动按当前公共层、env 及账号选择重新生成参数和会话资源。已有会话继续使用各自的资源，普通 env 切换不改用户配置。

Pi 的 `extensions` 以 ID 指向 `files` 中已经核对的原生入口，可保留多文件目录与原模块导入关系。`events` 是操作者提供的事件清单，用于预览，回调注册与工具匹配仍由原扩展完成。ACM 将临时加载器作为原生 `--extension` 传入。导入或注册失败时，该次受管进程停止。两版 Pi 的原生流程中，`tool_call` 返回 `block: true` 可在执行前阻断工具，未执行的调用不进入 `tool_result`；正常执行后 `tool_result` 可替换工具输出。扩展加载后的回调错误遵循 Pi 原生语义，`ready` 仅确认投递预检通过。

```json
{
  "version": 1,
  "files": {"agentic-hooks/index.ts": "<SHA-256>", "agentic-hooks/bridge.py": "<SHA-256>"},
  "extensions": {
    "session-policy": {"entry": "agentic-hooks/index.ts", "events": ["session_start", "tool_call", "tool_result"]}
  }
}
```

## 预检与批准

1. 用 `acm preview --engine ENGINE --hooks` 查看来源、事件和匹配位置。Notebook 等入口用 `--entry PROGRAM`。对于本来需要原生参数的调用，预览在 `--` 后接相同参数。选择 `--json` 可获得精确位置和清单摘要。`ready` 表示已验证当前来源和可见的加载条件。它不能替代实际正反事件、顺序和审计检查。
2. Codex `native-review-required` 由原生引擎审批。用 `acm preview --engine codex --json --hook-review-args` 读取准确的 `nativeReviewArgv`。命令正文只出现在这份显式本机审阅输出中。操作者在相同 HOME、工作区和命名配置用原生 CLI 及这些参数进入审阅界面，核对审批并退出。批准绑定该 HOME、槽位和定义。普通受管启动在审批缺失时返回诊断。 [Codex Hook 信任](https://learn.chatgpt.com/docs/hooks#review-and-trust-hooks)
3. Claude 和 Pi 通过原生 flags 加载，无同等的按槽位审批界面。设备操作者核对清单与配套文件，再将各引擎预览给出的 `manifestSha256` 写到设备 TOML 的 `[hookApprovals]`。没有匹配批准时为 `device-review-required`。引擎自己的权限、项目审批、已启用的插件和管理设置继续由引擎处理。 [Claude settings 参数](https://code.claude.com/docs/en/cli-reference) · [Pi 扩展](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/extensions.md#extension-locations)

目标用户、项目、可见插件中观察到同事件同命令的既有登记时，受管启动报告冲突。Pi 用户根下的 `settings.json` 和 `extensions` 支持指向可核对的实体文件或目录的直接符号链接。ACM 使用现有本机来源规则验证链接位置、目标和实际扩展入口，并在启动前复核。Pi 继续通过原有入口加载；不透明的包或其他重定向来源仍会令预检停止。Codex 会拒绝覆盖受管 Hook 槽位或其审批的 CLI 参数。原生引擎的其他远端、运行中重配或替代启动线路需要独立验证。

切换时应先备份原注册、其原生审批和 ACM 选择。逐入口确认受管会话与裸启动的差异，由操作者决定哪些入口改用 ACM。在确认正反事件各触发一次并核对审计后，才退役重复原生条目。回退时恢复原注册与 ACM 选择的原始字节，再起一个独立验证会话检查原生行为。

可用 `python3 scripts/managed-hooks-probe.py --pi /path/to/pi-release-binary` 在完整 Linux 验证环境中重跑三引擎探针。添加 `--engine pi` 仅检查 Pi，添加 `--acm-entry /path/to/acm` 检查正式启动器。探针使用临时 HOME、合成脚本与网络隔离。Pi 使用本地生成的模型响应测试 `session_start`、`tool_call`、`tool_result`，并核对审批、摘要和重叠发现。Codex 只通过引擎原生审核新建的测试登记。
