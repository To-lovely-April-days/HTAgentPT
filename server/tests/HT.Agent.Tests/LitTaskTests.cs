using HT.Agent.Application.Logic;

namespace HT.Agent.Tests;

/// <summary>文献任务的范围、筛选、摘条件，以及从用户的话里摘条件：模型给的东西都要对回原文，对不上的不进结果。</summary>
public class LitTaskTests
{
    [Fact]
    public void 范围_收在能跑完的大小里()
    {
        var s = new LitPlan.Spec { Topic = "  PA66 连续缩聚条件 ", Keywords = ["nylon 66", "NYLON 66", " ", "尼龙66"], MaxPapers = 500, MaxFull = 99, Minutes = 1, Papers = false, Patents = false }.Clamp();
        Assert.Equal("PA66 连续缩聚条件", s.Topic);
        Assert.Equal(["nylon 66", "尼龙66"], s.Keywords);
        Assert.Equal(60, s.MaxPapers);
        Assert.Equal(20, s.MaxFull);
        Assert.Equal(10, s.Minutes);
        Assert.True(s.Papers);
        Assert.Equal(["条件", "结果"], s.Fields);
    }

    [Fact]
    public void 筛选_按编号取相关不相关()
    {
        var map = LitPlan.ParseScreen("好的：[{\"n\":1,\"relevant\":true,\"why\":\"讲连续缩聚\"},{\"n\":2,\"relevant\":false}]");
        Assert.True(map[1].Relevant);
        Assert.Equal("讲连续缩聚", map[1].Why);
        Assert.False(map[2].Relevant);
        Assert.Empty(LitPlan.ParseScreen("没法判断"));
    }

    [Fact]
    public void 摘条件_原文里没有的数换成横线()
    {
        var source = "[第 3 页]\nThe prepolymerization was carried out at 230 °C and 1.7 MPa for 1.5 h.";
        var raw = "{\"rows\":[{\"温度\":\"230 ℃\",\"压力\":\"1.8 MPa\",\"停留时间\":\"1.5 h\",\"page\":\"3\"}],\"note\":\"预缩聚条件\"}";
        var (rows, note) = LitPlan.ParseExtract(raw, ["温度", "压力", "停留时间"], source);
        Assert.Single(rows);
        Assert.Equal("230 ℃", rows[0]["温度"]);
        Assert.Equal("—", rows[0]["压力"]);          // 原文是 1.7，模型写成 1.8：不进表
        Assert.Equal("1.5 h", rows[0]["停留时间"]);
        Assert.Equal("3", rows[0]["page"]);
        Assert.Equal("预缩聚条件", note);
    }

    [Fact]
    public void 摘条件_全是横线的行丢掉()
    {
        var (rows, _) = LitPlan.ParseExtract("{\"rows\":[{\"温度\":\"—\",\"压力\":\"999 MPa\"}]}", ["温度", "压力"], "nothing here");
        Assert.Empty(rows);
    }

    [Fact]
    public void 用户的话里摘条件_对不上原话的丢掉()
    {
        var q = "内径 1200、设计压力 0.6 MPa、180 ℃，材料 Q345R，帮我算一下筒体壁厚";
        var raw = "[{\"label\":\"内径\",\"value\":\"1200 mm\"},{\"label\":\"设计压力\",\"value\":\"0.6 MPa\"},{\"label\":\"温度\",\"value\":\"180 ℃\"},"
                  + "{\"label\":\"材料\",\"value\":\"Q345R\"},{\"label\":\"腐蚀裕量\",\"value\":\"2 mm\"},{\"label\":\"介质\",\"value\":\"水\"}]";
        var items = Conditions.Parse(raw, q);
        Assert.Equal(["内径", "设计压力", "温度", "材料"], items.Select(i => i.Label));
        Assert.True(Conditions.ShouldExtract(q));
        Assert.False(Conditions.ShouldExtract("什么是 PID 图"));
    }
}
