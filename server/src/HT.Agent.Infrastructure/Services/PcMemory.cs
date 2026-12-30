using HT.Agent.Application.Logic;

namespace HT.Agent.Infrastructure.Services;

/// <summary>「电脑助手」的记性：每个人最近让它做过的几件事（说了什么、做了哪几步、结果怎样）。
/// 下一句话进来时带给模型，这样「继续」「就行」「文件夹少了一层」这种接着前面说的话它才听得懂
/// （2026-12-30 用户反映「好像没有记忆」：原来每句话都从头开始，前一件事做过什么一概不知道）。
/// 只在内存里，只留最近几件、两小时以内的；服务器重启就忘了。截屏不留。</summary>
public sealed class PcMemory
{
    /// <summary>多久以前的事就不带了。</summary>
    public static readonly TimeSpan KeepFor = TimeSpan.FromHours(2);

    private readonly Dictionary<Guid, List<(DateTimeOffset At, PcRules.Past Past)>> runs = new();

    /// <summary>现在几点（测试里换掉）。</summary>
    public Func<DateTimeOffset> Now { get; init; } = () => DateTimeOffset.UtcNow;

    /// <summary>这个人之前做过的事，从早到晚。</summary>
    public IReadOnlyList<PcRules.Past> Recall(Guid user)
    {
        lock (runs)
        {
            if (!runs.TryGetValue(user, out var list)) return [];
            var since = Now() - KeepFor;
            list.RemoveAll(r => r.At < since);
            if (list.Count == 0) { runs.Remove(user); return []; }
            return list.Select(r => r.Past).ToList();
        }
    }

    /// <summary>记下刚做的这一件。</summary>
    public void Remember(Guid user, PcRules.Past past)
    {
        lock (runs)
        {
            if (!runs.TryGetValue(user, out var list)) runs[user] = list = [];
            list.Add((Now(), past));
            if (list.Count > PcRules.PastKeep) list.RemoveRange(0, list.Count - PcRules.PastKeep);
        }
    }
}
