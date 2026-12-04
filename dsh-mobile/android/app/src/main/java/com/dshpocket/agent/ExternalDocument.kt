package com.dshpocket.agent

import android.content.Context
import android.net.Uri

internal fun Context.externalDocument(uri: Uri): Uri {
    require(uri.scheme == "content" && uri.userInfo == null) { "请选择外部文档提供方" }
    val authority = requireNotNull(uri.authority)
    val provider = requireNotNull(packageManager.resolveContentProvider(authority, 0)) { "文档提供方不可用" }
    require(provider.applicationInfo.uid != applicationInfo.uid) { "无法通过文件选择器打开应用私有文件" }
    return uri
}
