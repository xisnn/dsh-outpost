# 安全说明

## 凭据与隐私保护

Rurea 是独立端侧 Android AI 助手，模型服务商的 API Key、语音服务密钥、对话与记忆数据均保存在用户自己的设备本地。请妥善保管敏感凭据：

- 不要把 API Key、MCP 节点配对令牌、私人对话或包含这些信息的截图发到公开 Issue、群聊或提交进仓库
- 使用可选的电脑 MCP 节点（`rurea-mcp-node` / `start-rurea-mcp-node.ps1`）时，建议在可信局域网或 USB `adb reverse` 下运行，并按需开启 `--read-only` 模式，仅暴露指定工作区目录

## 设备控屏与自动化边界

Rurea 在「设置 → 安全与审批」提供严格模式、均衡模式与完全访问三档自动化控制：

- 所有模式均硬性禁止真实付款、操作银行应用、填写密码框以及通过控屏改写 Rurea 自身界面
- 在可信网络上使用无线调试配对功能，使用完毕后及时关闭不必要的调试开关

## 签名与升级验证

正式版 APK（`com.dshpocket`）使用受保护的私有发布证书签名，并在发布页附带 `SHA256SUMS.txt` 与证书指纹，详见 [docs/release-verification.md](docs/release-verification.md)。

## 报告漏洞

如果你发现了安全问题，请**不要**开公开 Issue，直接通过 GitHub 的
[私密漏洞报告](../../security/advisories/new) 功能联系维护者。

> 早期 DSH Outpost（`v0.18.3`）远程服务端脚本与安全说明已只读归档至 [xisnn/dsh-outpost-archive](https://github.com/xisnn/dsh-outpost-archive)。
