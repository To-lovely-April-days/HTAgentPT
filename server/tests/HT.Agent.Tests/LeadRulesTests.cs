using HT.Agent.Application.Logic;
using Xunit;

namespace HT.Agent.Tests;

/// <summary>商机线索的纯逻辑：关键词、网站分类、同一条公告怎么认、日期、模型回话怎么读。</summary>
public class LeadRulesTests
{
    [Fact]
    public void 关键词怎么拆()
    {
        Assert.Equal(new[] { "反应釜", "高压釜", "加氢装置" }, LeadRules.Keywords("反应釜，高压釜、 加氢装置 ,反应釜,釜"));
        Assert.Contains("反应釜", LeadRules.Keywords(""));
        Assert.Contains("反应釜", LeadRules.Keywords("  ，, "));
        Assert.Equal(LeadRules.MaxKeywords, LeadRules.Keywords(string.Join(",", Enumerable.Range(1, 30).Select(i => $"关键词{i}"))).Count);
        Assert.Equal(2 * LeadRules.Kinds.Length, LeadRules.Queries(new[] { "反应釜", "高压釜" }).Count());
    }

    [Theory]
    [InlineData("sthj.dongying.gov.cn", "official", false)]
    [InlineData("www.njtech.edu.cn", "official", false)]
    [InlineData("www.okcis.cn", "aggregator", false)]
    [InlineData("gs.bidcenter.com.cn", "aggregator", false)]
    [InlineData("www.gsei.com.cn", "other", false)]
    [InlineData("www.1688.com", "other", true)]
    [InlineData("www.51sole.com", "other", true)]
    [InlineData("ai.so.com", "other", true)]
    public void 网站分得对(string host, string kind, bool noise)
    {
        Assert.Equal(kind, LeadRules.SiteKind(host));
        Assert.Equal(noise, LeadRules.IsNoise(host));
    }

    [Fact]
    public void 同一条公告认得出来()
    {
        // 同一条在两个转载站上：结尾的网站名不一样
        Assert.Equal(LeadRules.TitleKey("白银有色集团股份有限公司供应链分公司-黄金公司高压釜采购项目招标公告"),
            LeadRules.TitleKey("白银有色集团股份有限公司供应链分公司-黄金公司高压釜采购项目招标公告 - 剑鱼标讯"));
        Assert.NotEqual(LeadRules.TitleKey("湘核新材2026年反应釜采购(第二次)采购公告"), LeadRules.TitleKey("石英砂项目双锥反应釜采购项目[三次]采购公告"));
        // 同一个地址，写法不同
        Assert.Equal(LeadRules.IdOf("https://www.okcis.cn/a/1.html"), LeadRules.IdOf("http://okcis.cn/a/1.html#top"));
        Assert.NotEqual(LeadRules.IdOf("https://www.okcis.cn/a/1.html"), LeadRules.IdOf("https://www.okcis.cn/a/2.html"));
    }

    [Fact]
    public void 日期()
    {
        Assert.Equal("2026-12-03", LeadRules.FindDate("2026年12月3日 - 招标采购导航网招标公告公示栏目"));
        Assert.Equal("2026-12-09", LeadRules.FindDate("公示期为 2026-12-09 至 2026-12-22"));
        Assert.Equal("", LeadRules.FindDate("7天前 - 为保证此次审查工作的严肃性"));
        Assert.Equal("", LeadRules.FindDate("2026年13月40日"));
        var today = new DateOnly(2026, 12, 30);
        Assert.True(LeadRules.TooOld("2024-10-12", today));
        Assert.False(LeadRules.TooOld("2026-12-01", today));
        Assert.False(LeadRules.TooOld("", today));
    }

    private static readonly DateOnly Today = new(2026, 12, 30);

    [Theory]
    // 政府网站常见的几种地址
    [InlineData("http://www.zhangzhou.gov.cn/cms/html/zzsrmzf/2016-03-21/1234567.html", "2016-03-21")]
    [InlineData("https://sthjj.dongying.gov.cn/art/2026/12/3/art_1234_567890.html", "2026-12-03")]
    [InlineData("https://www.mee.gov.cn/xxgk/gs/201603/t20160321_333333.html", "2016-03-21")]
    [InlineData("https://www.njtech.edu.cn/2026/1205/c1234a56789/page.htm", "2026-12-05")]
    [InlineData("http://www.xinhuanet.com/2019-07/08/c_1124722933.htm", "2019-07-08")]
    [InlineData("https://ggzy.example.gov.cn/jyxx/20261211/abcd.html", "2026-12-11")]
    // 没有日期的、不像日期的、问号后面的、还没到的日子，都不认
    [InlineData("https://www.okcis.cn/a/1.html", "")]
    [InlineData("https://www.gd.gov.cn/content/post_4123456.html", "")]
    [InlineData("https://gs.bidcenter.com.cn/news-312345678-1.html", "")]
    [InlineData("https://x.gov.cn/info/1042/20261340.htm", "")]
    [InlineData("https://x.gov.cn/view.html?v=20160321", "")]
    [InlineData("https://x.gov.cn/2027/0301/a.html", "")]
    [InlineData("不是网址", "")]
    public void 网址里的日期(string url, string date) => Assert.Equal(date, LeadRules.UrlDate(url, Today));

    [Fact]
    public void 标题和摘要里的日期()
    {
        // 摘要开头是搜索引擎标的网页时间
        Assert.Equal("2026-12-03", LeadRules.TextDate("反应釜采购公告", "2026年12月3日 - 开标时间2026年12月25日", "", Today));
        Assert.Equal("2026-12-23", LeadRules.TextDate("反应釜采购公告", "7天前 - 为保证此次审查工作的严肃性", "", Today));
        Assert.Equal("2026-12-29", LeadRules.TextDate("反应釜采购公告", "昨天 - 现对项目进行公示", "", Today));
        Assert.Equal("2026-12-30", LeadRules.TextDate("反应釜采购公告", "3小时前 - 现对项目进行公示", "", Today));
        Assert.Equal("2016-12-30", LeadRules.TextDate("反应釜采购公告", "10年前 - 现对项目进行公示", "", Today));
        // 正文里的「三天前」不是网页的时间
        Assert.Equal("", LeadRules.TextDate("反应釜采购公告", "该公司 3天前 发布了公告", "", Today));
        // 模型给的日期：摘要里真有才认；它自己编的不认
        Assert.Equal("2026-12-09", LeadRules.TextDate("环评公示", "公示期为 2026-12-09 至 2026-12-22", "2026-12-09", Today));
        Assert.Equal("", LeadRules.TextDate("环评公示", "现对项目环境影响评价信息进行二次公示", "2026-12-29", Today));
        Assert.Equal("2016-03-21", LeadRules.TextDate("环评公示", "漳州市环保局 2016年3月21日", "2026-12-29", Today));
        // 只有以后的日期（截止日期）不算公告日期；有几个就取不晚于今天的最新一个
        Assert.Equal("", LeadRules.TextDate("招标公告", "投标截止时间为2027年1月15日", "", Today));
        Assert.Equal("2026-12-10", LeadRules.TextDate("招标公告", "根据2019年1月1日施行的办法，现于2026年12月10日公告，截止2027年1月15日", "", Today));
    }

    [Fact]
    public void 标题里的年份()
    {
        Assert.Equal(2019, LeadRules.TitleYear("某某大学2019年度实验设备采购项目招标公告"));
        Assert.Equal(2024, LeadRules.TitleYear("2023-2024年反应釜框架协议采购"));
        Assert.Equal(0, LeadRules.TitleYear("漳州常山美德化工有限公司年产高碘酸钠20吨、感光胶100吨、光敏剂2吨项目环境影响评价信息二次公示"));
        Assert.Equal(0, LeadRules.TitleYear("2000年产量的统计"));       // 「2000年产…」不当年份
        Assert.Equal(0, LeadRules.TitleYear("年产2000吨聚合装置环评公示"));
    }

    [Fact]
    public void 不打开原文先认一遍()
    {
        // 用户发来的那一条：网址里没日期、摘要里没日期、模型也没给 → 没认出来（By 是空的，交给 LeadService 去打开原文）
        var g = LeadRules.GuessDate("https://www.zhangzhou.gov.cn/cms/siteresource/article.shtml?id=60461", "漳州常山美德化工有限公司年产高碘酸钠20吨、感光胶100吨、光敏剂2吨项目环境影响评价信息二次公示 - 公众参与信息公示",
            "现将项目环境影响评价的有关信息予以公示", "", Today);
        Assert.Equal(("", ""), (g.Date, g.By));
        // 网址里有日期的，以网址为准：摘要开头标着「7天前」也不信
        g = LeadRules.GuessDate("http://www.zhangzhou.gov.cn/cms/html/zzsrmzf/2016-03-21/1234567.html", "环评二次公示", "7天前 - 现予以公示", "2026-12-23", Today);
        Assert.Equal(("2016-03-21", "url"), (g.Date, g.By));
        Assert.True(LeadRules.TooOld(g.Date, Today));
        // 标题写着前年或更早的年份：按那一年算，太早
        g = LeadRules.GuessDate("https://www.okcis.cn/a/1.html", "某某公司2023年度反应釜采购中标公告", "5天前 - 中标人", "", Today);
        Assert.Equal("title", g.By);
        Assert.True(LeadRules.TooOld(g.Date, Today));
        // 去年、今年的年份不靠标题判，看摘要
        g = LeadRules.GuessDate("https://www.okcis.cn/a/1.html", "某某大学2025年设备更新项目采购公告", "2026年12月20日 - 采购反应釜", "", Today);
        Assert.Equal(("2026-12-20", "text"), (g.Date, g.By));
        Assert.False(LeadRules.TooOld(g.Date, Today));
    }

    [Fact]
    public void 原文里的日期()
    {
        // 政府网站统一写的发布时间
        Assert.Equal("2016-03-21", LeadRules.PageDate("<html><head><meta name=\"PubDate\" content=\"2016-03-21 10:22\"><meta name=\"keywords\" content=\"2026-12-01\"></head></html>", "最新公告 2026-12-28", Today));
        Assert.Equal("2026-12-08", LeadRules.PageDate("<meta content='2026-12-08T09:00:00+08:00' property='article:published_time'/>", "", Today));
        // 漳州市政府网站真是这么写的：大写的 META、content 在前、日期用长横线隔开
        Assert.Equal("2026-12-21", LeadRules.PageDate("<META content=\"2026—12—21 10:08\" name=\"PubDate\">", "", Today));
        // 正文里「发布时间：」后面的
        Assert.Equal("2016-03-21", LeadRules.PageDate("", "漳州常山美德化工项目二次公示\n发布时间：2016-03-21 来源：市环保局\n最新公告 2026-12-28", Today));
        Assert.Equal("2026-12-11", LeadRules.PageDate("", "反应釜采购公告\n日期：2026年12月11日 | 浏览次数：35\n开标时间：2027-01-05", Today));
        // 「开标时间」「截止日期」不是发布日期；有近的日期又说不清哪个是，就不猜
        Assert.Equal("", LeadRules.PageDate("", "反应釜采购公告\n开标时间：2026-12-25\n截止日期：2026-12-20", Today));
        // 正文里的日期全都太早：就是旧网页，取最新的那个
        Assert.Equal("2016-04-01", LeadRules.PageDate("", "公示期为2016年3月21日至2016年4月1日。联系人：林工", Today));
        // 给搜索引擎看的那段说明里的发布时间，比正文里含糊的「日期：」可信。
        // pxlihua.com 一条 2013 年的招标公告真是这样：「日期：」后面填的是打开网页的那一刻
        var ld = "<script type=\"application/ld+json\">{\"@type\":\"NewsArticle\",\n  \"datePublished\": \"2013-08-28T14:28:40+08:00\",\n  \"dateModified\": \"2013-08-28T14:28:40+08:00\"}</script>";
        var old = "石脑油加氢装置用催化剂等采购招标公告\n日期：2026-12-30 11:34\n发售时间：2013年8月28日-2013年9月6日9:30-17:00时\n投标文件递交截止时间：2013年9月18日9:00时整";
        Assert.Equal("2013-08-28", LeadRules.PageDate(ld, old, Today));
        // 没有那段说明也拦得住：网页说的日期是近的，正文里别的日期却全都早了一年以上，按正文里最新的算
        Assert.Equal("2013-09-18", LeadRules.PageDate("", old, Today));
        // 多年以后才转载的：网页标的是转载那天，正文里全是当年的日期
        Assert.Equal("2013-09-18", LeadRules.PageDate("<meta name=\"PubDate\" content=\"2026-12-20\">", "发售时间：2013年8月28日-2013年9月6日\n投标文件递交截止时间：2013年9月18日9:00时整", Today));
        // 真的新公告不受影响：正文里有近的或者以后的日期（哪怕还提到几年前的）
        Assert.Equal("2026-12-30", LeadRules.PageDate("", "反应釜采购公告\n日期：2026-12-30 11:34\n近三年（2023年1月1日以来）业绩\n报名时间：2027年1月4日至2027年1月8日", Today));
        Assert.Equal("2026-12-20", LeadRules.PageDate("", "环评受理公示\n发布时间：2026-12-20\n依据2021年1月1日起施行的名录\n公示期：2026年12月20日至2026年12月26日", Today));
        // 「发布时间」和「日期」都有，先认说得明白的那个
        Assert.Equal("2026-12-08", LeadRules.PageDate("", "日期：2026-12-30\n发布时间：2026-12-08\n开标时间：2027-01-05", Today));
        // 论坛的帖子（eiafans.com 真是这样）：认楼主「发表于」的时间；页脚印的「现在几点」不算
        var post = "<em id=\"authorposton4930377\">发表于 2020-9-24 17:27</em><p>公示内容</p><em id=\"authorposton4937343\">发表于 2020-10-8 17:44</em><p class=\"xs0\">GMT+8, 2026-12-30 12:22</p>";
        Assert.Equal("2020-09-24", LeadRules.PageDate(post, "发表于 2020-9-24 17:27\n公示内容\n发表于 2020-10-8 17:44\nGMT+8, 2026-12-30 12:22", Today));
        // 近几天的帖子，日期藏在 title 里
        Assert.Equal("2026-12-28", LeadRules.PageDate("<em id=\"authorposton1\">发表于 <span title=\"2026-12-28 10:00:00\">前天&nbsp;10:00</span></em>", "发表于 前天 10:00\nGMT+8, 2026-12-30 12:22", Today));
        // 网页里夹带的数据写的发布时间（剑鱼标讯真是这样），引号带不带反斜杠都认
        Assert.Equal("2026-12-04", LeadRules.PageDate("<script>{\"projectperiod\":\"交货期：2026-12-18之前\",\"publishtime\":\"2026-12-04\"}</script>", "交货期：2026-12-18之前", Today));
        Assert.Equal("2026-12-04", LeadRules.PageDate("<script>x=\"{\\\"publishtime\\\":\\\"2026-12-04\\\"}\"</script>", "", Today));
        // 整篇正文包在 form 里的网站（华侨大学土木工程学院真是这样）：先去掉 form 这层壳再抽正文
        var wrapped = "<body><form name=\"_newscontent_fromname\"><h1>污水中试系统租赁服务项目采购信息公告</h1><DIV class=\"time\">发布日期：2026-12-24点击：[3]</DIV><p>报名时间 2026.12.25-2026.12.29</p></form></body>";
        Assert.Equal("", LeadRules.PageDate(wrapped, WebText.Extract(wrapped).Text, Today));
        Assert.Equal("2026-12-24", LeadRules.PageDate(wrapped, WebText.Extract(LeadRules.Unwrap(wrapped)).Text, Today));
        // 什么日期都没有（要登录的页面、脚本画出来的页面）
        Assert.Equal("", LeadRules.PageDate("<html><body>请登录</body></html>", "请登录", Today));
    }

    // 都是用户 2026-12-30 从服务器贴回来的清单里真出现过的
    [Theory]
    // 栏目页、汇总页、只有单位名字的页面
    [InlineData("https://www.yfbzb.com/zbzt/129/28/", "新疆石化招标采购网-中国石化新疆公司物资采购网", true)]
    [InlineData("https://www.yfbzb.com/zbzt/129/2081/", "上海石化招标采购网-中国石化上海公司物资采购网", true)]
    [InlineData("https://www.okcis.cn/syzz_pro/", "实验装置招标_实验装置招标采购公告", true)]
    [InlineData("https://sc.bidcenter.com.cn/zhaobiao/zbkeyw-17504-0-2-0.html", "四川试验机招标采购-四川招标网", true)]
    [InlineData("https://gz.bidcenter.com.cn/gys/detail-94961.html", "贵州开磷息烽合成氨有限责任公司-贵州招标网-招标公告", true)]
    [InlineData("https://www.bibenet.com/sk3965x1000d140000f1", "山西省废气吸附装置招标-比比招标网", true)]
    [InlineData("https://www.qianlima.com/gjxx/499864_24_4", "上海高压反应釜山东威海招标采购", true)]
    [InlineData("https://www.qianlima.com/gjxx/504830_16_1", "江西实验用磁力反应釜驱动装置招标预告", true)]
    [InlineData("https://xzspj.tangshan.gov.cn/index.php?a=show&c=index&catid=29&id=5718&m=content", "唐山市行政审批局", true)]
    [InlineData("http://www.shenghongpec.com/gb2312/hbln/", "盛虹石化产业集团", true)]
    [InlineData("https://www.example.gov.cn/", "某某市公共资源交易中心", true)]
    [InlineData("https://www.example.gov.cn/zfcg/index.html", "采购公告", true)]
    // 真的公告不能误伤
    [InlineData("https://www.eiafans.com/tid38952794/", "云南新泽兴人造板有限公司环保刨花板生产线项目环境影响评价信息二次公示", false)]
    [InlineData("https://www.qianlima.com/bid-652784166.html", "拟对浙江梵天煦辉能源科技有限公司年产5GWh聚合物PACK包项目作出审批意见的公示", false)]
    [InlineData("https://hb.bidcenter.com.cn/diqucontent-460265951-1.html", "点军区中试基地建设一期污水处理装置招标公告-湖北招标网", false)]
    [InlineData("https://www.bibenet.com/zbgg120269084.html", "...有限责任公司1500万吨/年煤炭分质清洁高效转化示范项目", false)]
    [InlineData("https://www.okcis.cn/20261112-n2-20261112165747403617.html", "反应釜采购公告-1", false)]
    [InlineData("https://www.okcis.cn/newxiangmu-818370.html", "年产10万吨混合苯加氢项目", false)]
    [InlineData("http://www.eiafans.com/forum.php?mod=viewthread&tid=1397571", "系列化聚芳醚酮树脂聚合中试项目一次公示 - 公示公告 - Eiafans.com", false)]
    [InlineData("https://civil.hqu.edu.cn/info/1621/28281.htm", "污水中试系统租赁服务项目采购信息公告-华侨大学土木工程学院", false)]
    [InlineData("https://www.chinazbzc.com/index/index/article/id/10856415", "超高压可控聚合反应装置采购公告_采购招标综合网 官网 官方", false)]
    [InlineData("https://www.dowater.com/zhaobiao/2026-12-17/14194488.asp", "福建福海创生产三团队沸腾床渣油加氢装置油溶性缓蚀剂采购项目采购公告", false)]
    [InlineData("https://www.pxlihua.com/pddetailthree/news/detail-985418.html", "锦州石化280万吨/年柴油加氢装置用催化剂国际招标", false)]
    [InlineData("https://www.jianyu360.cn/article/bdprivate/SEEMiYodGhkfiYxNCM9Iw.html", "2026年大庆石化公司维修中心D化肥部合成装置氨气压缩机105J备件5项5件 - 剑鱼标讯", false)]
    [InlineData("https://ggzy.example.gov.cn/jyxx/20261211/abcd.html", "某某市公共资源交易中心-实验反应釜采购公告", false)]
    [InlineData("https://www.example.com/a/1.html", "新疆石化招标采购网-中国石化新疆公司物资采购网", true)]
    public void 栏目页和汇总页(string url, string title, bool listing) => Assert.Equal(listing, LeadRules.IsListing(url, title));

    [Fact]
    public void 给模型的说明()
    {
        // 说清楚公司做什么、哪几类不算，这几句是清单里那二十来条不相关的对应的
        foreach (var must in new[] { "实验室和中试", "汇总页", "催化剂", "检修", "射线装置", "加氢站" })
            Assert.Contains(must, LeadRules.JudgeSystem);
    }

    [Fact]
    public void 模型的回话()
    {
        var reply = "好的：\n[{\"n\":1,\"type\":\"tender\",\"buyer\":\"南京工业大学\",\"item\":\"反应釜\",\"region\":\"江苏南京\",\"date\":\"2026年12月2日\",\"budget\":\"\"},"
                    + "{\"n\":\"2\",\"type\":\"none\"},{\"n\":3,\"type\":\"EIA\",\"buyer\":\"漳州常山美德化工有限公司\"},{\"n\":9,\"type\":\"tender\"},{\"n\":1,\"type\":\"award\"},{\"n\":4,\"type\":\"别的\"}]";
        var v = LeadRules.ParseVerdicts(reply, 5);
        Assert.Equal(3, v.Count);                       // 编号超出的、重复的、种类不认识的不要
        Assert.Equal("tender", v[0].Type);
        Assert.Equal("南京工业大学", v[0].Buyer);
        Assert.Equal("2026-12-02", v[0].Date);
        Assert.Equal("none", v[1].Type);
        Assert.Equal("eia", v[2].Type);
        Assert.Empty(LeadRules.ParseVerdicts("我看了一下，这些都不是", 5));
        Assert.Empty(LeadRules.ParseVerdicts("[{\"n\":1,", 5));
        Assert.Contains("一共 2 条", LeadRules.JudgePrompt(new[] { new LeadRules.Candidate(1, "a", "x.gov.cn", "s"), new LeadRules.Candidate(2, "b", "y.cn", "t") }));
    }
}
