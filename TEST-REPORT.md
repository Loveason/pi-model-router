# v1.0.0 验证记录

## 验证环境

- Pi Coding Agent: 官方 npm 包 @earendil-works/pi-coding-agent 1.10.0
- Node.js: 24.24.0（Pi 的 npm 包最低 Node 22.19.0）
- npm: 11.21.3
- TypeScript: 7.1.2
- 操作系统：Linux，隔离临时测试目录
- 重新复制完整发布源文件后，按 package-lock.json 执行 npm ci --ignore-scripts 安装成功
- 所有运行时集成测试使用本机脚本化模拟 Provider，无外部模型 API 请求、真实 API key 或额度消耗

## 结果

| 检查 | 结果 |
|---|---|
| npm test：14 个单元测试 | 14/14 通过 |
| npm run typecheck | 通过，无类型错误 |
| 实际 Pi 1.10.0：GPT 模拟 Provider → GLM 模拟 Provider → GPT 模拟 Provider | 通过 |
| 实际展开的 /skill:implement，候选备用及同模型继续调用 | 通过 |
| 锁定角色 | 通过 |
| 选择物理模型绕过路由 | 通过 |
| 与其他工具批量调用 handoff 时拒绝切换 | 通过 |
| 不可用角色报错而非任意选择 | 通过 |
| 持久化会话首轮 | 通过 |
| 真实会话恢复后保留虚拟选择与上一阶段 | 通过 |
| RPC 命令：use / lock / auto / off / doctor / models / status / stats | 通过 |

## 未验证

- 用户电脑的配置、真实账号权限、真实 GPT/GLM 供应商请求与计费。
- 真实模型在复杂任务中识别阶段及调用 handoff 的稳定性。
- 真实 API 限流/认证过期后的自动切换（此功能在 v1.0.0 中刻意没有实现）。
- TUI 视觉、所有第三方扩展组合、Windows/macOS 实机、其他 Pi 版本、自动压缩和 /tree 分支回退的端到端集成行为。相应分支状态由 Pi 原生 API 管理，direct/状态路由逻辑已做单元检查。
- npm ci --ignore-scripts 跳过了依赖安装脚本；测试不需要这些脚本，用户实际运行时无需 npm 安装扩展。

## 复验方式

测试开发依赖与运行时扩展分开。源码目录运行：

```bash
npm ci --ignore-scripts
npm test
npm run typecheck
npm run test:integration
```

安装到 Pi 时只复制 index.ts、router.ts、config.json 三个文件。
