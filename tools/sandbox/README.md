# Rurea 本地 Linux 扩展包

安装会校验扩展包的 SHA-256、ABI、路径和大小，并在当前应用进程的权限下运行一次固定的离线自检。通过后才能提交脚本；暂停和命令审批仍适用。升级应用或系统后，请在沙箱管理页重新自检。基础 APK 只携带原生启动器、PRoot 和加载器。

每个对话的工作区映射为来宾的 `/workspace`，产物用会话子路径登记。旧工作区文件继续使用原路径。离线模式阻止创建 IPv4 和 IPv6 socket。沙箱使用主应用的 Android UID，适用于受控脚本和可信来源的扩展包。刻意对抗路径转换的原生代码超出了这个隔离边界。

## 重建二进制

需要 Python 3、Git 和 NDK 27.1.12297006。在仓库根目录运行以下命令，第二个脚本会校验 `sources.json` 的摘要并使用 `patches` 中的补丁。源码缓存可在后续构建中离线复用。

```text
python tools/sandbox/build-runner.py <NDK目录>
python tools/sandbox/build-proot.py <NDK目录> <源码缓存目录>
```

两个 64 位 ABI 均使用独立 ELF。PRoot 以静态方式链接 talloc，运行时只接受 APK 原生库目录中的加载器。它对不支持的新路径调用返回 ENOSYS，内核已拒绝的调用不会重试。启动器默认最多运行 30 秒，新增任务额度为 32，单文件大小上限为 64 MiB。

## 导入 Alpine

Android 系统的调用限制也适用于来宾。Alpine 3.21.3 原版 minirootfs 在 Android x86_64 上会为若干旧式系统调用收到 ENOSYS。实用包在构建 x86_64 来宾 libc 时选用发行版源码已有的可移植 POSIX 实现，保留同版发行补丁。ARM64 使用发行版 libc。既有最小包可从设置页替换为匹配设备的实用包。

先核对上游发布的 minirootfs 摘要。以下命令生成扩展包 ZIP，并在标准输出给出可粘贴到管理页的清单。安装器在普通文件全部解包后恢复归档的执行位和根目录内的相对符号链接。设备节点由启动器的绑定白名单提供。

```text
python tools/sandbox/pack-rootfs.py alpine-minirootfs.tar.gz rurea-alpine.zip --abi x86_64 --version 3.21.3
```

## 构建实用包

构建机需要 Python 3.11 或更新版本，以及可执行 Linux amd64 容器的 Docker。源码、编译工具和安装包分别按两个锁文件校验 SHA-256。首次获取的输入保存在指定缓存中。容器使用已校验的 minirootfs 在离线环境中安装依赖。ZIP 的条目顺序、时间与权限记录固定。

```text
python tools/sandbox/build-practical.py --abi x86_64 --cache build/cache --output build/x86_64
python tools/sandbox/build-practical.py --abi arm64-v8a --cache build/cache --output build/arm64
```

每个输出目录包含 ZIP、供设置页读取的 manifest.json 和逐包许可证清单 licenses.json。分发到自己的 HTTPS 目录时可传入 `--base-url`，清单将包含 ZIP 的完整下载地址。本地导入时将清单粘贴到沙箱设置，选择相应 ZIP。包中包含 Python、Node、Pillow、XlsxWriter、pypdf 及中文字体。

## 会话进度与文件

已审批脚本可调用 `rurea-bridge progress '正在生成图表'` 和 `rurea-bridge artifact /workspace/report.xlsx`。每次运行独立生成密钥与 Unix socket 名。每个请求签署一次新挑战。进度文案限 160 字，每 750 毫秒可更新一次。文件登记从当前会话目录逐级打开，核查普通文件和链接数，将内容复制到 App 保管的目录，随后更新当前任务和文件库。

在 Linux 沙箱设置中点「打开沙箱终端」可以手动使用当前对话工作区。终端以离线模式运行，随可见区域同步行列。中断按钮向前台作业发送 Ctrl+C，退出、切到后台、暂停或达到执行时限后由启动器回收进程。

## 第三方声明

PRoot 5.4.0 源码按 GPL-2.0-or-later 提供。talloc 2.4.2 采用 LGPL-3.0-or-later。分发组合后的 PRoot 可执行文件时采用 GPL 第 3 版兼容条款。uthash 的版权与许可条件随源码提供。对应源代码的地址、哈希、构建入口和本地修改均位于本目录。[GPL 第 2 版](licenses/GPL-2.0.txt) · [GPL 第 3 版](licenses/GPL-3.0.txt) · [LGPL 第 3 版](licenses/LGPL-3.0.txt) · [uthash](licenses/uthash.txt)
