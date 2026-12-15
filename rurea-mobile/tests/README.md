# Rurea 移动端测试

在 rurea-mobile 目录执行 `npm ci` 安装依赖，再执行 `npm test`。完整套件按顺序运行以下三项检查。

| 命令 | 范围 |
| --- | --- |
| `npm run test:agentChain` | Rurea 界面、Agent 行为、原生桥接和安全约束 |
| `npm run test:shared` | 共用组件、协议工具、网关补丁、配置及发布签名门禁 |
| `npm run typecheck` | TypeScript 类型检查 |

`node tests/run-suite.mjs --dry-run` 列出实际执行的命令。单独复测设置页返回、语音凭据隔离、生产自测入口和主题切换可执行 `node --test tests/rurea-cut1-spec.mjs`。

组件测试通过 `tests/support/component-harness.mjs` 驱动真实组件，替换设备依赖。涉及 Android 生命周期、桌面图标和外部服务的行为仍需按 [验收规程](../../docs/rurea-acceptance-runbook.md) 复核。

## 分层原则

写新测试时先想清楚放哪一层：

| 想验证 | 放哪 |
|---|---|
| 纯函数算得对不对 | 单元测试（直接 import） |
| 代码里有没有某句话 | 静态检查（但尽量少写这类） |
| 请求发出去对不对、收到什么 | 协议集成（手搓 fetch/WS） |
| **我的代码能不能正确对接** | **产品集成（import 产品代码）** |
| 整个 App 在真机上能不能用 | 真机回归清单（`docs/rurea-dual-device-acceptance.md`） |

