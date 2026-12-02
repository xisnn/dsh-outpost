# Rurea Android 独立发布线与签名验证规范（A4 / R24）

正式发布由 `.github/workflows/android.yml` 的 `v*` 标签构建执行。发布前必须通过移动端双测试链（`test:agentChain` + `test:dshChain`）、TypeScript 类型检查、Android JVM 单元测试（`:agent-core:test`、`:adb-pairing:testDebugUnitTest`）、App Kotlin 编译（`:app:compileDebugKotlin`）、版本号单调递增校验、APK 签名有效性校验，以及包名与版本校验。

正式包使用受保护的私有签名证书。证书 SHA-256 必须与仓库变量 `EXPECTED_CERT_SHA256` 一致；缺少签名材料、指纹不匹配或使用仓库内的公开 debug 证书时，发布必须硬失败，严禁静默回退 debug 签名。下载后的文件完整性通过 Release 附件 `SHA256SUMS.txt` 校验。

---

## 一、包名与构建线边界

| applicationId | 定位与用途 | 签名证书 | 是否进入 GitHub Release | 数据与升级说明 |
|---|---|---|---|---|
| `com.dshpocket` | **Rurea 正式发布包**（资产名 `rurea-vX.Y.Z.apk`） | 私有发布证书（与 `EXPECTED_CERT_SHA256` 一致） | 是（`v*` tag） | 沿用既有包名以保持覆盖升级、Android Keystore 凭据与本机对话/记忆/人格数据连续性 |
| `com.dshoutpost.p1.rurea` | **隔离体验 / 真机验证包** | 本地调试证书或独立验收签名 | 否 | 与正式包完全隔离，供开发者在真机长期体验与同签名增量复测，不污染正式包数据 |
| `com.dshoutpost.p1.p6next` / `com.dshoutpost.p1.rXX` | **自动化回归隔离包** | 调试证书 | 否 | 专用于模拟器/真机隔离回归脚本，验完必须卸载清理 |

---

## 二、发布前强制门禁清单（CI & 本地）

正式打 `vX.Y.Z` Tag 发布前，按序核对以下全部门禁：

1. **五项全量门禁全绿（0 fail / 0 skip）**：
   - `./gradlew :agent-core:test`
   - `./gradlew :adb-pairing:testDebugUnitTest`
   - `./gradlew :app:compileDebugKotlin`
   - `npm run typecheck`
   - `npm run test:agentChain`（以及 CI 中的 `test:dshChain`、`test:integration`、`test:node20`）
2. **版本号与水位线校验**：
   - 执行 `node scripts/version-code.mjs --tag vX.Y.Z`，确认推导出的 `versionCode` 严格大于 `.github/release-floor.json` 中的 `minVersionCode`。
   - 同步核对 `dsh-mobile/package.json`、`dsh-mobile/package-lock.json` 与 `dsh-outpost-desktop/package.json` 版本一致。
   - 正式发布完成后，及时将 `.github/release-floor.json` 的 `minVersionCode` 与 `publishedVersion` 抬升至刚发布的版本（只增不减）。
3. **只读签名预演**：
   - 触发 `.github/workflows/signing-verify.yml`（`permissions: contents: read`，不发 Release），确认 Secrets、keystore、v2 签名、`EXPECTED_CERT_SHA256`、`SHA256SUMS.txt` 解析链路与缺签名负向测试全绿。
4. **双真机总验收**：
   - 按 [rurea-dual-device-acceptance.md](rurea-dual-device-acceptance.md) 在 vivo 与小米双真机完成统一总验收并归档证据。

---

## 三、测试构建与真机升级

`signing-verify.yml` 是独立的签名验证工作流。它的测试包不属于正式发布包；公开仓库不上传这个工作流生成的真实签名测试 APK。需要真机测试时，在本地使用仓库根目录的 `build-signed-apk.ps1` 按相同验证步骤构建（密码仅经环境变量传入 Gradle，结束后立即清除，绝不写入日志或命令行参数）。

测试构建可能使用很高的合成 `versionCode`。Android 会阻止较低 `versionCode` 的 APK 覆盖安装，因此安装测试包后，可能无法直接升级到后续正式版。真机测试应使用独立测试设备或隔离包环境，完成后卸载测试包；卸载会清除该应用的数据和授权，需要重新配对。不要在保留生产数据的设备上随意安装高版本号测试包。

正式版之间的覆盖升级必须同时满足：包名相同（`com.dshpocket`）、签名证书相同、`versionCode` 递增。发布前应验证已有模型凭据、对话记录、记忆、定时任务与 `SOUL.md` 人格能在覆盖安装后完整保留。自动化测试通过不等于真机验收完成；具体版本的验收结果以该版本发布说明及验收归档为准。

---

## 四、区分两种签名错误

- **系统安装器**拒绝不同证书的覆盖安装，可能报告 `INSTALL_FAILED_UPDATE_INCOMPATIBLE`。这是 Android 安装阶段的校验。
- **应用内更新器**的 `SignatureMismatchError` 是应用下载更新时发现证书身份不匹配。它会在请求系统安装前阻止更新。

两者的触发阶段不同，不能混为一谈。发布验证需要分别覆盖应用内更新检查和系统安装器的升级行为，不能用其中一项成功代替另一项。
