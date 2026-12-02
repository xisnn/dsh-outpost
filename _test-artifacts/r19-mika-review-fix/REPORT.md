# Rurea R19 后的 Mika 对照审查

审查分支 `opt/p1-phone-polish`，基线 `b8681a7`（R19），R18 为 `cf646a3`。对照本地 `E:/work/_research/Mika`（HEAD `8d61573`）；复验对象为 Cindy 的 x86_64 Android 模拟器 `emulator-5554`，UDID `EDF194E5-1D51-4C72-AF6A-C09BFD030477`。

本轮修复 10 组问题（P0 一组、P1 六组、P2 三组）。五项门禁通过，R16–R19 四套隔离验收均通过。

## 发现与回归

定位均相对 `dsh-mobile`。K 指 `android/app/src/main/java/com/dshpocket/agent/`，C 指 `android/agent-core/src/main/kotlin/com/dshpocket/agent/core/`。同名 JVM 测试在 agent-core 的 test 源集，JS 回归位于 tests，设备测试位于 tests/acceptance。下表区分实际执行行为的测试与只核对接线的源码断言。

| 级别 | 根因与影响 | 修复位置 | 回归测试或取证 |
| --- | --- | --- | --- |
| P0 | 敏感提示与同节点值分别过滤，普通/学习截图仍可能输出原始像素；脱敏后付款语义丢失，坐标或长按可能命中被遮盖的付款控件。 | C/ScreenSensitivity.kt:99、K/OutpostAccessibilityService.kt:359、:564 和 :578 在原始节点保留付款布尔标记，对可输出字段整体遮盖。K/SomScreenshotRenderer.kt:17、K/PhoneTools.kt:710、K/PlaybookLearningPhone.kt:116 根据窗口与树复核截图，封闭未验证像素，K/PhoneOcr.kt:53 使用同组保护区域。 | JVM `sensitiveHintProtectsTheSiblingValue`；Android `R19Acceptance.assertReviewGuards`（原值、付款坐标/长按、像素、空窗口、不可靠尺寸）；Node `only a successfully rendered SoM image publishes the same screen fingerprint as phone_screen` 为接线检查。 |
| P1 | 学习和分享有独立入口；名单可能在准备文件、授权等待或副屏导航期间变化。 | K/AgentRuntime.kt:447、:1277、:2059；K/AgentWorkspaceDocuments.kt:395 在 URI 授权与拉起接收方前复查，失败撤回授权；K/PlaybookLearningPhone.kt:50 和 K/background/BackgroundDisplayController.kt:1463 在学习操作时复查。 | Android `assertReviewGuards` 实测学习启动和坐标名单拒绝；R18 实测禁用前台和换安全 App。Node `main-window changes and loss of visibility reconcile audio, and failed shares revoke explicit grants` 核对分享授权路径。 |
| P1 | 列表复用相同资源 ID 可重定位到其他行，手势回调超时后重投可能重复点击；导航后的页面会把反馈点画到错误位置。 | C/ElementRelocator.kt:56、C/TapFallbackDecision.kt:18、K/OutpostAccessibilityService.kt:426、:1223 和 K/PhoneTools.kt:529。核对窗口、标签、坐标，排除结果不确定的重投，成功后用派发前的边界上报。 | JVM `recycledResourceIdWithDifferentLabelDoesNotRelocate`、`acceptedOrUncertainGestureNeverInjectsAgain`；R16 真实工具回归，R15 萤火桥接由 R16 Node 契约检查。 |
| P1 | 接管搬运可并发执行，停止或插话可先释放在途状态；重置曾在新副屏就绪前唤醒，已完成请求还可能短暂留在 UI。主屏溢出的判断与搬运间用户也可能切换目标。 | K/AgentRuntime.kt:2402、:2441、:2547、:2624、:2840，C/VirtualDisplayTakeover.kt:49；K/AgentOverlayController.kt:537 将搬运移出 UI 线程。K/background/MainScreenSpillMonitor.kt:173 搬运前复核任务和用户事件，K/AgentModule.kt:1035 在任务中阻止打开系统授权页。 | JVM `VirtualDisplayTakeoverTest`、`MainScreenSpillPolicyTest`；Node `handoff completion owns its slot through the move and spill rechecks the live display window` 为接线检查，R17 实测见下。 |
| P1 | 静音仅比较主屏最前包，多窗口可见包或用户手动回前台可能仍被静音；还原单个包抛错会使后续包一直留在静音名单。 | K/BackgroundAudioController.kt:30、:50、:59 和 K/AgentRuntime.kt:2441，K/background/MainScreenSpillMonitor.kt:84；C/AudioMuteLedger.kt:24 逐包还原。窗口所有权不可确认或服务断开时，还原全部已登记原值；单包还原失败留待重试。 | JVM `unknownWindowsRestoreEveryRemainingMode` 核对已知、未知两类窗口，`oneFailedRestoreDoesNotStrandOtherPackages` 注入失败并重建账本；R18 使用系统 appops 验证自动静音、搬回主屏、副屏与冷启动恢复。手动切换路径另有 Node 接线断言。 |
| P1 | 最后一次回复与收件箱关闭不原子；撤回后仍可能中断批处理。准备附件、读写历史或清理异常还可能使后续排队任务失去执行机会。 | C/AgentLoop.kt:186、C/RunControl.kt:13、C/RunSteerInbox.kt:20；K/AgentRuntime.kt:800、:1314、:1418、:1512 与收件箱使用同一运行锁，队列释放移到清理异常之后。 | JVM `finalReplyRechecksInboxBeforeCommitting`、`concurrentRecallOrDrainHasOneWinner`；R19 真实流式插话与队列；Node `run setup and cleanup faults still hand the worker to the next queued run` 为源码契约，尚未在设备注入磁盘故障。 |
| P1 | 被插话打断的片段与最终历史没有复用事件日志的凭据过滤。 | C/RunStore.kt:50、K/AgentRuntime.kt:1329、:1453、:1601 统一对中断片段和存储的回答使用凭据过滤；停止交代只写工具标签、数量和步骤。 | `FileRunStoreTest` 事件凭据测试、`onlyConfirmedActionsCountAndOnlyLabelsAppear`、R19 真实流片段合成凭据与线程历史断言。 |
| P2 | 滚动反馈使用整屏固定起点，横向手势方向与实际派发相反；主副屏可能在等待回调时切换。 | K/PhoneTools.kt:609、K/OutpostAccessibilityService.kt:1010：以派发时的显示屏和轨迹上报；语义滚动取目标容器实际边界。 | Node `scroll feedback uses the successful swipe and its original display`，R18 的 `scroll_feedback` 实测 RN 接收的副屏 ID 和归一化起止点。 |
| P2 | 无标签空树会被当作目标已消失；缺少无障碍事件时等待可能整段停滞。 | C/StepWaitPolicy.kt:45、:49 对消失断言要求有可观察标签，并按 250ms 上限重读。 | JVM `silentWindowIsResampledAndEmptyLabelsCannotConfirmAbsence`，R19 实测批处理、等待中禁用与插话。 |
| P2 | 设置页期待完整配置回执，且失败时开关会提前显示成功；横屏或弹出键盘后 PiP 仍使用整屏高度布局。 | K/AgentSettingsStore.kt:164、src/components/AppAccessPanel.tsx:22、src/screens/AgentSettingsScreen.tsx:360；src/core/agentPip.ts:26、src/screens/AgentButlerScreen.tsx:1312 按聊天容器实测边界等比缩放。 | Android `assertReviewGuards` 验证 profiles；JS `repair switch stays off when saving fails and updates on a successful retry`、`rotation and keyboard resize fit a saved PiP inside the measured chat body`。 |

## 对标与审查范围

- Mika `ScreenReader`、`ConfirmDecision`、`AppAccess` 对照 Rurea 屏幕树、截图、OCR、学习和应用名单。检查入口为 phone_screen、phone_screenshot、phone_do_steps、phone_tap、phone_tap_xy、phone_gesture、phone_type、phone_scroll、phone_open、app_shortcut_open、phone_share_file。仅对观察到的跨入口差异修改代码。付款、密码、自身界面三类限制保留在执行层，安全退出和打开其他允许的应用继续可用。
- Mika `Takeover`、`MainScreenSpill`、`ShellService` 对照接管、搬回、不可搬运降级和系统选择器让位。`AccessibilityRepair`、`AudioMuteLedger`、`AndroidScreen` 对照有界重试、实际窗口与音频原值。Android 系统撤销授权后仍要求用户在原生界面确认。
- Mika `BatchRunner`、`UntilWait`、`RunInbox`、`StopSummary`、`PhoneOcr` 对照子步、撤回、最终回复、停止和截图资源生命周期。Rurea OCR 保留单工作线程及 busy 门闩；调用方可取消等待，native 识别完成后才释放 bitmap、iterator 和 Tesseract 实例。
- 核查 AgentButlerScreen、ChatComposer、AgentSettingsScreen、BackgroundDisplayScreen、AgentFloatingPip 的回执、Hook 顺序、手势与尺寸来源。保留双角等比缩放、落点光效和分级触感。

Mika 参考定位以其源码包为准。Android 端在 app/src/main/java/com/wangzan101/mika 下；公共逻辑在 core/src/main/kotlin/com/wangzan101/mika/core 下。

| 关注点 | 对照位置 | Rurea 的处理 |
| --- | --- | --- |
| 可读节点、确认与实时名单 | `cap/phone/a11y/ScreenReader.kt:32`、`action/ConfirmDecision.kt:63`、`access/AppAccess.kt:17` | 执行前复核，脱敏后保留付款拦截所需的布尔信号。 |
| 搬运、用户切屏与系统选择器 | `takeover/Takeover.kt:17`、`cap/phone/a11y/MainScreenSpill.kt:18`、`cap/phone/shell/ShellService.kt:59` | 同一时刻只处理一次搬运。搬运前复核任务归属，系统选择器留给用户。 |
| 服务绑定、静音与显示屏 | `shell/AccessibilityRepair.kt`、`cap/phone/shell/AudioMuteLedger.kt:10`、`cap/phone/a11y/AndroidScreen.kt:162` | 采用有界重试，系统撤权后须经 Android 再次确认；主屏窗口归属不明时优先恢复原音频模式。 |
| 子步骤、等待和插话 | `agent/BatchRunner.kt:61`、`uistate/UntilWait.kt:29`、`run/RunInbox.kt:9` | 等待条件定期重读可观察状态，提交最后回复前与插话收件箱同步。 |
| 停止与 OCR | `agent/StopSummary.kt:34`、`cap/phone/a11y/PhoneOcr.kt:31` | 停止交代仅引用已确认动作，OCR 与可见节点共享敏感区域。 |

## 验证方法

Gradle 在 `dsh-mobile/android` 运行，npm 在 `dsh-mobile` 运行。JVM 计数取各任务 JUnit XML；Node 计数加总各测试进程的独立结果，CI 断言单列。设备结果只计本次构建和隔离测试。

- R16 独立 release 夹具区分普通浏览、密码、付款、完全访问输入和 Rurea 自身界面。首次完全访问输入遇到 `STALE_SCREEN`，夹具增加一次重新观察后再尝试；首轮的拒绝与最终通过的输入已分别核对。
- R17 首轮接管卡已结束但仍可见，重复处理返回 `NO_PENDING_HANDOFF`，后续各轮回执被错配。修复快照后，验收以任务 ID 和工作线程结束状态等待；系统选择器留在主屏取证后，测试宿主把已有测试 Activity 切回前台，恢复 RN 计时器与上报。
- R18 首轮第一阶段完成，第二阶段没有回执。改为在主屏显式启动隔离 Activity，保存 `Status: ok` 和 `LaunchState: COLD`，并记录启动与名单读取两个时点。后续复验捕获了搬回副屏已成功但音频仍是 allow 的竞态，补上可见窗口在同一音频锁内复读和搬回后的有界复核。日志进一步记录到 Voice Access 电话权限提示在主屏时，窗口归属不可确认，Rurea 回传 SKIPPED 并保留声音。验收宿主改为确认 Rurea 主 Activity 重新取得主屏焦点，再执行常规交回；隔离 RN 入口在同一进程复用一个 Promise，整套断言要求两个阶段各启动一次。原有 Voice Access 授权持续保留。横屏预览切回主屏后，产品会在无法验证窗口时恢复声音，冷启动场景因此单独在旋转结束后经正式后台启动路径建立待恢复的账本，分别核验强停前和冷启动后的系统 app-op。
- R19 初测在异常纵横比断言发现像素容差过大。再次复测遇到本地 SSE 长连接空闲后失效，隔离模型夹具采用每次回复关闭连接。另一次设备进程在宿主 Windows 上被挂起，冷启动同一 AVD 后通过返回键关闭 Voice Access 的电话设置提示，保留原权限；随后从头验证。测试绑定原安装 APK 的 SHA-256，原始和学习用截图共用遮罩代码。

## 五项门禁

| 实际命令 | 结果 |
| --- | --- |
| `:agent-core:test --rerun` | 506/506，失败 0、错误 0、跳过 0 |
| `:adb-pairing:testDebugUnitTest --rerun` | 4/4，失败 0、错误 0、跳过 0 |
| `:app:compileDebugKotlin` | BUILD SUCCESSFUL，退出 0 |
| `npm run typecheck` | tsc 退出 0，诊断 0 |
| `npm run test:agentChain` | 164/164，失败 0、跳过 0、取消 0；另有 CI 断言 87/87 |

Gradle 三项在同一次 `gradlew.bat --offline --console=plain --max-workers=4` 调用中执行。[计数](gates.json) · [Gradle 原始日志](gradle-final.log) · [TypeScript 日志](typecheck.log) · [Agent Chain 日志](agentChain-final.log)

## 模拟器实测

| 套件 | 实测结果 | 验收证据 |
| --- | --- | --- |
| R16 | 13/13，普通内容可读；密码页、付款和自身界面写入按预期拒绝；完全访问下普通输入成功，自定义容器点击成功。 | [逐项结果](r16/result.json) |
| R17 | 11/11，同一任务 486 从主屏 0 交回副屏 14。普通溢出任务 491 搬回，系统选择器 492 留在主屏，回执为 LEAVE_FOR_USER。 | [任务与显示屏回执](r17/result.json) · [选择器截图](r17/06-chooser-left-on-main.png) |
| R18 | 16/16，同一任务 553 经副屏 36 → 主屏 0 → 原副屏。原始 PLAY_AUDIO 为 allow，后台为 ignore，接管为 allow，交回为 ignore，结束为 allow。强停前为 ignore 且账本有原值，冷启动后为 allow 且账本为空。 | [app-op、账本和窗口证据](r18/result.json) · [可见性诊断](r18/audio-visibility.log) · [早期 15/16 的逐项记录](r18/before-handback-fix.json) |
| R19 | AndroidJUnitRunner 1/1，49.866 秒，覆盖 8 组场景及审查新增保护断言。模型调用依次为 phone_screen、phone_do_steps、最终回复；被插话打断的历史片段只保留 Bearer [REDACTED]。 | [instrumentation](r19/instrumentation.log) · [调用顺序](r19/01-model-requests.json) · [OCR 结果](r19/05-ocr.json) · [对话历史](r19/07-dialogue.json) |

R18 的 RN 端在副屏 36 收到滚动轨迹，由 (0.500, 0.714) 到 (0.500, 0.286)。Voice Access 电话权限提示由测试操作者点选 Cancel。测试同时记录了主屏窗口归属缺失时的 SKIPPED 与正常主 Activity 重新取得焦点后的 OK。R16、R17、R19 按隔离入口分别构建；最后一版音频恢复改动用 R18 构建复验。各套 APK 独立留存摘要。[APK SHA-256](apk-hashes.json)

验后仅留原有 R16 夹具，测试 APK、进程、副屏和 adb reverse 均已清理；无障碍服务清单、全局开关和旋转设置与起始值一致。Cindy 已释放设备，当前任务占用为零。[验前](before.json) · [验后](after.json) · [释放回执](release.json)

## 真机前的剩余验证

未使用真机。模拟器可验证事件、坐标、系统结果与账本，无法验证 vivo、小米的线性马达手感、OEM 自定义窗口层及 ROM 禁止跨屏搬运时的实际系统表现；不支持搬运的端口有 JVM 状态机覆盖。中文模型随包加载，本次 OCR 夹具可断言英文文字与凭据遮盖，未测中文识别率。Android 服务被 OEM 限制或 appops 长期拒绝写回时，原模式保留在账本，下次绑定重试。分享中的授权回收、磁盘损坏后的释放和输入法覆盖/瞬时窗口的全部组合尚无逐一端到端故障注入。单次模拟器绿色结果不能替代以上场景。
