# Pi Model Router v1.0.0

适用于 **Pi Coding Agent 1.10.0** 的通用全局模型路由扩展。通过原生 Virtual Models 实现；不需要 pi-model-switch，不修改 Pi 源码，不调用独立的分类模型，也不要求修改 mattpocock/skills 或业务项目的 AGENTS.md。

## 1. 特性与边界

- 支持任意 Pi 已配置且已认证的物理**聊天模型**：OpenAI / Codex、智谱、Anthropic、Gemini、DeepSeek、OpenRouter、自定义兼容 Provider、本地模型等。不是让 Pi 自动接入尚未配置的模型。
- 可配置多个 profile（模型组合），每个 profile 自定义任意角色、候选模型、thinking level、Skill 路由、文本规则、工作流。
- 选择一个虚拟模型，例如 `model-router/mixed`，由路由器确定每次请求真正使用的模型。Pi 负责认证、消息上下文、工具执行、流式输出、压缩与会话记录。
- 同一个任务内可以从计划切到实现，再切到审查。**初始路由由扩展程序判定；任务内阶段切换由 Agent 的 `model_router_handoff` 工具明确触发，扩展执行并限制切换。** 不把普通 read/write/test 当作阶段结束的可靠证据。
- 原生 `/model` 仍然可随时选择物理模型，直接绕开自动路由。支持锁定 profile 内某个角色。
- 使用 Pi 的分支状态存储路由相位，续聊保留上下文，无额外模型分类请求。缓存可能因跨模型切换失效。
- 不读取、保存、修改任何 API Key，不替换 Provider endpoint，不修改 settings.json。不同供应商可能接收同一会话的上下文（代码、工具结果、图片等）；仅配置你信任且被允许接收项目数据的服务。

### 默认 profile

| Profile | plan | implement | review |
|---|---|---|---|
| glm | zai-coding-cn/glm-5.4 | zai-coding-cn/glm-5.3-flash | zai-coding-cn/glm-5.4 |
| mixed | openai-codex/gpt-6.3-astra | zai-coding-cn/glm-5.3-flash | openai-codex/gpt-6.3-astra |

以上模型与 Provider ID 与 Pi 1.10.0 内置目录匹配，但不代表你的账号必定有权限。你的自定义 Provider、登录类型及套餐可能不同。**请以本机可用模型为准。** 如果通过普通 OpenAI API 而非 Codex 使用，请改成你实际的 Provider/model ID；不同认证、套餐、用量政策由供应商决定。

## 2. 安装（只需要复制 3 个文件）

先确认 Pi 版本和登录模型：

```bash
pi --version
pi --list-models glm
pi --list-models gpt
```

如果缺模型，先按照你原有的方式配置 Pi Provider 或在 Pi 中使用 `/login`。不要在路由配置中填写 API key。未登录的 models 可以先用自己的 models.json / 扩展接入。

解压 ZIP。假设你的当前目录是解压后包含 index.ts、router.ts、config.json 的 **pi-model-router** 目录。

### Windows PowerShell

```powershell
$agentDir = if ($env:PI_CODING_AGENT_DIR) { $env:PI_CODING_AGENT_DIR } else { Join-Path $HOME '.pi\agent' }
$dest = Join-Path $agentDir 'extensions\pi-model-router'
if (Test-Path $dest) { throw "目标已存在，请先备份配置或移走旧目录：$dest" }
New-Item -ItemType Directory -Path $dest -Force | Out-Null
Copy-Item -Path index.ts,router.ts,config.json -Destination $dest
```

### Linux / macOS

```bash
dest="${PI_CODING_AGENT_DIR:-$HOME/.pi/agent}/extensions/pi-model-router"
if [ -e "$dest" ]; then
  echo "目标已存在，请先备份配置或移走旧目录: $dest"
else
  mkdir -p "$dest"
  cp index.ts router.ts config.json "$dest/"
fi
```

如果启动 Pi 时显式使用 `--agent-dir`，则以该目录为准。不要将整个源码包或开发用 node_modules 放进 extensions（Pi 只需这三个文件）。无需执行 npm install。该布局已由真实 Pi 1.10.0 模拟运行验证。

编辑目标目录下的 `config.json`，将模型 ID 替换为第一步查出的实际值。启动或重启 Pi。已启动的会话可以尝试 `/reload`；如果自动模型没有刷新，请重启。

进入 Pi 后诊断：

```text
/route profiles
/route models glm
/route models gpt
/route doctor glm
/route doctor mixed
```

doctor 仅检查模型目录与认证配置是否存在，不发送真实 API 请求，不验证额度、实际模型访问权限或密钥有效性。

## 3. 日常使用

### 方式 A：选择自动模型

```text
/route use mixed
```

等效于通过 Pi 原生 `/model` 选择 `model-router/mixed`。也可以直接启动：

```bash
pi --model model-router/mixed
```

如希望新会话默认选用 mixed，确认 doctor 和实际小任务都通过后，可以在现有全局 settings.json 中**合并**这两个键（不是覆盖现有文件）：

```json
{
  "defaultProvider": "model-router",
  "defaultModel": "mixed"
}
```

### 方式 B：明确请求

```text
/skill:implement 完成 06 号票，遵循票面与 AGENTS.md，按项目约定测试。
```

```text
使用 implement skill 完成 06 号票。
```

```text
[route:plan] 分析跨模块架构问题，先给方案，不修改代码。
```

```text
[route:review] 审查当前 git diff，只报告发现的问题。
```

`[route:角色名]` 必须在任务文本最前面；若通过 /skill:name 调用，可放在该 Skill 参数的开头。它只指定这一轮的初始相位，而不是永久锁定；后续仍允许按工作流 handoff。未知角色会报错，不悄悄改用默认模型。

### 方式 C：锁定 / 暂停自动路由

```text
/route lock plan
```

此时虚拟模型变为 `model-router/mixed--plan`，禁止 Agent 切到其他角色。恢复：

```text
/route auto
```

完全切回物理模型：

```text
/route off zai-coding-cn/glm-5.4
```

或者直接使用 Pi 原生 `/model` 选任何物理模型。这时扩展不会自动换模型（两个辅助工具仍在工具目录，但 handoff 会拒绝执行）。用户操作选择模型优先于自动路由；正在运行的任务中，自定义 /route 选择类命令会拒绝变更，请等本轮结束或先按 Esc 停止。

### 全部命令

| 命令 | 用途 |
|---|---|
| /route profiles | 所有 profile 和角色 |
| /route use mixed | 选择 mixed 自动路由 |
| /route use mixed implement | 选择并锁定 mixed 中的 implement |
| /route lock review | 锁定当前 profile 的角色 |
| /route auto | 当前 profile 恢复自动 |
| /route off provider/model | 回到指定物理模型；无参数时显示提示 |
| /route models [关键字] | 已认证物理聊天模型完整 ID |
| /route doctor [profile] | 逐角色检查候选模型 |
| /route status | 当前选择、角色、请求的模型、切换原因 |
| /route stats | 当前分支 Assistant 记录、token 与目录估价 |

Pi 原生 footer 还会显示最近实际使用的物理模型；`/session` 可查看物理模型统计。扩展状态栏显示请求的 thinking level，实际 level 由 Pi 按目标模型能力调整。虚拟模型自身只有 off，改变虚拟模型的 /thinking 不用于控制物理模型推理；请编辑 config.json 中的 thinkingLevel。

## 4. 配置详解

以下是可直接用于 config.json 的最小**示意**（候选模型 ID 必须与自己的 Pi catalog 一致，可以保留 ZIP 中的完整默认配置）：

```json
{
  "version": 1,
  "profiles": {
    "mixed": {
      "roles": {
        "plan": [
          { "model": "openai-codex/gpt-6.3-astra", "thinkingLevel": "high" }
        ],
        "implement": [
          { "model": "zai-coding-cn/glm-5.3-flash", "thinkingLevel": "low" },
          { "model": "zai-coding-cn/glm-5.4", "thinkingLevel": "low" }
        ],
        "review": [
          { "model": "openai-codex/gpt-6.3-astra", "thinkingLevel": "high" }
        ]
      },
      "defaultRole": "plan",
      "directRole": "implement",
      "skills": {
        "grill-me": "plan",
        "to-prd": "plan",
        "to-issues": "plan",
        "implement": "implement",
        "tdd": "implement",
        "diagnose": "plan",
        "review": "review"
      },
      "rules": [
        { "pattern": "^(?:请\\s*)?审查", "role": "review" },
        { "pattern": "^(?:请\\s*)?实现", "role": "implement" }
      ],
      "maxHandoffs": 4,
      "reviewAfterImplement": true,
      "roleInstructions": {
        "plan": "只进行需求、设计与复杂诊断；需要用户批准时暂停。",
        "implement": "按已批准的方案实现，并执行票面规定的测试。",
        "review": "以审查者身份检查变更，未经授权不直接修复。"
      },
      "workflow": [
        "当需求已经明确且通过必要审批，再交给 implement。",
        "实现及测试完成后，若属非平凡代码变更且规则允许，交给 review。"
      ]
    }
  }
}
```

- 角色及 profile 名使用小写英文、数字、单连字符，例如 `research`、`security-review`；可任意命名，不必使用 plan / implement / review。为自定义角色配置 roleInstructions 和 workflow，使 Agent 知道何时交接。
- `roles` 每个角色至少一个候选对象，model 是**精确匹配**的 provider/modelId。继续阶段优先选上次成功解析的候选，有效时不再切换；否则按候选顺序选首个目录中存在、非虚拟且认证已配置的模型。候选列表是明确授权的备用范围，示例 ZIP 默认没有跨供应商隐式备用。
- `thinkingLevel` 支持 off/minimal/low/medium/high/xhigh/max，由 Pi 1.10.0 按实际模型能力调整。比如 GLM-5.3-Flash 示例用 low，并不是所有模型都支持 low 或 high。
- `defaultRole` 是无法判定任务类型的新请求使用的角色。默认 plan 是保守设置：避免无明确需求时直接动手。如果想将日常请求优先交给 Flash，可改成 implement。
- `directRole` 可选，缺省为 defaultRole。它用于 Pi 发起的非 agent loop 请求，如上下文压缩摘要。路由器不会因此新建阶段状态；固定角色模式的 direct 也使用固定角色。若不希望摘要发送到较低价或另一供应商的模型，请指定相同供应商的合适角色。
- `skills` 映射采用实际 Skill 名字。检测 Pi 展开的 /skill:name 调用，或用户以“使用/调用/执行/运行/用/use/run/invoke + Skill 名”开头的显式描述；不扫描 Skill 正文中的关键字，也不把一般提及 Skill 当作执行。
- `rules` 是按数组顺序执行的 JS 正则，使用 i/u flag，只匹配用户任务文本的前 4000 字符。建议以 ^ 锚定明确动作；JSON 需转义反斜杠。只在本机受信配置中添加简单正则。
- `maxHandoffs` 每个新用户请求最多允许的交接次数（0–12，默认 4）；不是 API 自动重试上限，也不是 session 全局开销上限。新消息（包含 steering）重置计数。
- `reviewAfterImplement` 是提供给 Agent 的审查流程规则，不是强行插入一个额外审查请求的硬编码开关。常规小改动可不审查；如 Skill 或用户要求停下审批，则必须停下。
- `roleInstructions`、`workflow` 可选，用于定制语义和阶段约定。不是物理模型系统提示的替代品。
- 配置修改后 /reload 或重启。格式不合法时扩展会报错加载失败；不会把无效配置中的任意模型作为默认。

## 5. 路由机制

初次用户请求优先级（高 → 低）：

1. 用户使用 /model 选择了物理模型：扩展不参与。
2. 用户锁定虚拟角色：固定选该角色。
3. 用户在任务开头明确写 [route:角色]。
4. 显式 Skill 映射。
5. 文本 rules（首先命中者）。
6. 仅“继续 / 确认 / yes / continue”等简短延续消息保留分支上一阶段。
7. profile 的 defaultRole。

工具循环中：按 Pi 的分支状态保持同一模型；当 Agent 完成规划、发现需要升级的问题或完成实现需要审核时，调用 `model_router_handoff`。工具必须是这一回复的唯一、直接工具调用；锁定角色、重复目标、未知角色、候选不可用以及超出交接次数均被拒绝。成功结果在下一次请求时由路由器应用。若用户插入新指令则新指令优先。

自动重试：一般使用原阶段已配置的同一候选；**不因 429、过载、API 错误、无额度或失效 token 自动换供应商**。备用只解决目录/认证配置不可用的情况。如果 API 返回错误，请先查看 Pi 自身错误，再手动切角色/模型或调整配置。避免不受控付费。

对于 implement / tdd 的票面流程：

1. 首次请求按 Skill 直接进入 implement（无需先用高阶模型分类）。
2. 模型读取票面、按规定编写测试和实现。
3. 必须批准的设计变动先停下来征询用户；遇到复杂诊断或者连续真实修复失败，Agent 可交接到 plan。
4. 方案明确后再 handoff implement。
5. 实质性工作且符合 Skill 约定时，Agent handoff review；若审查发现问题且授权修复，再交接回 implement。
6. 根据项目流程报告证据、更新票面、提交（如获授权）。

工具 handoff 依赖模型理解和遵守工作流，因此不保证所有阶段都必定被调用。显式 Skill 路由、角色锁定、候选限制、交接计数是程序层面的强制规则；“完成规划、是否该审查、复杂问题升级”依靠模型语义判断。审查使用相同会话的另一物理模型，不是隔离的独立 Reviewer Agent。没有自动并行工作、自动 Git 提交、自动启动新的业务任务。

## 6. 测试

扩展使用 Pi 1.10.0 官方 npm 包实际类型和运行时验证。发布包不含 API key、真实用户任务和 node_modules。开发者可在解压目录运行（开发测试才需要 npm）：

```bash
npm ci --ignore-scripts
npm test
npm run typecheck
npm run test:integration
```

- 单元：配置检查、任意 provider/model、显式及展开 Skill、规则优先级、继续任务、状态复用、拒绝异常/多重交接、锁定、计数、direct、候选排序。
- 集成：真实 Pi 1.10.0 启动，在隔离的临时 agent-dir 中注册两个**纯模拟** Provider；测试跨 Provider 的同任务三阶段交接、Skill 展开、同阶段粘性、候选备用、锁定、选择物理模型旁路、拒绝批量交接、不可用角色错误、保存/恢复会话、RPC 命令。
- 未测试真实 OpenAI/智谱 API、用户机器的登录凭据/模型权限、真实 Provider 缓存或 Coding Plan 额度统计，也未对所有其他扩展的兼容性做穷举。TUI 的视觉效果和实际模型遵守 handoff 指令的比例需在用户环境观察。
- /route stats 使用当前分支持久化的 Assistant 记录。可能不包含未持久化的重试或直接压缩请求，且 catalog 价格估算不是订阅套餐账单。权威套餐消耗以供应商后台为准。
- 此扩展不包含智能分类模型。如需更复杂的自动判断，可按实际使用效果增加规则，或未来另行设计分类器。

## 7. 卸载与更新

先用 /model 选回物理模型。如果曾设置 defaultProvider/defaultModel，将其恢复成原值；退出 Pi，将 extensions/pi-model-router 移出 extensions 或删除这个目录即可。升级时先备份 config.json，只替换 index.ts/router.ts，按新版本说明迁移配置，不要覆盖你的模型组合。

## 8. 官方参考

- Pi Virtual Models: https://docs.pi.dev/latest/virtual-models
- Pi Extensions: https://docs.pi.dev/latest/extensions
- Pi 1.10.0 release: https://pi.dev/changelog/releases/1.10.0
- Pi 0.99.0（Virtual Models 引入）: https://pi.dev/changelog/releases/0.99.0
- 智谱模型搭配指南: https://docs.bigmodel.cn/cn/coding-plan/learning-resources/flash-and-glm-5-4

以实际 npm @earendil-works/pi-coding-agent@1.10.0 包内文档和类型为兼容性基线。
