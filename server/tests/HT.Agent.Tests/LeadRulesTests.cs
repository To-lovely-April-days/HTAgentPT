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
