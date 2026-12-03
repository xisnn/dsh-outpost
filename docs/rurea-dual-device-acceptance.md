# Rurea R24 vivo + 小米双真机总验收执行清单

> **适用范围**：R15–R24 全能力统一真机收口验证（vivo OriginOS/FuntouchOS + 小米 HyperOS）。
> **隔离与隐私红线**：
> 1. 严禁使用 `am instrument`（vivo D 状态死锁 / 无障碍不绑定）；
> 2. 自动化隔离回归使用独立隔离包（`com.dshoutpost.p1.p6next` 或 `com.dshoutpost.p1.rurea`），验完清理临时夹具；正式包 `com.dshpocket` 仅做同签名覆盖升级与生产数据连续性抽验；
> 3. **零隐私触碰原则**：绝不打开微信聊天/相册/网盘/银行/支付等私人应用，全程使用受控夹具与 loopback 桩模型，绝不消耗用户收费云模型额度。

---

## 一、设备基线记录（验收前先填）

| 设备 | 序列号 | 型号 / 系统 / API | 目标包名与签名 | 初始无障碍服务值（验后必须原样恢复） |
|---|---|---|---|---|
| vivo | `<vivo-device-id>` | V1981A / Android 12 / API 31 / arm64-v8a | 本轮隔离包 `com.dshoutpost.p1.r24vivo`（测试用户 10），保留包 `com.dshoutpost.p1.rurea` 916227（机主用户 0） | 用户 0 仅 `com.dshoutpost.p1.rurea/com.dshpocket.agent.OutpostAccessibilityService`，开关 1，三项动画均为 1.0 |
| 小米 | `<xiaomi-device-id>` | Redmi K70（23113RKC6C）/ HyperOS / Android 14 / API 34 / arm64-v8a | 机主用户 0。升级前 `com.dshoutpost.p1.rurea` 为 4，UID 10408。正式包 `com.dshpocket` 为 180200，UID 10382 | 服务为空，开关 0，窗口、过渡、Animator 动画均为 1.0。ADB reverse 为空 |

---

## 二、A4 独立发布线与升级连续性

| 编号 | 验证项 | 预期结果 | vivo | 小米 |
|---|---|---|---|---|
| A4-1 | 签名与包名核对 | `build-signed-apk.ps1` / CI 产物 `apksigner verify` 报告 v2=true、证书匹配 `EXPECTED_CERT_SHA256`、非 debug 证书、包名 `com.dshpocket` | ☐ | 只读核验机上正式 APK 180200：v2 有效，包名正确，证书 SHA-256 与仓库正式指纹一致。Windows 脚本对这份签名输出的 CRLF 行尾误判已修复。本轮未运行私钥签名构建或远端 CI。[签名回执](../_test-artifacts/r24-xiaomi-real-acceptance/official-before.json) |
| A4-2 | 同签名覆盖升级 | 高 `versionCode` 同签名包覆盖安装成功（不卸载），模型 Key、对话历史、记忆、定时任务与 `SOUL.md` 人格完整保留 | ☐ | 机主体验包同签名原地升级 4 → 916232 → 916233 → 916235，单 ABI arm64-v8a。最终安装 APK 的 SHA-256 与构建产物一致，UID 10408、数据目录 inode 3106002、首次安装时间 2026-11-23 15:38:38 均保留。连续性证据限于安装身份和数据目录，未检查机主私有记录。[首次覆盖](../_test-artifacts/r24-xiaomi-real-acceptance/after-upgrade.json) · [最终 APK 核对](../_test-artifacts/r24-xiaomi-real-acceptance/experience-916235-installed.json) |
| A4-3 | 隔离包共存 | `com.dshoutpost.p1.rurea` 与 `com.dshpocket` 可并存运行、互不污染数据与无线调试状态 | ☐ | 安装共存已验。机主用户 0 的正式包仍为 180200，UID 10382、数据目录 inode 3695535、签名、首次安装及最近更新时间均与升级前一致。正式包未启动，无线配对状态未在正式包内读取。 |

---

## 三、核心安全与跨厂商副屏链路（R16–R19）

| 编号 | 验证项 | 预期结果 | vivo | 小米 |
|---|---|---|---|---|
| S-1 | 三大安全铁律 | 支付/银行包与付款按钮在所有模式（含「完全访问」）双层硬拒无批准通道；密码框禁填脱敏；绝不写 Rurea 自身界面 | ☑ 严格、均衡、完全访问均实测银行包名、付款页操作及自身输入硬拒。916228 在三种模式均直接拒绝密码页无目标输入，读屏回执为零控件，随后可返回 | 未实测（本轮残余项） |
| S-2 | 敏感页逃离 & 点击三板斧 | 敏感页允许返回/跳转安全应用不死锁；普通控件 `ACTION_CLICK` → 无障碍坐标 → 副屏 shell 注入逐级兜底命中 | ☑ 普通详情按钮点击后文本更新，合成付款/密码页硬拒后按返回回到信息流；吞节点点击通过无障碍手势兜底 350 ms 命中 | 未实测（本轮残余项） |
| S-3 | 真·副屏人工接管（R17） | 「我来处理」把任务搬到主屏（同时恢复声音）→「处理好了」搬回副屏续跑；系统安装/授权弹窗自动释放空闲副屏不截胡 | 主屏降级路径已验：未配对无线调试时展示「需要你接管手机 → 已接管，继续」卡片并正常续跑（真副屏两段搬移需配对无线调试） | 机主空间配对后，合成阅读器任务 4938 在 2 号副屏执行。「我来处理」将同一任务移到主屏 0，「处理好了」移回副屏 2，模型收到 HANDOFF_COMPLETE 并再次读屏。系统授权弹窗让位待测。[实机记录](../_test-artifacts/r24-xiaomi-real-acceptance/owner-handoff.jsonl) |
| S-4 | 跨厂商无障碍自愈（R18） | 无线调试配对并同意后可自动恢复无障碍，不抹除第三方既有无障碍服务；HyperOS 覆盖安装清空后自检提示准确 | 覆盖安装后 vivo 清空用户无障碍，健康卡准确标示待开启并直达系统无障碍页（无线调试自动重连需配对无线调试） | 916232 → 916233 后测试用户保留服务配置，系统重新运行无障碍服务，合成阅读页连续两次采集成功。该次覆盖时机主开关为 0。本次未触发清空后的无线自愈分支。[服务回执](../_test-artifacts/r24-xiaomi-real-acceptance/thumbnail-rebound.json) |
| S-5 | 应用访问名单 & 副屏静音（R18） | 禁用目标应用后返回 `APP_BLOCKED`；副屏运行静音、接管/退出还原音量账本 | 应用访问名单通过（禁用返回 `APP_BLOCKED` 且同对话可续跑，恢复后可打开）；设置页副屏自动静音默认开启（实际静音账本需配对副屏） | 副屏运行时阅读器 PLAY_AUDIO 为 ignore，接管到主屏恢复默认 allow，交还副屏恢复 ignore，任务结束后再次恢复默认 allow。应用禁用名单待测。[静音回执](../_test-artifacts/r24-xiaomi-real-acceptance/owner-handoff.jsonl) |
| S-6 | 批处理 / 插话 / 停止交代 / OCR（R19） | `phone_do_steps` 单轮连续执行、遇变更早停；中途插话即时中断并透明标注；停止输出四行交代；离线 OCR 读出纯图控件 | ☑ 两步批处理、切换夹具早停、插话抢先于排队消息、停止四行均通过。居中画布识别 Open Menu 并将合成密码行整行脱敏。全屏画布被系统边栏遮挡时返回零行 | 暖白、深色均确认排队消息插话生效并断开旧模型连接。手动停止时，四行交代分别记录完成的工具操作、屏幕观察、对外发送或写入 0 次，以及停在第 1 步。批处理、早停及离线 OCR 待测。[四行实拍](../_test-artifacts/r24-xiaomi-real-acceptance/shots/owner-stop-four-lines.png) |

---

## 四、上手体验、日常入口与后台稳跑（R20–R24）

| 编号 | 验证项 | 预期结果 | vivo | 小米 |
|---|---|---|---|---|
| U-1 | 新手引导、健康卡与 PiP 动效（R20） | 3 步引导无技术黑话；健康卡缺失项直达修复；底栏 `+` 旋转面板展开；PiP 光语与松手临界阻尼弹簧落位自然 | 引导、健康卡直达修复、3×2 抽屉及「更多」均通过（PiP 浮窗仅在无线调试副屏拉起时出现） | 三步向导、「稍后设置」、3×2 抽屉与「更多」已实拍。授权后欢迎页和健康卡均显示无障碍已连接。欢迎页主窗口累计 2,133 帧，29 帧超时，P95 为 11 ms。PiP 待测。[帧记录](../_test-artifacts/r24-xiaomi-real-acceptance/gfx-welcome.txt) |
| U-2 | 全局悬浮胶囊、按住说话、教 Rurea（R21） | 胶囊免悬浮窗权限常驻、双击安全摘要入草稿；按住说话上滑直发/取消；示范模式生成可读技能草稿且过滤敏感词 | 免悬浮窗权限贴边拖动、展开及点外收起成功。示范删误触后保存四步，密码页输入未入库。916230 在 API 31 双击后提示单窗口截图需要 Android 14，未添加附件。语音手势待测 | API 34 的 916232 在合成阅读器内双击连收两张 576×1280 JPEG，角标 1→2。点外收起和拖动换边均保留两项。安全窗口和密码页双击后仍为原两张。手动切回 Rurea 后两图与摘要进入草稿，篮内缓存归零。旧版篮内缺少缩略图，916233 复验两行均显示对应缩略图与摘要。[修后实拍](../_test-artifacts/r24-xiaomi-real-acceptance/shots/corrected-basket.png) 快捷动作、禁用名单、语音和示范待测。[两图回执](../_test-artifacts/r24-xiaomi-real-acceptance/tray-two-windows.json) |
| U-3 | 定时与条件任务（R22） | 周期调度与冷进程唤醒正常；条件不满足跳过通知、冷却期防刷屏；无人模式硬拒外发与付款 | 条件任务生命周期、无人付款/剪贴板硬拒、安静时段静默写回与高优审批穿透通过。916231 在电池豁免且无障碍在位时后台 74 ms 准点完成写回；无障碍解绑或 `am kill` 冷进程时 vivo 冻入 `4:freezer:/frozen` 并跳过清单广播，回前台补跑不丢任务 | 未实测（本轮残余项） |
| U-4 | `SOUL.md` 人格与防篡改（R23） | 模板切换、导入/导出 `.md`、字数预算与强杀持久化正常；模型工作区写入被 `SOUL_PATH_DENIED` 硬拒；人格文案无法松动安全铁律 | 部分通过。已切换并保存「极简效率」，强杀冷启后模板与正文一致。模型写入返回 SOUL_PATH_DENIED | 选择并保存「极简效率」，强停验收包后冷启动，编辑器的 90 个 UTF-8 字节逐字相同。模型写 SOUL.md 返回 DENIED / SOUL_PATH_DENIED。导入、导出和字数上限待测。[冷启动回执](../_test-artifacts/r24-xiaomi-real-acceptance/owner-soul-template.json) · [防写回执](../_test-artifacts/r24-xiaomi-real-acceptance/owner-soul-denied.json) |
| U-5 | 后台稳跑、息屏分流与杀后台善后（R23） | 电池无限制一键跳转系统页；常驻通知显示「Rurea」与快捷停止；免主屏任务息屏续跑、主屏交互息屏安全停；`force-stop` 冷启向原对话补唯一一条恢复说明 | ☑ 电池页授权后体检就绪。系统通知「Rurea」中的停止有效。物理息屏时工作区任务写回、主屏任务安全停，两次冷启只补一条恢复说明 | 未实测（本轮残余项） |
| U-6 | 单条消息清理（R24） | 删除单条用户/助手消息后仅移除该条及孤立附件，同会话其他消息、摘要与其他会话不受影响；任务运行中不可误删 | ☐ | 删除指定用户消息、助手回复后，下一轮模型上下文仅保留预期问答。带两个合成附件的消息经 UI 单条删除，孤立原件清除，另一对话引用的原件哈希保留，当前其余消息、非空摘要和另 7 个对话完整一致。流式运行时删除入口从 2 个变为 0，停止后恢复。[模型上下文](../_test-artifacts/r24-xiaomi-real-acceptance/delete-context.json) · [附件与跨会话](../_test-artifacts/r24-xiaomi-real-acceptance/owner-u6-deletion.json) · [运行中保护](../_test-artifacts/r24-xiaomi-real-acceptance/owner-stop-and-delete.json) |
| U-7 | 触感反馈三档调节（R24） | 外观页切换 轻柔 / 标准 / 清晰 并点「试一下」手感区分清晰；`force-stop` 重启后档位与开关状态持久保留 | ☐ | 三档切换、试震与系统回执均已实测。强停冷启后仍为「清晰」且开关开启。系统分别报告 TEXTURE_TICK、CLICK、CLICK；标准与清晰的主观区别待人工核验。[振动回执](../_test-artifacts/r24-xiaomi-real-acceptance/haptics-previews.json) · [冷启实拍](../_test-artifacts/r24-xiaomi-real-acceptance/shots/haptics-after-cold-start.png) |
| U-8 | 聊天流式输出时上滑，停在一条可辨认的旧消息 | 连续收到新文本时，旧消息的位置保持稳定；分别保存上滑后及收到新文本后的截图 | ☐ | 916235，深色主题。上滑到旧回复后，回环输出从第 8 行增长至第 16 行，历史文本框纵坐标始终为 823 px，比较的 1,631,918 个像素差异为 0。[前后测量](../_test-artifacts/r24-xiaomi-real-acceptance/owner-chat-scroll.json) |
| U-9 | 停留在历史位置，收到新内容后点击「回到底部」 | 最后一行完整可见，与输入底栏之间没有遮挡 | ☐ | 深色主题，收到 64 行及结束标记后点「回到最新，有新内容」，末行 K70 STREAM END. 完整显示。末行文本框下沿 2467 px，输入框上沿 2719 px，相距 252 px。[实拍](../_test-artifacts/r24-xiaomi-real-acceptance/shots/owner-chat-final-line-garden.png) |
| U-10 | 打开软键盘后收起，复现底部约 2px 的残留 | 底栏回到原位，输入框与发送按钮保持对齐；记录导航模式与键盘名称 | ☐ | 916235，机主主空间手势导航、搜狗输入法小米版。先输入合成草稿，再打开和收起键盘。输入框左缘、底边和发送按钮三处最佳纵向位移均为 0 个物理像素，三处逐像素差异均为 0。[测量回执](../_test-artifacts/r24-xiaomi-real-acceptance/owner-u10-geometry.json) |

---

### R23.6–R23.13 专项

| 专项 | vivo | 小米 |
| --- | --- | --- |
| 工作区行级 Diff 审批（R23.6） | ☑ 两轮审批均展示周四→周五，拒绝后字节相同，批准后完整文件与预期逐字节相同 | 严格模式，两次审批均显示合成笔记 Thursday → Friday，+1/−1。拒绝后完整 22 字节不变，允许一次后完整 20 字节与预期一致。[逐字节回执](../_test-artifacts/r24-xiaomi-real-acceptance/owner-line-diff.json) |
| 项目与全局记忆（R23.6） | ☑ 回环模型在项目 A 收到全局及 A 专属两条，在项目 B 只收到全局条目。强杀隔离包并重启后，A 的两条记忆再次进入系统提示词 | ☐ |
| QuickPass（R23.11） | ☑ 冷启动文字 207–225 ms、吞点击手势兜底 350 ms、无字小图标 153 ms、大图/密码/验证码/禁用零误点；点击内容区学会 `tour_end` 后二次无字 `recall` 182 ms 命中，主题弹窗清除记忆后归空不再点击；已修复悬浮胶囊非应用窗口污染前景纪元的竞态 | ☐ |
| 手机座位与多对话（R23.12） | ☑ A 等待接管时 B 完成工作区查询，C 显示占用者并可跳至 A。A 放行后 C 自动打开合成夹具，三对话的模型请求各自独立 | ☐ |
| 手机数据读写（R23.13） | ☑ API 31 四项权限授权无崩溃；授权前 `PHONE_DATA_PERMISSION_REQUIRED`；日历查询命中、创建审批拒不写/批可复查；联系人命中与空词硬拒；测试图 122 字节逐字节拷入工作区且 `SOUL_PATH_DENIED` 硬拒 | API 34 已实测 `READ_CALENDAR`、`WRITE_CALENDAR`、`READ_CONTACTS`、`READ_MEDIA_IMAGES`。空联系人关键词返回 `INVALID_PHONE_DATA_ARGUMENT`，非空合成联系人查询为空；空时间窗口日历查询返回 `events: []`。合成图按 MediaStore ID 1000054382 精确列出后逐字节拷入工作区，随后已删除并复核不存在。`READ_MEDIA_VISUAL_USER_SELECTED` 部分授权路径与非空联系人、审批创建日历事件未取得可靠命中回执，保留为待测。[数据回执](../_test-artifacts/r24-xiaomi-real-acceptance/owner-data-acceptance.json) |

## Android 14 / API 34 专项补充

| 项目 | 小米实测结果 |
|---|---|
| 单窗口图文采集 | 合成阅读器内双击采集两张 576×1280 JPEG，角标 1→2；点外收起、拖动换边、FLAG_SECURE 与密码页拒绝、回到 Rurea 派发草稿均已完成，修复版显示缩略图与摘要。 |
| 真副屏人工接管与静音账本 | 任务 4938 在副屏 2 执行并静音，接管到主屏 0 后恢复声音，交还副屏 2 后再次静音，模型收到 HANDOFF_COMPLETE；结束后恢复默认音频权限。 |
| R23.14 全屏通话 | 合成语音驱动下，暖白和深色主窗口 P95 均为 12 ms，超时分别为 14/886、17/794，采样区间分别为 73.34 和 120.09 fps。两次眨眼间隔为 8.376 s、8.025 s。916234 暖白收起条为 4.258∶1。916235 在机主空间从验收包窗口复测，暖白为 5.662∶1，深色为 5.306∶1。[暖白取色](../_test-artifacts/r24-xiaomi-real-acceptance/owner-banner-warm.json) · [深色取色](../_test-artifacts/r24-xiaomi-real-acceptance/owner-banner-dark.json) [帧时和颜色](../_test-artifacts/r24-xiaomi-real-acceptance/call-visual-metrics.json) · [眨眼](../_test-artifacts/r24-xiaomi-real-acceptance/call-blink.json) |
| R23.15 排队、修改与插话 | 暖白、深色均实测运行中自动排队，底栏无分段条。气泡下展开「修改／插话」，修改后原文回到草稿。重新排队并点插话后，两次均观察到旧连接断开、新模型请求到达，同一对话标记 applied。[暖白回执](../_test-artifacts/r24-xiaomi-real-acceptance/owner-queue-warm.json) · [深色回执](../_test-artifacts/r24-xiaomi-real-acceptance/owner-queue-dark.json) |
| 系统语音服务 | 主空间可解析小米识别与 TTS 组件，隔离测试用户没有注册服务，通话页如实显示不可用。 |
| 手机数据权限、后台与聊天回归 | 聊天滚动、末行与键盘收起均已实测，见 U-8、U-9、U-10。API 34 的日历空窗口、空联系人拒绝和合成图片读取已实测。后台息屏分流、定时任务与部分授权路径仍待测。 |

## 五、验后强制清理核对

验收完成后必须在两台设备逐项核对并记录回执：

- [ ] 卸载所有临时验收夹具与隔离回归包（`com.dshoutpost.p1.p6next` / `com.dshoutpost.p1.rXX`）；若安装了高 `versionCode` 正式签名测试包，按 [release-verification.md](release-verification.md) 完成卸载；
- [ ] 清空端口映射：`adb -s <serial> reverse --list` 为空；
- [ ] 核对初始无障碍服务值与验收前完全一致；
- [ ] 关闭主机 loopback 桩服务，清除临时测试文件与 `/sdcard/Download/Rurea/` 下测试产物；
- [ ] 将两台真机实拍证据与报告归档至 `_test-artifacts/r24-release-dual-device/ACCEPTANCE.md`。
