# Rurea

**在 Android 上和伙伴聊天、通话，也可以请它操作手机、整理资料、交付文档。**

An Android AI assistant for conversations, voice calls, phone automation and document creation. No desktop companion required.

[下载最新版本](https://github.com/xisnn/Rurea/releases/latest) · [验证安装包](docs/release-verification.md) · [源码](https://github.com/xisnn/Rurea) · [参与贡献](CONTRIBUTING.md)

Rurea 在手机上管理会话、记忆和任务。你可以给不同伙伴设定各自的性格，把阅读笔记和出行计划分开聊。需要动手时，再让它查资料、操作应用，或把结果整理成一份能直接打开的文件。日常使用无需连接电脑。

## 界面一览

| 对话 | 语音通话 · 庭院廊下 | 伙伴与会话 |
| :---: | :---: | :---: |
| ![河岸散步的示例对话](docs/screenshots/chat.png) | ![庭院廊下的实时立绘与通话控制](docs/screenshots/call.png) | ![侧栏里的不同伙伴与会话](docs/screenshots/sessions.png) |
| **设置** | **手机与副屏** | **编辑会话标题** |
| ![设置分组与审批模式](docs/screenshots/settings.png) | ![手机与副屏的控制和状态](docs/screenshots/phone.png) | ![在头像上方编辑当前会话名](docs/screenshots/rename.png) |

截图来自未配置模型、未授予控屏权限的 Android 36 模拟器。伙伴和对话均为虚构示例。通话状态由测试数据驱动，立绘由应用在设备上实时渲染。

## 从第一次对话开始

1. 在 [Releases](https://github.com/xisnn/Rurea/releases/latest) 下载 APK，按[签名与校验说明](docs/release-verification.md)核对文件后安装。
2. 打开「设置 → 模型与搜索」，选择服务并完成配置。可以先只聊天，等需要控屏时再授权。
3. 试试说「把这几条读书笔记整理成一页提纲，保留原句和出处」。点击头像上方的标题就能改名，之后从侧栏切换伙伴或回到这次对话。
4. 想让 Rurea 操作应用时，打开「设置 → 手机与副屏」，按引导开启无障碍服务并检查状态。先用一次只读任务确认它能看见目标页面，再按需配置后台副屏。

## 在手机上能做什么

### 和伙伴相处

- **文字对话**采用悬浮顶栏、边缘羽化的圆形头像和中文衬线排版。按伙伴组织会话，在「人格与记忆」中管理希望伙伴记住的内容。
- **语音通话**用 WebGL2 在本机绘制 2.5D 立绘。角色渲染可离线运行，无需第三方角色 SDK。场景可选「庭院廊下」「柔光窗边」或「随昼夜自动」。模型推理、语音识别和合成是否联网，取决于所选服务。

### 让应用在前台或后台工作

- **原生控屏**通过 Android 无障碍服务读取界面、点击、滚动和输入。需要保留主屏时，可以让兼容应用在后台虚拟副屏运行。
- **后台连接**支持在手机上直接完成无线调试配对。首次配对需要在可信 Wi-Fi 下确认系统授权。切换到 5G 前，可按需启用本机 `5555` 端口保活。开启「自动重连无障碍服务」后，即使从最近任务中划走应用，仍在运行的后台服务也会尝试恢复已授权的连接。若授权失效，需要手动确认。具体效果取决于系统版本和厂商的省电策略。
- **系统助手协同**可在兼容的小米设备上通过副屏向超级小爱提问。`assistant_search` 等待本轮正文稳定后再把结果带回对话。只有「正在思考…」等提示时会继续等待，超时会说明尚未取得正文。

### 整理资料，复用操作

- **手机工作台**可以在免 Root 的本地 Linux 沙箱运行脚本、处理文件。生成的 Office 文档和 PDF 可在应用内预览，核对后再导出或分享。
- **应用手册（Playbook）**保存特定应用的操作步骤，支持学习和手动编辑。**快捷通过（Quick Pass）**按本地规则处理重复出现的引导和跳过按钮，可限制为仅在任务期间生效。
- **技能**用 `SKILL.md` 描述可复用的任务流程。可以从[内置技能](rurea-mobile/android/app/src/main/assets/skills)了解结构化笔记、交叉比对等示例，也能导入自己的技能文件或 ZIP 包。

## 权限与隐私

在「设置 → 安全与审批」中选择自动化程度。首次使用建议保留默认的均衡模式。

| 模式 | 哪些操作需要你参与 |
| --- | --- |
| 严格模式 | 点击、输入、写入工作区和保存长期记忆等动作逐次确认。 |
| 均衡模式 | 常规浏览、短搜索和可逆的本地操作可自动执行。外发、发布、删除等敏感操作通常需要确认。 |
| 完全访问 | 允许自动执行更多操作，包括分享和外发。仅在充分信任任务与目标应用时开启。 |

**所有模式都禁止真实付款、操作银行应用、填写密码框，以及通过控屏改写 Rurea 自身界面。** 遇到系统敏感页面，请亲自接管。

使用在线模型、语音服务或系统助手时，相关请求会交给对应服务处理。请按任务需要开放应用和文件访问权限，在可信网络上使用调试功能，用完及时关闭。不要把密钥、配对码、私人对话或含有这些信息的截图贴进公开问题和日志。

## 仓库与本地开发

| 目录 | 内容 |
| --- | --- |
| [rurea-mobile](rurea-mobile) | Android 应用。React Native 负责界面，Kotlin 实现端侧代理、控屏、配对和系统集成。 |
| [rurea-mcp-node](rurea-mcp-node) | 可选的电脑 MCP 节点。只在需要访问电脑上的指定工作区时启动，支持只读模式。 |

准备 Node.js 20 或更高版本、JDK 21 和 Android SDK 36，安装 Build Tools 36.0.0 与 NDK 27.1.12297006，并设置 `ANDROID_HOME`。从仓库根目录依次执行以下命令。Windows 上可用 `gradlew.bat` 调用 Gradle。

```sh
cd rurea-mobile
npm ci
npm test
cd android
./gradlew --no-daemon --console=plain :agent-core:test :adb-pairing:testDebugUnitTest :app:compileDebugKotlin
./gradlew :app:assembleDebug -PDSH_TEST_APPLICATION_ID=com.dshoutpost.dev.rurea
```

上面的调试包使用独立包名。开发时在 `rurea-mobile` 目录运行 `npm start` 启动 Metro。正式版使用受保护的发布证书，请勿用调试包覆盖正式安装。

电脑节点没有第三方运行时依赖。从仓库根目录运行其测试，也可以在可信局域网内用一个专门的空目录试用只读节点。

```sh
cd rurea-mcp-node
npm test
mkdir demo-workspace
npm start -- --workspace demo-workspace --read-only
```

## 测试、验收与许可

- [移动端测试说明](rurea-mobile/tests/README.md) · [Android 自动化工作流](.github/workflows/android.yml)
- [设备验收步骤](docs/rurea-acceptance-runbook.md) · [双机回归表](docs/rurea-dual-device-acceptance.md)
- [发布与签名验证](docs/release-verification.md) · [MIT 许可证](LICENSE)
- 早期 DSH Outpost `v0.18.3` 历史代码归档见 [xisnn/dsh-outpost-archive](https://github.com/xisnn/dsh-outpost-archive)。
