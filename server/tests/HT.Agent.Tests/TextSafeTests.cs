using HT.Agent.Application.Logic;

namespace HT.Agent.Tests;

public class TextSafeTests
{
    [Fact]
    public void 去掉空字符()
    {
        Assert.Equal("ab", TextSafe.StripNul("a\0b"));
        Assert.Equal("""{"t":"ab"}""", TextSafe.StripNul("""{"t":"a\u0000b"}"""));
    }

    [Fact]
    public void 没有空字符原样返回()
    {
        var s = "压力 0.6 MPa";
        Assert.Same(s, TextSafe.StripNul(s));
    }
}
