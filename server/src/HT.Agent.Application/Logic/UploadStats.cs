using HT.Agent.Domain;

namespace HT.Agent.Application.Logic;

/// <summary>数据库按「上传人 + 审核 + 解析状态」分好组的一行。</summary>
public record UploadGroup(Guid UserId, ReviewStatus Review, ParseStatus Parse, int Count, long Size, int Recent, DateTimeOffset Last);

/// <summary>一个人（或全部人）传了多少。六种状态加起来正好等于 Count。</summary>
public record UploadTally(int Count, long Size, int Done, int Stored, int Working, int Failed, int Pending, int Rejected, int Recent, DateTimeOffset? Last);

/// <summary>资料管理里的上传统计。状态的分法和文档列表上面那排一致。</summary>
public static class UploadStats
{
    public static UploadTally Sum(IEnumerable<UploadGroup> groups)
    {
        int count = 0, done = 0, stored = 0, working = 0, failed = 0, pending = 0, rejected = 0, recent = 0;
        long size = 0;
        DateTimeOffset? last = null;
        foreach (var g in groups)
        {
            count += g.Count;
            size += g.Size;
            recent += g.Recent;
            if (last is null || g.Last > last) last = g.Last;
            // 先看审核：没通过的还没轮到解析
            if (g.Review == ReviewStatus.Pending) pending += g.Count;
            else if (g.Review == ReviewStatus.Rejected) rejected += g.Count;
            else if (g.Parse == ParseStatus.Parsed) done += g.Count;
            else if (g.Parse == ParseStatus.StoredOnly) stored += g.Count;
            else if (g.Parse == ParseStatus.Failed) failed += g.Count;
            else working += g.Count;
        }
        return new UploadTally(count, size, done, stored, working, failed, pending, rejected, recent, last);
    }

    /// <summary>每人一行，传得多的在前；一样多的按最近上传排。</summary>
    public static IReadOnlyList<(Guid UserId, UploadTally Tally)> ByUser(IEnumerable<UploadGroup> groups)
        => groups.GroupBy(g => g.UserId).Select(g => (g.Key, Sum(g)))
            .OrderByDescending(x => x.Item2.Count).ThenByDescending(x => x.Item2.Last).ToList();
}
