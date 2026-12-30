# Linux 上通过 ACM 启动 Pi 和 Claude Code

`acm -- pi` 和 `acm -- claude` 使用 `config.toml` 的公共层。加上 `--env NAME` 时，按相同的选择规则合并 `profiles/NAME.toml`。引擎收到调用时的工作目录及原生参数。Orca Pi RPC 的透传方式见 [结构化启动](env-design.md#orca-结构化启动)。Linux 适配支持 Pi 1.11.0 与 Claude Code 2.1.356、2.1.357、2.1.358。设备 TOML 继续提供可信资产路径和已有指令批准，无需登记项目或工作目录。

```sh
acm -- pi
acm -- claude
acm --env demodev -- pi --no-session
acm --env demoweb -- claude --model sonnet
acm preview --engine pi --env demodev
acm doctor --engine claude --env demoweb
```

`preview` 检查 ACM 配置和本地资产。`verifiedVersions` 列出曾验证的版本，Pi 的 `compatibleVersionRange` 另列稳定发行版兼容范围。`doctor` 在隔离环境中读取已安装版本用于诊断。正常启动继承调用者的原生登录、配置、权限和发现机制。Pi 的受管安装可从版本标记解析发行入口，避免用带设置链接修复逻辑的 shell 包装器启动。设备中明确配置的引擎入口优先。所有原生参数原样交给引擎，包括管理命令、恢复、扩展、目录、配置与权限选项。preview 和启动提示标注识别到的模式和加载来源，由引擎处理这些选项。

| ACM 配置 | Pi 1.11.0 | Claude Code 2.1.356 / 2.1.357 / 2.1.358 |
| --- | --- | --- |
| 公共/命名规则、独立指令 | 会话扩展把 Markdown 追加到原生系统提示。已作为原生 AGENTS 或 CLAUDE.md 加载的同一原件只使用一次。 | 通过会话的 `--append-system-prompt-file` 追加。用户级 `CLAUDE.md` 已指向选中原件时交给原生发现。 |
| 已有的 `visible`、`explicit` Skill | 匹配标准路径和元数据时沿用原生发现。若 ACM 将完全匹配的用户级原件选成 `explicit`，会话扩展从模型目录移除这一份原件，`/skill:NAME` 仍能读取正文。 | 原生目录和调用属性照常生效。同名原生来源分别报告。已设置原生手动模式的技能可用 `/NAME`。 |
| 只在可信库中存在的选中 Skill | 通过 `--skill` 追加。现有包、扩展、资源规则或同名来源无法排除冲突时，预览列出未验证。 | 通过会话本地插件追加。用 `/acm-session:NAME` 显式选择。含原生工具授权、Hook 或命令展开等未核验前置的库内 Skill 留在库内。 |
| `disabled` | ACM 排除投递。对可核对的同一用户级原件，另从模型目录移除这一份原件。Pi 原生命令、其他来源和直接文件读取仍由 Pi 管理。 | ACM 排除投递。独立发现的原生来源照常生效。Claude 的 `skillOverrides` 按名称匹配，可能影响独立项目、用户技能和内置命令别名。 |
| ACM MCP 和 Hook | 可通过受审设备绑定追加 stdio MCP，项目及用户同名定义优先。复用既有原生 Hook。 | 可通过受审设备绑定追加唯一 stdio MCP，避免覆盖独立同名。按事件和位置复用既有原生 Hook。 |
| ACM 子代理、Workflow | 声明仍列为未验证。 | 声明仍列为未验证。 |

新增 Skill 使用原件的名称、描述及辅助文件。对于 ACM 独立追加的 `explicit` Skill，如果原件允许模型自动调用，ACM 在私有会话文件里设置 `disable-model-invocation: true`，保留原件。未选素材与 `disabled` 素材不会作为 ACM Skill 投递。相同名称指向不同原件、原生元数据与选择冲突、指令内容摘要未获批准时，预览列明原因。启动将差异摘要写到 stderr，完整条目可用同样的 `--env` 查看。 `native-candidate` 表示静态核对通过，实际出现在原生目录和模型请求仍取决于引擎发现、信任及禁用设置。`session-addition` 表示适配器会投递该 Skill，最终启用仍由引擎决定。`prompt-filtered` 表示 ACM 请求 Pi 按原件路径和原生归属从模型目录移除该用户级副本，手动命令及其他原生来源依旧有效。`excluded` 表示 ACM 排除投递，原生目录仍按自身配置发现素材。原生账号和环境变量沿用调用进程，ACM env 凭据绑定尚未实现。

新会话的临时文件在引擎退出后清理。Pi 原生的后续 turn 可继续使用会话扩展。Claude 已记录的系统提示可能随原生会话历史继续存在。要撤回装配，用 `pi` 或 `claude` 直接开启新会话。

设备绑定、必需项诊断和回退见 [会话绑定](native-session-bindings.md)。相关接口见 [Pi Skills](https://pi.dev/docs/latest/skills)、[Pi 扩展](https://pi.dev/docs/latest/extensions) 和 [Claude Code Skills](https://code.claude.com/docs/en/skills#override-skill-visibility-from-settings)。

## 本机更新和回退

先从隔离候选执行 `node /path/to/candidate/bin/acm.mjs doctor --engine pi` 和对应的 Claude 命令，再验证候选版本的会话。以下是验证后更新 Linux **CLI 程序**的做法，适用于 `~/.local/bin/acm` 已指向 `~/.local/share/acm/cli-releases` 的版本化安装。现有资产更新仍走 `acm update --dry-run` 和 `acm update`，详见 [部署文档](deploy.md)。

```sh
set -eu
candidate=/absolute/path/to/verified/acm/checkout
release_base="$HOME/.local/share/acm/cli-releases"
entry="$HOME/.local/bin/acm"
previous=$(readlink "$entry")
case "$previous" in "$release_base"/*/bin/acm.mjs) ;; *) exit 1 ;; esac
test -x "$previous"
version=$(git -C "$candidate" rev-parse --short=12 HEAD)
release=$(mktemp -d "$release_base/linux-native-$version.XXXXXX")
git -C "$candidate" archive --output="$release/source.tar" HEAD bin core package.json
tar -xf "$release/source.tar" -C "$release"
rm "$release/source.tar"
node "$release/bin/acm.mjs" doctor --engine pi
node "$release/bin/acm.mjs" doctor --engine claude
test "$(readlink "$entry")" = "$previous"
swap=$(mktemp -d "$HOME/.local/bin/.acm-swap.XXXXXX")
ln -s "$release/bin/acm.mjs" "$swap/acm"
mv -Tf "$swap/acm" "$entry"
rmdir "$swap"
printf 'Previous ACM target: %s\n' "$previous"
```

回退时，把更新输出的上一版绝对路径设为 `previous`，以同样方式在 `~/.local/bin` 的临时子目录创建指向它的软链接，再用 `mv -Tf` 替换 `~/.local/bin/acm`，核对 `readlink "$HOME/.local/bin/acm"`。保留上一版发行目录供正在运行的进程使用。
