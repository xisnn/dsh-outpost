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

Android 系统的调用限制也适用于来宾。在 API 36 的 x86_64 模拟器上，Alpine 3.21.3 可用 awk 处理数据并写出文件。需要 fork、dup2 的复合命令以及 BusyBox cp 的部分文件状态查询会收到 ENOSYS。同一环境中，启动器与来宾程序均保留系统的拒绝结果。

先核对上游发布的 minirootfs 摘要。以下命令生成扩展包 ZIP，并在标准输出给出可粘贴到管理页的清单。安装器在普通文件全部解包后恢复归档的执行位和根目录内的相对符号链接。设备节点由启动器的绑定白名单提供。

```text
python tools/sandbox/pack-rootfs.py alpine-minirootfs.tar.gz rurea-alpine.zip --abi x86_64 --version 3.21.3
```

## 第三方声明

PRoot 5.4.0 源码按 GPL-2.0-or-later 提供。talloc 2.4.2 采用 LGPL-3.0-or-later。分发组合后的 PRoot 可执行文件时采用 GPL 第 3 版兼容条款。uthash 的版权与许可条件随源码提供。对应源代码的地址、哈希、构建入口和本地修改均位于本目录。[GPL 第 2 版](licenses/GPL-2.0.txt) · [GPL 第 3 版](licenses/GPL-3.0.txt) · [LGPL 第 3 版](licenses/LGPL-3.0.txt) · [uthash](licenses/uthash.txt)
