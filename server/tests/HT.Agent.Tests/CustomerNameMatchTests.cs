using HT.Agent.Application.Logic;

namespace HT.Agent.Tests;

public class CustomerNameMatchTests
{
    private static readonly (string, string?)[] Known =
    [
        ("东海大学", "东大"), ("青山化工有限公司", null), ("青山新材料有限公司", null), ("青山精细化工有限公司", null),
        ("青山科技有限公司", null), ("蓝河生物科技有限公司", null),
    ];

    [Fact]
    public void 名单里有就算对上_不再给相近的()
    {
        var r = CustomerNameMatch.Of(" 东海大学 ", Known);
        Assert.True(r.Exact);
        Assert.Empty(r.Similar);
    }

    [Fact]
    public void 别名和少写几个字能提示全称()
    {
        Assert.Equal(["东海大学"], CustomerNameMatch.Of("东大", Known).Similar);
        Assert.Equal(["蓝河生物科技有限公司"], CustomerNameMatch.Of("蓝河生物", Known).Similar);
    }

    [Fact]
    public void 最多提示三个()
        => Assert.Equal(CustomerNameMatch.MaxSimilar, CustomerNameMatch.Of("青山", Known).Similar.Count);

    [Theory]
    [InlineData("有限公司")]
    [InlineData("科技有限公司")]
    [InlineData("大学")]
    [InlineData("化工")]
    [InlineData("青")]
    [InlineData("")]
    [InlineData(null)]
    public void 谁都沾边的字不提示(string? typed)
    {
        var r = CustomerNameMatch.Of(typed, Known);
        Assert.False(r.Exact);
        Assert.Empty(r.Similar);
    }
}
