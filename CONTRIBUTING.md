# 参与开发

欢迎提 Issue 和 PR。改动前建议先看 [rurea-mobile/README.md](rurea-mobile/README.md) 和 [测试说明](rurea-mobile/tests/README.md)，了解项目结构、运行方式和测试约定。

## 环境

| 依赖 | 版本 |
|---|---|
| Node.js | 20+ |
| JDK | 21 |
| Android SDK | compileSdk 35 / minSdk 24 |
| DSH | 0.2.1 及以上（跑后端用） |

## 本地跑起来

```bash
cd rurea-mobile
npm install
npm test          # 单测 + typecheck，提交前请确保通过
npm run android   # 需要连着模拟器或真机
```

调试时 App 连的是 Metro（8081），需要 `adb reverse tcp:8081 tcp:8081`。

## 代码结构

```
src/
├── core/           # 协议层，不依赖 React
│   ├── transport/  # WebSocket 多路复用 + HTTP RPC
│   ├── rpc/        # 各 endpoint 的封装（session / model / account / workspace）
│   ├── fold/       # 事件流 → 聊天气泡（纯函数，有单测）
│   ├── store.ts    # 全局状态
│   └── pairing.ts  # 配对文本解析（纯函数，有单测）
├── screens/        # 页面
├── components/     # 组件
└── design/         # 主题 token
```

**约定**：`core/` 里不放任何 React 代码，这样协议逻辑能直接在 Node 里跑单测
（`tests/*.mjs` 就是这么测的）。

## 优先复用现有能力

不要重复造轮子：新增功能或修复前，先查本仓库已有的原生通道、组件、状态容器、设计 token 和测试工具，
优先扩展现有实现，不平行造一套。

- **系统能力**：优先复用已授权的现有通道。后台副屏 / 系统设置这类操作，先评估现有内置 shell 通道能否满足，
  不因为一次需求额外引入 Shizuku、常驻守护进程或新的 IPC / 网络服务。
  现有通道确实不支持时，在提交说明或验收记录里写清缺口和新增理由。
- **UI**：优先复用共享组件与设计 token，不在页面里另写一套尺寸 / 圆角 / 间距体系；确需局部差异时说明原因。
- **状态与副作用**：优先复用现有 store / 策略模块，避免每个组件各存一份导致行为分叉；
  跨会话、跨页面共享的状态放进已有容器。
- **修 bug**：先修共享根因和实际调用方，不复制粘贴一份「专用版本」；
  同时为复用边界补行为测试，防止后续绕回旧路径。
- **边界**：复用不等于强行共用不相关模块。安全边界、隐私隔离和用户明确关闭的能力，不得因为复用而被绕过。

## 提 PR 前

- `npm test` 通过
- 改动涉及协议层的话，同步更新相关说明和测试
- 截图请不要带真实会话数据

## 关于 DSH 协议

App 用的 RPC 是逆向 DSH 桌面端得到的，没有官方文档，也没有版本协商。
如果你发现 DSH 升级后某个功能挂了，欢迎在 Issue 里贴出：

- DSH 版本
- 报错的 endpoint 和返回
- 复现步骤

调试时可以直接用 Node 打 session/follow 看原始事件流，格式见开发记录里的示例。
