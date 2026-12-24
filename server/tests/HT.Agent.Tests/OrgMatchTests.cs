using HT.Agent.Application.Logic;
using static HT.Agent.Application.Logic.OrgMatch;

namespace HT.Agent.Tests;

/// <summary>同步组织架构时认人：账号名是拼音，同音的人靠数字区分，所以要连姓名一起看。名字都是编的。</summary>
public class OrgMatchTests
{
    private static readonly Guid A = Guid.NewGuid(), B = Guid.NewGuid();

    [Fact]
    public void 账号名和姓名都一样_认作同一个人()
    {
        var r = Match([new("p1", "linzhiyuan", "林致远")], [new(A, "LinZhiyuan", " 林致远 ")]);
        Assert.Equal(Kind.Same, r[0].Kind);
        Assert.Equal(A, r[0].UserId);
    }

    [Fact]
    public void 系统里没有这个人_新建()
    {
        var r = Match([new("p1", "suwanqing", "苏婉清")], [new(A, "linzhiyuan", "林致远")]);
        Assert.Equal(Kind.New, r[0].Kind);
        Assert.Null(r[0].UserId);
    }

    [Fact]
    public void 当初手动建的账号名不是拼音_按姓名认_不再建一个()
    {
        var r = Match([new("p1", "linzhiyuan", "林致远")], [new(A, "lzy01", "林致远")]);
        Assert.Equal(Kind.SameByName, r[0].Kind);
        Assert.Equal(A, r[0].UserId);
    }

    [Fact]
    public void 同音的人顺序换了_各认各的_不串号()
    {
        // 系统里：zhangwei 是章炜（先来的）。这次名单里新来的张伟排到了前面，拿走了 zhangwei，章炜成了 zhangwei2
        var r = Match(
            [new("new", "zhangwei", "张伟"), new("old", "zhangwei2", "章炜")],
            [new(A, "zhangwei", "章炜")]);
        Assert.Equal(Kind.Conflict, r[0].Kind);           // 新来的：账号名被占着，交给人处理，不去动章炜的账号
        Assert.Equal(Kind.SameByName, r[1].Kind);         // 章炜还是原来那个账号
        Assert.Equal(A, r[1].UserId);
    }

    [Fact]
    public void 账号名一样姓名不一样_不动()
    {
        var r = Match([new("p1", "zhangwei", "张伟")], [new(A, "zhangwei", "章炜")]);
        Assert.Equal(Kind.Conflict, r[0].Kind);
        Assert.Null(r[0].UserId);
    }

    [Fact]
    public void 重名分不清_不动()
    {
        var r = Match([new("p1", "chenmo3", "陈默")], [new(A, "chenmo", "陈默"), new(B, "chenmo2", "陈默")]);
        Assert.Equal(Kind.Conflict, r[0].Kind);
    }

    [Fact]
    public void 重名但账号名都对得上_各认各的()
    {
        var r = Match(
            [new("p1", "chenmo", "陈默"), new("p2", "chenmo2", "陈默")],
            [new(A, "chenmo", "陈默"), new(B, "chenmo2", "陈默")]);
        Assert.Equal((Kind.Same, A), (r[0].Kind, r[0].UserId!.Value));
        Assert.Equal((Kind.Same, B), (r[1].Kind, r[1].UserId!.Value));
    }

    // ── 接口同步：账号名是按姓名现算的（都不带数字）──

    [Fact]
    public void 接口同步_同音的人各认各的账号()
    {
        // 两个人现算出来都是 zhangwei；系统里 zhangwei 是张伟，zhangwei2 是章炜
        var r = Match(
            [new("d1", "zhangwei", "章炜"), new("d2", "zhangwei", "张伟")],
            [new(A, "zhangwei", "张伟"), new(B, "zhangwei2", "章炜")], guessed: true);
        Assert.Equal((Kind.SameByName, B), (r[0].Kind, r[0].UserId!.Value));
        Assert.Equal((Kind.Same, A), (r[1].Kind, r[1].UserId!.Value));
    }

    [Fact]
    public void 接口同步_新同事和别人同音_照样新建()
    {
        var r = Match([new("d1", "zhangwei", "张维")], [new(A, "zhangwei", "张伟")], guessed: true);
        Assert.Equal(Kind.New, r[0].Kind);                // 账号名另外挑（zhangwei2），不算冲突
    }

    [Fact]
    public void 接口同步_重名的不自动认_等人指定()
    {
        var r = Match(
            [new("d1", "chenmo", "陈默"), new("d2", "chenmo", "陈默")],
            [new(A, "chenmo", "陈默"), new(B, "chenmo2", "陈默")], guessed: true);
        Assert.All(r, x => Assert.Equal(Kind.Conflict, x.Kind));
        Assert.Contains("chenmo2", r[0].Why);
    }

    [Fact]
    public void 接口同步_两个重名的新同事_都新建()
    {
        var r = Match([new("d1", "chenmo", "陈默"), new("d2", "chenmo", "陈默")], [], guessed: true);
        Assert.All(r, x => Assert.Equal(Kind.New, x.Kind));
    }

    [Fact]
    public void 一个已有账号只会认给一个人()
    {
        var r = Match(
            [new("p1", "linzhiyuan", "林致远"), new("p2", "linzhiyuan2", "林致远")],
            [new(A, "linzhiyuan", "林致远")]);
        Assert.Equal(Kind.Same, r[0].Kind);
        Assert.Equal(Kind.New, r[1].Kind);                // 第二个同名的是新人，账号名没被占，新建
    }
}
