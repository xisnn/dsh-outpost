package com.dshpocket.agent.core

/** Shipped navigation references. The store resolves them only for installed packages. */
object AppPlaybookSeeds {
    private val entries: Map<String, AppPlaybook> by lazy {
        val books = listOf(
            seed("com.xingin.xhs", "小红书",
                "浏览生活经验笔记、图文与短视频。",
                listOf("首页切换发现频道", "顶部搜索入口可查看热门主题"),
                "推荐流会随浏览记录变化，同一主题可从搜索入口定位", "种草 探店 攻略 图文", "https://www.xiaohongshu.com/explore"),
            seed("com.tencent.mm", "微信",
                "查看通讯录、服务入口和公开文章。",
                listOf("发现页可辨认搜一搜入口", "顶部放大镜通往全局搜索"),
                "个人页面因账号而异，只记录通用入口", "通讯录 公众号 文章 搜一搜", "https://weixin.qq.com"),
            seed("tv.danmaku.bili", "哔哩哔哩",
                "浏览视频、番剧、知识专栏和分区。",
                listOf("首页切换推荐或热门", "在频道页查看内容分区"),
                "长视频与短视频流使用不同的详情布局", "视频 番剧 知识 分区", "https://www.bilibili.com/v/popular/all"),
            seed("com.zhihu.android", "知乎",
                "浏览问答、专栏和公开话题。",
                listOf("首页切换推荐或热榜", "问题详情可区分题干与回答"),
                "同名问题可能分别指向问答与文章", "问答 热榜 专栏 话题", "https://www.zhihu.com/hot"),
            seed("com.ss.android.ugc.aweme", "抖音",
                "浏览公开短视频和热门话题。",
                listOf("首页可切换推荐与同城", "顶部放大镜通向热搜"),
                "内容流常以全屏视频呈现，搜索页更便于辨认分类", "短视频 热搜 同城 话题", "https://www.douyin.com"),
            seed("com.taobao.taobao", "淘宝",
                "查看商品分类、商品详情与规格说明。",
                listOf("首页顶部可见搜索入口", "从首页分类浏览商品列表"),
                "同名商品可能对应不同店铺和规格", "商品 分类 规格 店铺", "https://www.taobao.com"),
            seed("com.jingdong.app.mall", "京东",
                "浏览品类、品牌和商品参数。",
                listOf("首页顶部可见搜索框", "分类页按品类查找商品"),
                "列表标题常省略完整型号，详情页可核对参数", "品牌 商品 参数 型号", "https://www.jd.com"),
            seed("com.sankuai.meituan", "美团",
                "查阅本地店铺、菜单及营业信息。",
                listOf("首页按美食或休闲等分类进入列表", "查看店铺详情中的地址与时段"),
                "城市切换会影响列表，先核对当前城市", "美食 店铺 营业时间 本地", "https://www.meituan.com"),
            seed("com.dianping.v1", "大众点评",
                "浏览本地商户、口碑榜单与公开评价。",
                listOf("首页从附近或美食进入商户列表", "店铺详情可查看公开评价"),
                "同名门店可能位于不同商圈，核对地址", "探店 商圈 榜单 评价", "https://www.dianping.com"),
            seed("com.autonavi.minimap", "高德地图",
                "查看地点、公交信息和路线预览。",
                listOf("地图顶部搜索框可辨认地点入口", "地点详情可查看地址与周边"),
                "同名地点需核对行政区和门牌", "地图 地点 公交 路线", "https://www.amap.com"),
            seed("com.sina.weibo", "微博",
                "浏览公开微博、热搜和话题页。",
                listOf("发现页可进入热搜", "话题页按内容类型浏览"),
                "同一事件可能有多个标签，核对话题名称", "热搜 公开动态 话题 榜单", "https://s.weibo.com/top/summary"),
            seed("com.douban.frodo", "豆瓣",
                "查阅电影、图书和音乐条目。",
                listOf("书影音页按媒介切换", "条目详情可核对年份和主创"),
                "同名条目可能有多种版本，比较年份与媒介", "电影 图书 音乐 评分", "https://www.douban.com"),
            seed("com.taobao.idlefish", "闲鱼",
                "浏览公开二手商品和商品描述。",
                listOf("首页顶部可见商品搜索", "分类页按品类缩小范围"),
                "区分个人描述与平台标签，核对型号和成色", "二手 成色 型号 分类", "https://www.goofish.com"),
            seed("com.netease.cloudmusic", "网易云音乐",
                "浏览音乐榜单、歌手与专辑信息。",
                listOf("发现页可查看榜单和歌单", "搜索入口按歌曲或歌手等类别组织"),
                "同名歌曲可能有现场版和录音室版", "音乐 榜单 歌手 专辑", "https://music.163.com/discover/toplist"),
            seed("com.alibaba.android.rimet", "钉钉",
                "辨认工作台模块和组织应用入口。",
                listOf("底栏工作台展示组织可用模块", "首页顶部可辨认搜索入口"),
                "工作台布局由组织配置，入口名称可能不同", "工作台 组织 协作 模块", "https://www.dingtalk.com"),
            seed("com.ss.android.lark", "飞书",
                "辨认工作台、日历和云文档入口。",
                listOf("底栏工作台展示可用协作模块", "顶部搜索入口按内容类型组织"),
                "各组织启用的模块不同，记录可见入口", "日历 云文档 工作台 协作", "https://www.feishu.cn"),
            seed("cn.wps.moffice_eng", "WPS Office",
                "查看本机文档和常用办公文件类型。",
                listOf("首页最近列表提供文档预览入口", "文档页可按文件类型浏览"),
                "本机与云端列表来源不同，先确认所在标签", "文档 表格 演示 PDF", "https://www.wps.cn"),
            seed("com.tencent.mobileqq", "QQ",
                "辨认联系人、频道和公开内容入口。",
                listOf("底栏联系人页区分联系人与群组", "顶部可辨认搜索入口"),
                "频道入口可能随版本变化，按可见标签确认", "联系人 群组 频道 搜索", "https://im.qq.com"),
        ).associateBy { it.packageName }
        books + ("cn.wps.moffice" to books.getValue("cn.wps.moffice_eng").copy(packageName = "cn.wps.moffice"))
    }

    fun forInstalled(app: AppCatalog.InstalledApp): AppPlaybook? = entries[app.packageName]

    private fun seed(
        packageName: String, name: String, summary: String, hints: List<String>,
        pitfall: String, keywords: String, shortcut: String,
    ): AppPlaybook {
        AppPlaybookInput.requireAllowedPackage(packageName)
        val shortcuts = AppPlaybookInput.shortcuts(listOf(shortcut))
        check(shortcuts == listOf(shortcut)) { "Invalid built-in shortcut for $packageName" }
        return AppPlaybook(
            packageName, AppPlaybookInput.appName(name), null, AppPlaybookInput.summary(summary),
            AppPlaybookInput.notes(hints), AppPlaybookInput.notes(listOf(pitfall)), shortcuts,
            pinned = false, stale = false, source = AppPlaybook.Source.BUILTIN, updatedAt = 0,
            keywords = AppPlaybookInput.keywords(keywords.split(' ')),
        )
    }
}
