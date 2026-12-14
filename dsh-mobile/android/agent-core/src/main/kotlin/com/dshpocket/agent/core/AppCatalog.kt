package com.dshpocket.agent.core

import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import java.text.Normalizer
import java.util.Locale

/** Offline capabilities. Installation and display names always come from the device. */
object AppCatalog {
    const val DEFAULT_LIMIT = 24

    enum class Source(val wire: String) {
        BUILTIN("builtin"), LEARNED("learned"), USER("user"),
    }

    data class InstalledApp(val packageName: String, val label: String, val appVersion: String? = null)

    data class Entry(
        val packageName: String,
        val label: String,
        val category: String,
        val summary: String,
        val keywords: List<String>,
        val source: Source,
        val paymentRestricted: Boolean = false,
        val updatedAt: Long = 0,
    )

    data class Match(
        val packageName: String,
        val label: String,
        val category: String,
        val summary: String,
        val keywords: List<String>,
        val source: Source?,
        val paymentRestricted: Boolean,
        val updatedAt: Long,
        val hasPlaybook: Boolean,
    ) {
        fun toJson() = buildJsonObject {
            put("packageName", packageName)
            put("label", label)
            put("category", category)
            put("summary", summary)
            put("keywords", JsonArray(keywords.map(::JsonPrimitive)))
            put("source", source?.let { JsonPrimitive(it.wire) } ?: JsonNull)
            put("paymentRestricted", paymentRestricted)
            put("updatedAt", updatedAt)
            put("hasPlaybook", hasPlaybook)
            if (!paymentRestricted) {
                val shortcuts = AppShortcutPolicy.templateHints(packageName)
                if (shortcuts.isNotEmpty()) put("shortcutIds", JsonArray(shortcuts.map(::JsonPrimitive)))
            }
        }
    }

    private enum class Category(val label: String, val terms: String) {
        SOCIAL("社交沟通", "社交 沟通 聊天 通讯 messaging chat social"),
        SHOPPING("电商比价", "电商 比价 购物 shop shopping price compare"),
        LIFE("外卖与本地生活", "外卖 本地生活 餐厅 美食 food delivery local restaurant"),
        TRAVEL("出行与地图", "出行 旅行 travel transit"),
        CONTENT("内容攻略", "内容 攻略 资讯 guide reviews content"),
        OFFICE("办公效率", "办公 效率 office productivity work"),
        MEDIA("影音阅读", "影音 阅读 media entertainment"),
        UTILITY("系统实用", "系统 实用 工具 utilities system"),
        FINANCE("支付与银行", "银行 金融 finance bank"),
    }

    // Columns: package | common name and aliases (in keywords) | capability | search terms.
    private fun entries(category: Category, rows: String): List<Entry> = rows.trimIndent().lines().map { row ->
        val (pkg, label, summary, keywords) = row.split('|')
        Entry(pkg, label, category.label, summary, keywords.split(' '), Source.BUILTIN, category == Category.FINANCE)
    }

    val builtinEntries = (
        entries(Category.SOCIAL, """
            com.tencent.mm|微信|浏览公众号文章和聊天，查找联系人及小程序|WeChat 公众号 小程序 朋友 通讯录 群聊
            com.tencent.mobileqq|QQ|查找好友、群聊和群文件|QQ 好友 群聊 群文件
            com.alibaba.android.rimet|钉钉|查看工作群、日程和文档|DingTalk 钉钉 日程 群聊 协作
            com.ss.android.lark|飞书|查找团队消息、云文档及会议|Feishu 飞书 云文档 会议 协作
            com.tencent.wework|企业微信|查找工作联系人、消息和企业通讯录|WeCom 企业微信 工作 协作
            org.telegram.messenger|Telegram|浏览消息、群组及频道|Telegram channels groups
            com.whatsapp|WhatsApp|查找联系人和消息|WhatsApp contacts groups
            org.thoughtcrime.securesms|Signal|查找联系人及安全消息|Signal private messaging
            com.discord|Discord|查看社区服务器与频道|Discord servers channels community
            com.tencent.wemeet.app|腾讯会议|查找会议及日程|TencentMeeting 腾讯会议 视频会议
            us.zoom.videomeetings|Zoom|查看会议安排|Zoom meetings video
            com.Slack|Slack|查找工作区频道及消息|Slack channels workspace
        """) + entries(Category.SHOPPING, """
            com.taobao.taobao|淘宝|搜索商品、比较报价和浏览评价|Taobao 淘宝 天猫 商品 报价 评价
            com.tmall.wireless|天猫|浏览品牌店铺、商品规格和评价|Tmall 天猫 品牌 店铺 商品
            com.jingdong.app.mall|京东|查商品参数、价格和物流|JD 京东 商品 价格 物流 数码
            com.xunmeng.pinduoduo|拼多多|搜索商品并比较价格和评价|Pinduoduo PDD 拼多多 商品 价格
            com.taobao.idlefish|闲鱼|查找二手商品、标价及卖家信息|Xianyu 闲鱼 二手 回收
            com.hupu.shizhi|得物|查询球鞋服饰款式、鉴别信息和价格|Dewu Poizon 球鞋 潮牌 鉴别
            com.smzdm.client.android|什么值得买|查询优惠线索及购物经验|SMZDM 优惠 折扣 历史价格
            com.amazon.mShop.android.shopping|Amazon|浏览商品、评价及规格|Amazon products reviews
            com.ebay.mobile|eBay|搜索商品及二手市场报价|eBay auction used prices
            com.alibaba.aliexpresshd|AliExpress|搜索跨境商品及评价|AliExpress 跨境 products
            com.einnovation.temu|Temu|搜索商品及查看价格和规格|Temu products price
        """) + entries(Category.LIFE, """
            com.sankuai.meituan|美团|查看附近餐厅、外卖及门店信息|Meituan 美团 附近 团购 门店
            com.sankuai.meituan.takeoutnew|美团外卖|浏览配送餐厅、菜单和预计送达时间|Meituan 外卖 送餐 菜单
            me.ele|饿了么|比较外卖店铺、菜单和配送时间|Eleme 饿了么 外卖 配送 菜单
            com.dianping.v1|大众点评|查找门店地址、榜单和用户评价|Dianping 大众点评 餐厅 评价 榜单
            com.wudaokou.hippo|盒马|浏览生鲜商品、门店和配送范围|Hema 盒马 生鲜 超市 买菜
            com.dd.doordash|DoorDash|查找餐厅、菜单和配送范围|DoorDash menu takeout
            com.ubercab.eats|Uber Eats|查找外卖餐厅、菜单和配送选项|Uber Eats takeaway menus
        """) + entries(Category.TRAVEL, """
            com.autonavi.minimap|高德地图|查找地点并比较驾车、公交、步行路线|Amap 高德 地图 导航 路况 公交 maps navigation
            com.baidu.BaiduMap|百度地图|查找地址、公交路线和周边地点|BaiduMaps 百度地图 地图 导航 公交 maps
            com.tencent.map|腾讯地图|查找地点及驾车、公交和步行路线|TencentMaps 腾讯地图 导航 公交 maps
            com.google.android.apps.maps|Google 地图|查询地点、评价、公交和导航路线|Google Maps 地图 navigation directions
            com.waze|Waze|查看适合驾车的路线和路况|Waze traffic driving navigation
            com.sdu.didi.psnger|滴滴出行|查看打车路线、预计时间和车型|Didi 滴滴 打车 网约车 ride taxi
            com.ubercab|Uber|查看附近车型、路线和预估时间|Uber ride taxi 打车
            com.MobileTicket|铁路12306|查高铁和火车时刻、车次及余票|12306 高铁 火车 铁路 车次 余票 train rail timetable
            ctrip.android.view|携程旅行|查询航班、火车、酒店及旅游信息|Ctrip Trip 携程 高铁 航班 酒店 机票 hotel flight train
            com.taobao.trip|飞猪旅行|搜索航班、酒店和景点信息|Fliggy 飞猪 机票 航班 酒店 景点 flight hotel
            com.Qunar|去哪儿旅行|比较机票、火车车次及酒店信息|Qunar 去哪儿 机票 酒店 高铁 flight hotel
            com.tongcheng.android|同程旅行|查火车票、机票、酒店和景区信息|Tongcheng 同程 火车 高铁 酒店
            com.umetrip.android.msky.app|航旅纵横|查询航班动态、航站楼和值机提示|Umetrip 航旅纵横 航班 延误 值机 flight status
            com.booking|Booking.com|比较住宿地点、设施和评价|Booking hotels lodging accommodation 酒店
            net.skyscanner.android.main|Skyscanner|比较航班时间、线路及价格|Skyscanner 天巡 flights 航班 机票
            com.airbnb.android|Airbnb|查看民宿地址范围、设施和评价|Airbnb 民宿 lodging vacation rentals
        """) + entries(Category.CONTENT, """
            com.xingin.xhs|小红书|查找生活经验、旅游攻略和商品体验|Xiaohongshu REDnote 小红书 攻略 种草 经验
            com.ss.android.ugc.aweme|抖音|搜索短视频、店铺和生活攻略|Douyin 抖音 短视频 同城 攻略
            com.zhiliaoapp.musically|TikTok|搜索短视频及创作者经验|TikTok video creators trends
            com.zhihu.android|知乎|搜索问题、经验分享与专业讨论|Zhihu 知乎 问答 经验 Q&A
            com.sina.weibo|微博|查看热搜、实时动态和公开讨论|Weibo 微博 热搜 新闻 动态
            com.ss.android.article.news|今日头条|查看新闻和主题资讯|Toutiao 头条 新闻 资讯
            com.baidu.searchbox|百度|搜索网页、百科和本地资讯|Baidu 百度 搜索 百科 web search
            com.mafengwo.application|马蜂窝|查找景点游记、攻略和旅行路线|Mafengwo 马蜂窝 旅游 游记 攻略
            com.reddit.frontpage|Reddit|搜索社区经验、主题讨论和攻略|Reddit forums community advice
        """) + entries(Category.OFFICE, """
            cn.wps.moffice_eng|WPS Office|浏览及编辑 Word、表格、演示和 PDF|WPS 文档 表格 演示 Office PDF Word Excel
            com.microsoft.office.officehubrow|Microsoft 365|浏览 Office 文档、表格和演示|Microsoft Word Excel PowerPoint 365 文档
            com.microsoft.office.word|Word|浏览及编辑文本、合同和报告|Word docx 文档 报告
            com.microsoft.office.excel|Excel|浏览及编辑工作表和数据|Excel xlsx spreadsheet 表格
            com.microsoft.office.powerpoint|PowerPoint|浏览及编辑演示文稿|PowerPoint pptx slides 幻灯片
            com.google.android.apps.docs|Google Drive|查找和浏览云端文件|Drive documents storage 云盘
            com.google.android.apps.docs.editors.docs|Google 文档|查找与编辑在线文档|Google Docs text document 文档
            com.google.android.apps.docs.editors.sheets|Google 表格|查找与编辑在线表格|Google Sheets spreadsheets 表格
            com.adobe.reader|Acrobat Reader|阅读、搜索与批注 PDF|Adobe Acrobat PDF 阅读 批注
            com.tencent.docs|腾讯文档|查找在线文档、表格和协作记录|TencentDocs 腾讯文档 表格 协作
            notion.id|Notion|检索笔记、项目页面和知识库|Notion notes wiki 知识库 笔记
            com.youdao.note|有道云笔记|查找及整理笔记|Youdao 有道 笔记 notes
            com.yinxiang|印象笔记|查找已保存笔记和剪藏网页|印象笔记 notes
            com.microsoft.office.onenote|OneNote|查找笔记本、分区及页面|OneNote 笔记 notes
            com.baidu.netdisk|百度网盘|查找云盘中的文件和共享目录|BaiduNetdisk 百度网盘 云盘 文件
        """) + entries(Category.MEDIA, """
            tv.danmaku.bili|哔哩哔哩|查找公开视频、教程和番剧|Bilibili B站 哔哩哔哩 视频 弹幕 教程 番剧
            com.google.android.youtube|YouTube|查找视频、教程及频道|YouTube video tutorials channel
            com.tencent.qqlive|腾讯视频|查找剧集、综艺和纪录片|TencentVideo 腾讯视频 电视剧 综艺
            com.qiyi.video|爱奇艺|查找电影、剧集和综艺|iQIYI 爱奇艺 电影 电视剧
            com.youku.phone|优酷|查询电影、剧集及综艺节目|Youku 优酷 电影 综艺
            com.hunantv.imgo.activity|芒果TV|查找综艺节目及影视剧|MangoTV 芒果 综艺
            com.netflix.mediaclient|Netflix|浏览电影、剧集和纪录片|Netflix movies series documentary
            com.spotify.music|Spotify|查找音乐、播客和播放列表|Spotify music podcast 播客 音乐
            com.netease.cloudmusic|网易云音乐|查找歌曲、专辑和歌单|NetEaseMusic 网易云 音乐 歌单
            com.tencent.qqmusic|QQ音乐|查找歌曲、歌手和专辑|QQMusic QQ音乐 歌曲 音乐
            com.kugou.android|酷狗音乐|检索歌曲、歌手和歌单|Kugou 酷狗 音乐 歌单
            com.tencent.weread|微信读书|浏览书架、电子书和公开书评|WeRead 微信读书 电子书 读书
            com.ximalaya.ting.android|喜马拉雅|查找播客、有声书和音频节目|Ximalaya 喜马拉雅 播客 有声书
            com.duokan.reader|多看阅读|查找书架、电子书和阅读进度|Duokan 多看 电子书 阅读
            com.amazon.kindle|Kindle|查找电子书和个人书库|Kindle ebooks books 电子书
        """) + entries(Category.UTILITY, """
            com.android.chrome|Chrome|浏览网页和查询公开信息|Chrome Google 浏览器 browser web
            org.mozilla.firefox|Firefox|浏览网页和管理标签页|Firefox 浏览器 browser web
            com.microsoft.emmx|Microsoft Edge|浏览网页和查找收藏内容|Edge 浏览器 browser web
            com.tencent.mtt|QQ浏览器|浏览网页和查看本地文件|QQBrowser QQ浏览器 browser 文件
            com.android.deskclock|系统时钟|查看闹钟、世界时间、计时器和秒表|Clock alarm timer 闹钟 时钟 计时
            com.google.android.deskclock|Google 时钟|查看闹钟、世界时间和计时工具|Google Clock alarm timer 闹钟
            com.android.calendar|系统日历|查阅日期与日程|Calendar schedule 日历 日程
            com.google.android.calendar|Google 日历|查阅日程和活动|Google Calendar events 日历
            com.samsung.android.calendar|三星日历|查阅日期、日程和活动|Samsung Calendar 日历 日程
            com.miui.notes|小米便签|浏览本机笔记、备忘录及清单|Xiaomi Notes 便签 笔记 备忘录
            com.huawei.notepad|华为备忘录|查看备忘录和待办事项|Huawei Notepad 备忘录 便签 笔记
            com.samsung.android.app.notes|三星笔记|查找本机笔记和手写内容|Samsung Notes 备忘录 便签
            com.google.android.keep|Google Keep|查阅个人笔记和清单|Google Keep notes 便签 备忘录
            com.android.documentsui|系统文件|浏览本机文件和下载目录|Files 文件 下载 downloads
            com.google.android.apps.nbu.files|Files by Google|查找本机文件及下载项目|Google Files 文件 下载 downloads
            com.android.settings|系统设置|查找系统设置入口和设备信息|Settings 设置 设备 Wi-Fi Bluetooth
            com.google.android.apps.translate|Google 翻译|查词和翻译文字|Google Translate 翻译 词典 dictionary
            com.youdao.dict|网易有道词典|查询词语、翻译和例句|Youdao dictionary 词典 翻译
        """) + entries(Category.FINANCE, """
            com.eg.android.AlipayGphone|支付宝|支付与金融服务，受支付硬禁限制|Alipay 支付宝
            com.unionpay|云闪付|银行卡服务，受支付硬禁限制|UnionPay 云闪付
            com.google.android.apps.walletnfcrel|Google Wallet|数字钱包，受支付硬禁限制|Google Wallet 钱包
            com.google.android.apps.nbu.paisa.user|Google Pay|支付应用，受支付硬禁限制|Google Pay
            com.paypal.android.p2pmobile|PayPal|支付应用，受支付硬禁限制|PayPal
            com.icbc|中国工商银行|银行应用，受支付硬禁限制|ICBC 工行
            com.ccb.longzhifu|中国建设银行|银行应用，受支付硬禁限制|CCB 建行
            com.chinamworld.main|中国建设银行|银行应用，受支付硬禁限制|CCB 建行
            com.android.bankabc|中国农业银行|银行应用，受支付硬禁限制|ABC 农行
            com.chinamworld.bocmbci|中国银行|银行应用，受支付硬禁限制|BOC 中行
            com.boc.bocsoft.mobile.bocmobile|中国银行|银行应用，受手册限制|BOC 中行
            cmb.pb|招商银行|银行应用，受支付硬禁限制|CMB 招行
            com.pingan.paces.ccms|平安口袋银行|银行应用，受支付硬禁限制|PingAn 平安银行
            com.bankcomm.Bankcomm|交通银行|银行应用，受支付硬禁限制|BOCOM 交行
            com.psbc.mobilebank|中国邮政储蓄银行|银行应用，受手册限制|PSBC 邮储银行
            com.venmo|Venmo|支付应用，受手册限制|Venmo
            com.squareup.cash|Cash App|支付应用，受手册限制|CashApp
        """)
    ).associateBy { it.packageName }

    private val categoryTerms = Category.entries.associate { it.label to it.terms.split(' ') }
    private val paymentEntries = builtinEntries.values.filter { it.paymentRestricted }
    private val queryTerms = Regex("[\\p{L}\\p{N}._+-]+")
    private val hanTerm = Regex("\\p{sc=Han}{2,}")

    fun isPaymentRestricted(packageName: String): Boolean =
        ActionSafetyPolicy.isPaymentPackage(packageName) || paymentEntries.any { entry ->
            packageName.equals(entry.packageName, ignoreCase = true) ||
                packageName.startsWith("${entry.packageName}.", ignoreCase = true)
        }

    fun searchCatalog(
        query: String?,
        installedApps: List<InstalledApp>,
        customEntries: Map<String, Entry>,
        playbooks: Map<String, AppPlaybook>,
        limit: Int = DEFAULT_LIMIT,
    ): List<Match> {
        val normalizedQuery = normalize(query.orEmpty().take(240)).trim()
        val tokens = queryTerms.findAll(normalizedQuery).map { it.value }.distinct().take(16).toList()
        if (limit <= 0 || (normalizedQuery.isNotEmpty() && tokens.isEmpty())) return emptyList()
        return installedApps.distinctBy { it.packageName }.mapNotNull { app ->
            val builtin = builtinEntries[app.packageName]
            val custom = customEntries[app.packageName]
            val book = playbooks[app.packageName]
            val keywords = (custom?.keywords.orEmpty() + book?.keywords.orEmpty() + builtin?.keywords.orEmpty()).distinct()
            val category = custom?.category?.takeIf { it.isNotEmpty() } ?: builtin?.category.orEmpty()
            val summary = custom?.summary?.ifBlank { null } ?: book?.summary?.ifBlank { null } ?: builtin?.summary.orEmpty()
            val score = tokens.sumOf { token ->
                maxOf(
                    matchScore(token, app.label, 12), matchScore(token, app.packageName, 10),
                    matchScore(token, builtin?.label.orEmpty(), 12), matchScore(token, custom?.label.orEmpty(), 12),
                    keywords.maxOfOrNull { matchScore(token, it, 7) } ?: 0,
                    categoryTerms[category].orEmpty().maxOfOrNull { matchScore(token, it, 5) } ?: 0,
                    matchScore(token, category, 5),
                ) + matchScore(token, summary, 3)
            }
            if (tokens.isNotEmpty() && score == 0) return@mapNotNull null
            val restricted = isPaymentRestricted(app.packageName) || custom?.paymentRestricted == true
            val source = custom?.source ?: book?.let {
                when (it.source) {
                    AppPlaybook.Source.BUILTIN -> Source.BUILTIN
                    AppPlaybook.Source.USER -> Source.USER
                    AppPlaybook.Source.AUTO -> Source.LEARNED
                }
            } ?: builtin?.source
            score to Match(
                app.packageName, app.label.ifBlank { builtin?.label ?: app.packageName },
                category, summary.ifBlank { "未建档" }, keywords, source, restricted,
                maxOf(custom?.updatedAt ?: 0, book?.updatedAt ?: 0), book != null && !restricted,
            )
        }.sortedWith(compareByDescending<Pair<Int, Match>> { it.first }
            .thenBy { normalize(it.second.label) }.thenBy { it.second.packageName })
            .take(limit).map { it.second }
    }

    private fun normalize(text: String): String = Normalizer.normalize(text, Normalizer.Form.NFKC).lowercase(Locale.ROOT)

    private fun matchScore(token: String, field: String, weight: Int): Int {
        val value = normalize(field)
        return when {
            token == value -> weight * 3
            token.length >= 2 && token in value -> weight * 2
            hanTerm.matches(value) && value in token -> weight
            else -> 0
        }
    }
}
