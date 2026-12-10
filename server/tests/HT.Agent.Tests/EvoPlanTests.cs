using HT.Agent.Application.Logic;

namespace HT.Agent.Tests;

/// <summary>自我改进：找原因、提改法的解析（技能名要对得上、缺东西的不要），同一件事合并，挑受影响的测试题。</summary>
public class EvoPlanTests
{
    private static readonly Dictionary<string, Guid> Skills = new() { ["文献调研"] = Guid.NewGuid(), ["壁厚计算"] = Guid.NewGuid() };

    [Fact]
    public void 别名_判断和改法都解析出来()
    {
        var raw = "判断如下：{\"category\":\"alias\",\"diagnosis\":\"资料里写的是 C-276\",\"proposal\":{\"type\":\"alias\",\"value\":\"C-276\",\"aliases\":[\"哈氏合金 C276\",\"C-276\"]},\"expect_doc\":\"耐蚀材料选型表\",\"expect_point\":null}";
        var p = EvoPlan.ParsePropose(raw, Skills)!;
        Assert.Equal("alias", p.Category);
        Assert.Equal("alias", p.Type);
        Assert.Equal("C-276", p.Change!.Value);
        Assert.Equal(["哈氏合金 C276"], p.Change.Aliases);      // 和标准说法一样的别名去掉
        Assert.Equal("耐蚀材料选型表", p.ExpectDoc);
        Assert.Null(p.ExpectPoint);
        Assert.Equal("「哈氏合金 C276」= C-276", EvoPlan.Title("alias", p.Change));
    }

    [Fact]
    public void 技能_名字对不上清单的不要()
    {
        var ok = EvoPlan.ParsePropose("{\"category\":\"model\",\"proposal\":{\"type\":\"skill\",\"skill\":\"「文献调研」\",\"add\":\"只读了摘要的要标出来\"}}", Skills)!;
        Assert.Equal(Skills["文献调研"], ok.Change!.SkillId);
        var bad = EvoPlan.ParsePropose("{\"category\":\"model\",\"proposal\":{\"type\":\"skill\",\"skill\":\"不存在的技能\",\"add\":\"…\"}}", Skills)!;
        Assert.Null(bad.Type);
        Assert.Equal("model", bad.Category);
    }

    [Fact]
    public void 修不了的只留判断()
    {
        var p = EvoPlan.ParsePropose("{\"category\":\"missing\",\"diagnosis\":\"资料里没有\",\"proposal\":null}", Skills)!;
        Assert.Equal("missing", p.Category);
        Assert.Null(p.Type);
        Assert.Null(EvoPlan.ParsePropose("不知道", Skills));
    }

    [Fact]
    public void 同一件事_键一样()
    {
        var a = new EvoPlan.Change { Value = "C-276", Aliases = ["哈氏合金 C276"] };
        var b = new EvoPlan.Change { Value = "c 276", Aliases = ["C276"] };
        Assert.Equal(EvoPlan.Key("alias", a), EvoPlan.Key("alias", b));
    }

    [Fact]
    public void 挑受影响的测试题()
    {
        var qs = new List<EvoPlan.Q>
        {
            new(Guid.NewGuid(), "Q001", "哈氏合金 C276 能耐多少度的稀硫酸"),
            new(Guid.NewGuid(), "Q002", "C-276 的许用应力"),
            new(Guid.NewGuid(), "Q003", "316L 和 304 怎么选"),
        };
        var picked = EvoPlan.Affected("alias", new EvoPlan.Change { Value = "C-276", Aliases = ["哈氏合金 C276"] }, qs);
        Assert.Equal(["Q001", "Q002"], picked.Select(q => q.Code));
        Assert.Empty(EvoPlan.Affected("memory", new EvoPlan.Change { Text = "x" }, qs));
        Assert.Equal(3, EvoPlan.Affected("rule", new EvoPlan.Change { Text = "先查价格库" }, qs).Count);
    }

    [Fact]
    public void 缺东西的改法不要()
    {
        Assert.Null(EvoPlan.Clean("alias", new EvoPlan.Change { Value = "C-276" }));
        Assert.Null(EvoPlan.Clean("memory", new EvoPlan.Change { Text = "报价含税" }));
        Assert.NotNull(EvoPlan.Clean("rule", new EvoPlan.Change { Text = "问多少钱先查价格库" }));
    }
}
