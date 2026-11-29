// dsh-phone/apps: the phone apps the plugin knows by name — which package is which app (her hands' know-how book
// names its places by them), and where typing could post, comment or message someone (her own time asks him first there).

/** Social apps she might install, by site and by name — nothing is installed for her; only what is on her phone counts. */
export const KNOWN_APPS = {
  labels: { 小黑盒: 'com.max.xiaoheihe', B站: 'tv.danmaku.bili', 微博: 'com.sina.weibo', 小红书: 'com.xingin.xhs', 知乎: 'com.zhihu.android', 抖音: 'com.ss.android.ugc.aweme', 酷安: 'com.coolapk.market', 贴吧: 'com.baidu.tieba', 豆瓣: 'com.douban.frodo', QQ空间: 'com.tencent.mobileqq' },
};

/** Phone apps where typing could post, comment or message someone: the social ones, QQ and WeChat. */
export const SOCIAL_PACKAGES = [...new Set([...Object.values(KNOWN_APPS.labels), 'com.tencent.mobileqq', 'com.tencent.mm'])];
