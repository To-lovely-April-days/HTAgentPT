using HT.Agent.Application.Logic;
using HT.Agent.Domain;

namespace HT.Agent.Tests;

public class UploadStatsTests
{
    private static readonly Guid A = Guid.NewGuid();
    private static readonly Guid B = Guid.NewGuid();
    private static readonly DateTimeOffset Day = new(2026, 12, 1, 0, 0, 0, TimeSpan.Zero);

    private static readonly UploadGroup[] Groups =
    [
        new(A, ReviewStatus.Approved, ParseStatus.Parsed, 5, 500, 1, Day),
        new(A, ReviewStatus.Approved, ParseStatus.Failed, 2, 20, 2, Day.AddDays(3)),
        new(A, ReviewStatus.Pending, ParseStatus.NotParsed, 1, 10, 0, Day),
        new(B, ReviewStatus.Approved, ParseStatus.StoredOnly, 7, 7000, 0, Day),
        new(B, ReviewStatus.Approved, ParseStatus.Waiting, 1, 1, 0, Day),
        new(B, ReviewStatus.Approved, ParseStatus.NotParsed, 1, 1, 0, Day),
        new(B, ReviewStatus.Rejected, ParseStatus.NotParsed, 3, 3, 0, Day),
    ];

    [Fact]
    public void 各状态加起来等于总数()
    {
        var t = UploadStats.Sum(Groups);
        Assert.Equal(20, t.Count);
        Assert.Equal(7535, t.Size);
        Assert.Equal(t.Count, t.Done + t.Stored + t.Working + t.Failed + t.Pending + t.Rejected);
        Assert.Equal((5, 7, 2, 2, 1, 3), (t.Done, t.Stored, t.Working, t.Failed, t.Pending, t.Rejected));
        Assert.Equal(3, t.Recent);
        Assert.Equal(Day.AddDays(3), t.Last);
    }

    [Fact]
    public void 传得多的排前面()
    {
        var rows = UploadStats.ByUser(Groups);
        Assert.Equal(new[] { B, A }, rows.Select(r => r.UserId));
        Assert.Equal(new[] { 12, 8 }, rows.Select(r => r.Tally.Count));
    }

    [Fact]
    public void 一份都没有时全是零()
    {
        var t = UploadStats.Sum([]);
        Assert.Equal(0, t.Count);
        Assert.Null(t.Last);
        Assert.Empty(UploadStats.ByUser([]));
    }
}
