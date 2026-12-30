using HT.Agent.Infrastructure.Persistence;
using HT.Agent.Infrastructure.Services;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Options;
using Xunit;

namespace HT.Agent.Tests;

/// <summary>在 jsonb 列里找文字，生成的查询要先把这一列转成文字。
/// 起因（2026-12-30 线上）：按卡片编号找回答时直接写了 m.Payload.Contains(编号)，生成「payload LIKE …」，
/// PostgreSQL 报 operator does not exist: jsonb ~~ jsonb，右边开着画图栏时每一问都断在「服务处理出错」。
/// 不用连数据库：只看生成出来的语句。</summary>
public class JsonbSearchTests
{
    private static AppDbContext Db() => new(
        new DbContextOptionsBuilder<AppDbContext>().UseNpgsql("Host=localhost;Database=none", o => o.UseVector()).Options,
        Options.Create(new PersistenceOptions()));

    [Fact]
    public void 在回答的Payload里找文字_先转成文字再比()
    {
        using var db = Db();
        var sid = Guid.NewGuid();
        var draft = "call_abc123";
        // 按变量找（画图栏的卡片编号）
        var byVar = db.QaMessages.Where(m => m.SessionId == sid).PayloadHas(draft).OrderByDescending(m => m.At).Take(5).ToQueryString();
        Assert.Contains("payload::text LIKE", byVar);
        Assert.DoesNotContain("q.payload LIKE", byVar);
        // 按写死的词找（后台首页数「查了几次价格」）
        var byConst = db.QaMessages.PayloadHas("search_prices").ToQueryString();
        Assert.Contains("payload::text LIKE", byConst);
        Assert.DoesNotContain("q.payload LIKE", byConst);
    }
}
