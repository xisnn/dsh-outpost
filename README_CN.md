<div align="center">

[English](README.md) | **简体中文**

# Rurea（流云）

**不需要电脑、不霸占主屏的端侧 Android AI Agent 与伴侣。**

原生控屏 + 后台虚拟副屏 · 免 Root 本地 Linux 沙箱 · 离线 WebGL2 2.5D 立绘 · 代码级防误付 / 密码硬护栏

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Latest Release](https://img.shields.io/github/v/release/xisnn/Rurea?label=Release&color=6d28d9)](https://github.com/xisnn/Rurea/releases/latest)
[![Android](https://img.shields.io/badge/Android-7.0%2B%20%28API%2024%2B%29-3DDC84?logo=android&logoColor=white)](rurea-mobile/android/build.gradle)
[![Stack](https://img.shields.io/badge/Stack-Kotlin%20%2B%20React%20Native-7F52FF)](rurea-mobile)
[![No Root](https://img.shields.io/badge/Root-Not%20Required-10b981)](#三阶上手从零权限到完全体)

[下载签名 APK (`v0.19.0`)](https://github.com/xisnn/Rurea/releases/latest) · [校验安装包](docs/release-verification.md) · [真机兼容矩阵](#真机兼容性矩阵) · [参与贡献](CONTRIBUTING.md)

</div>

---

## 实录演示

| 离线 WebGL2 2.5D 立绘通话 | 悬浮胶囊认人拟回复 | 端侧沙箱生成文档与预览 |
| :---: | :---: | :---: |
| ![离线 WebGL2 2.5D 立绘在庭院廊下与柔光窗边昼夜场景间切换](docs/demos/webgl2-portrait.gif) | ![悬浮胶囊读屏识别联系人并生成三条风格回复，点选填入输入框且不自动发送](docs/demos/capsule-reply.gif) | ![端侧生成三页汇报 PPT 并在应用内预览幻灯片与讲者备注](docs/demos/sandbox-doc-preview.gif) |
| 实时呼吸、眨眼与昼夜光影（「庭院廊下」↔「柔光窗边」），纯本机离线渲染，零第三方商业角色 SDK。 | 读取当前聊天界面并识别联系人关系，在独立轻通道生成 3 种语气草稿，点选直接填入输入框，绝不自动乱发。 | 在手机端执行 `doc_create_ppt` 生成可编辑 PPT，应用内直接渲染预览每页版面，并在手机工作台展开讲者备注。 |

---

## 为什么做 Rurea？

市面上的手机自动化 Agent 大多需要拖着一台电脑跑主控脚本，或者干活时死死占住前台主屏让你干瞪眼。Rurea（流云）从底层就是按**主力机独立日用**设计的：

| 维度 | 传统手机控屏 Agent（需 PC 主控 / 占主屏类方案） | Rurea |
| --- | --- | --- |
| **脱离电脑独立运行** | 需要连接 PC 或服务器运行主控循环 | 纯手机端独立运行；可选的零依赖电脑 MCP 节点仅在需要访问电脑目录时按需启动 |
| **干活时不抢主屏** | 接管前台主屏，执行期间无法正常使用手机 | 支持 **Android 11+（API 30+）后台虚拟副屏**，任务在后台跑，主屏照常刷手机 |
| **不止于点屏幕** | 仅支持 GUI 点击与输入 | 内置 **免 Root 本地 Linux 沙箱** 与 `SKILL.md` 技能，直接跑脚本并应用内交付/预览 PDF 与 Office 文档 |
| **主力机安全护栏** | 偏测试框架，缺少消费级防误操作约束 | **三档审批模式** + 代码级硬禁真实付款、银行应用、密码框与改写自身界面 |
| **伴侣体验与轻通道** | 单纯的指令执行器 | 多伙伴独立人格与长期记忆、离线 WebGL2 2.5D 语音通话、按联系人严格隔离的悬浮胶囊拟回复 |

---

## 三阶上手：从零权限到完全体

不需要一上来就开高危权限。按你的需要逐级解锁：

### Level 1｜1 分钟零权限尝鲜（Android 7.0+ / API 24+）

1. 前往 [Releases](https://github.com/xisnn/Rurea/releases/latest) 下载开箱即用的签名包 `rurea-v0.19.0.apk`，按 [docs/release-verification.md](docs/release-verification.md) 核对 SHA-256 校验和后安装。
2. 打开「设置 → 模型与搜索」，填入你常用的大模型 API Key（或 OpenAI 兼容接口）。
3. 立刻体验多伙伴文字聊天、独立记忆与离线 WebGL2 2.5D 立绘语音通话——全程**无需**无障碍或 ADB 权限。

### Level 2｜3 分钟端侧生产力

1. 使用内置的**手机工作台（免 Root 本地 Linux 沙箱）**在手机上直接运行脚本、整理本地文件并产出可交付文档。
2. 调用按需加载的 `SKILL.md` 技能——可参考 [内置技能](rurea-mobile/android/app/src/main/assets/skills)（结构化笔记、跨平台比价核对、短视频与图文社区整理等），也支持导入自己的技能文件或 ZIP 包。
3. 直接生成 PPT、Word、Excel 或 PDF，在应用内核对页面渲染与讲者备注后再保存或分享。

### Level 3｜5 分钟解锁完全体（Android 11+ / API 30+）

1. 打开「设置 → 手机与副屏」，按引导开启 **Android 无障碍服务**，先跑一次只读检查确认 Rurea 能正确识别界面。
2. 在可信 Wi-Fi 下直接在手机端完成**无线调试配对**，启用**后台虚拟副屏**。
3. 切到 5G 前可按需开启本机 `5555` 端口保活，并打开「自动重连无障碍服务」——即使从最近任务划走应用，后台服务也会在授权有效范围内自动尝试恢复连接。
4. 全面解锁**悬浮胶囊认人拟回复**、**应用手册（Playbook）**、**快捷通过（Quick Pass）**与系统助手协同（如小米超级小爱）。

> **系统版本说明**：Rurea 安装与基础运行要求 **Android 7.0+（API 24+）**（`targetSdk 36`）；本机无线调试配对与后台虚拟副屏依赖 **Android 11+（API 30+）**。后台保活与恢复表现同时受具体厂商 ROM 省电策略影响。

---

## 核心能力一览

### 伙伴陪伴与离线语音通话

- **多伙伴独立灵魂与记忆**：按伙伴管理会话、独立人格（`SOUL.md`）与长期记忆，轻点顶栏即可编辑会话名。
- **离线 WebGL2 2.5D 立绘**：实时呼吸、眨眼与场景光影（「庭院廊下」「柔光窗边」或「随昼夜自动」），角色渲染完全离线运行，不绑定第三方商业角色 SDK。是否联网仅取决于你自选的模型、语音识别与合成服务。

### 前台与后台控屏自动化

- **原生控屏 + 后台虚拟副屏**：通过 Android 无障碍服务读取界面树、点击、滚动与输入；需要保留主屏时，让兼容应用在后台虚拟副屏（Android 11+）中运行。
- **无线调试 5555 保活与划后台自恢复**：支持手机本机直接无线调试配对、Wi-Fi 切 5G 时启用 `5555` 保活，以及从最近任务划走后按授权边界自动尝试恢复无障碍连接（若系统撤销授权则需手动重新确认）。
- **悬浮胶囊读屏拟回复**：在聊天界面读取对方来信，按联系人关系与语气隔离，在独立轻通道生成 3 条候选草稿，点选填入输入框且绝不替你点击发送。
- **系统助手协同**：在兼容的小米设备上可通过副屏调用超级小爱（`assistant_search`），等待正文生成稳定后再带回对话；超时会明确提示未取得正文。

### 本地沙箱、应用手册、快捷通过与技能生态

- **免 Root 本地 Linux 沙箱**：无需 Root 即可在手机沙箱跑脚本与处理文件，生成的 Office 文档和 PDF 可直接应用内预览。
- **Playbook 与 Quick Pass**：**应用手册（Playbook）**记录并可编辑特定应用的操作步骤；**快捷通过（Quick Pass）**用本地规则处理重复弹窗与跳过按钮（支持限定仅任务期间生效），显著降低 Token 消耗与等待延迟。
- **开放 `SKILL.md` 技能**：纯 Markdown + YAML frontmatter 的按需披露（`on-demand`）技能规范，查看 [内置技能](rurea-mobile/android/app/src/main/assets/skills) 或导入自定义文件 / ZIP 包。

---

## 安全审批与隐私护栏

在「设置 → 安全与审批」中选择自动化程度，首次使用建议保留默认的**均衡模式**：

| 模式 | 哪些操作需要你确认 |
| --- | --- |
| **严格模式** | 点击、输入、写入工作区和保存长期记忆等动作逐次确认。 |
| **均衡模式** *（默认推荐）* | 常规浏览、短搜索和可逆的本地操作自动执行；外发、发布、删除等敏感操作需确认。 |
| **完全访问** | 允许自动执行更多操作（含分享和外发）。仅在充分信任任务与目标应用时开启。 |

**所有模式代码级硬护栏（`ActionSafetyPolicy`）：** 严禁**真实付款**、**操作银行应用**、**填写密码框**，以及通过控屏**改写 Rurea 自身界面**。遇到系统敏感页或资金页面，请始终亲自接管。

使用在线大模型、语音服务或系统助手时，相关请求会发往你配置的服务商。请按最小权限原则开放应用和文件访问，在可信网络上使用无线调试并在用完后关闭。切勿将 API 密钥、配对码、私人聊天记录或未脱敏截图贴进公开 Issue 与日志，安全披露见 [SECURITY.md](SECURITY.md)。

---

## 真机兼容性矩阵

不同 Android 厂商在无障碍持久性、无线调试 `5555` 保活与后台省电策略上差异明显。以下是当前实测基线——**欢迎提交你的真机测试报告，一起点亮更多品牌！**

| 机型 / 品牌 | 系统 / ROM | Level 1–2（聊天 / 立绘 / 沙箱） | Level 3（无障碍 / 副屏 / 5555 保活） | 状态与说明 |
| --- | --- | :---: | :---: | --- |
| **Redmi K70** | HyperOS（Android 15–16） | ✅ 已验证 | ✅ 已验证 | 已验证无线 ADB `5555` 保活、有界无障碍自恢复与超级小爱副屏协同。 |
| **Android 36 模拟器** | AOSP Android 16（API 36） | ✅ 已验证 | ✅ 已验证 | 完整 CI 与验收基线（WebGL2 立绘、悬浮胶囊、沙箱与 PPT 预览）。 |
| **Google Pixel** | 原生 Android（11–16） | 🧪 待社区实测 | 🧪 待社区实测 | 征集 Pixel 7–9 真机反馈。 |
| **Samsung Galaxy** | One UI | 🧪 待社区实测 | 🧪 待社区实测 | 征集 One UI 省电策略与副屏反馈。 |
| **OPPO / OnePlus** | ColorOS / OxygenOS | 🧪 待社区实测 | 🧪 待社区实测 | 征集后台保活与无障碍恢复反馈。 |
| **vivo / iQOO** | OriginOS / FuntouchOS | 🧪 待社区实测 | 🧪 待社区实测 | 开发者注意：vivo 禁用 `am instrument`（见 [known-issues.md](docs/known-issues.md)）。 |
| **华为 / 荣耀** | HarmonyOS / MagicOS | 🧪 待社区实测 | 🧪 待社区实测 | 征集无线调试与无障碍权限表现反馈。 |

- 🧪 **在你的主力机上试过 Rurea？** [提交机型兼容性实测反馈](https://github.com/xisnn/Rurea/issues/new?template=device-compatibility.yml)，帮大家点亮你的品牌！
- 🧩 **写了好用的 `SKILL.md`、Playbook 或 Quick Pass 规则？** [分享你的技能 / 自动化规则](https://github.com/xisnn/Rurea/issues/new?template=skill-playbook-share.yml)。

---

## 仓库结构与源码构建

| 目录 | 说明 |
| --- | --- |
| [rurea-mobile](rurea-mobile) | Android 客户端。React Native 负责界面，Kotlin 实现端侧代理、控屏、无线配对、本地沙箱与系统集成（`minSdkVersion 24`、`targetSdkVersion 36`）。 |
| [rurea-mcp-node](rurea-mcp-node) | 可选的零依赖电脑 MCP 节点。仅在需要访问电脑上指定目录时启动，支持 `--read-only` 只读模式。 |

### 本地开发环境

- 准备 **Node.js 20+**、**JDK 21**、**Android SDK 36**（Build Tools `36.0.0`、NDK `27.1.12297006`），并配置 `ANDROID_HOME`。
- Windows 下使用 `gradlew.bat` 替代 `./gradlew`。

### 构建与测试 Android 客户端（`rurea-mobile`）

```sh
cd rurea-mobile
npm ci
npm test
cd android
./gradlew --no-daemon --console=plain :agent-core:test :adb-pairing:testDebugUnitTest :app:compileDebugKotlin
./gradlew :app:assembleDebug -PDSH_TEST_APPLICATION_ID=com.dshoutpost.dev.rurea
```

上面的调试包使用独立包名（`com.dshoutpost.dev.rurea`）。开发时在 `rurea-mobile` 目录运行 `npm start` 启动 Metro。正式发布包使用受保护的私有签名证书（`com.dshpocket`），请勿用调试包覆盖正式安装。

### 运行可选电脑 MCP 节点（`rurea-mcp-node`）

```sh
cd rurea-mcp-node
npm test
mkdir demo-workspace
npm start -- --workspace demo-workspace --read-only
```

---

## 测试、验收、许可与历史归档

- [移动端测试说明](rurea-mobile/tests/README.md) · [Android 自动化工作流](.github/workflows/android.yml)
- [设备验收步骤](docs/rurea-acceptance-runbook.md) · [双机回归表](docs/rurea-dual-device-acceptance.md)
- [发布与签名验证](docs/release-verification.md) · [已知问题与平台边界](docs/known-issues.md)
- [安全披露说明](SECURITY.md) · [参与贡献指南](CONTRIBUTING.md) · [MIT 许可证](LICENSE)
- 早期 **DSH Outpost `v0.18.3`** 历史源码已只读归档至 [xisnn/dsh-outpost-archive](https://github.com/xisnn/dsh-outpost-archive)。
