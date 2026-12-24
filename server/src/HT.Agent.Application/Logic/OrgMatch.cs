namespace HT.Agent.Application.Logic;

/// <summary>同步组织架构时，把名单里的人和系统里已有的账号对上号。
/// 账号名是姓名拼音，同音的靠后面的数字区分，名单顺序一变数字就可能换人，所以光看账号名不够：
/// 账号名和姓名都一样才算同一个人；账号名对不上但姓名只有一个人叫，也算同一个人（账号名照旧）；
/// 拿不准的一律不建也不改，交给人核对。</summary>
public static class OrgMatch
{
    public record Existing(Guid Id, string Username, string DisplayName);
    public record Incoming(string Key, string Username, string DisplayName);

    public enum Kind
    {
        /// <summary>账号名和姓名都对得上。</summary>
        Same,
        /// <summary>姓名对得上、账号名不一样（比如当初手动建的）：用已有的账号，账号名不改。</summary>
        SameByName,
        /// <summary>系统里没有这个人，新建。</summary>
        New,
        /// <summary>拿不准：不建也不改。</summary>
        Conflict,
    }

    public record Result(string Key, Kind Kind, Guid? UserId, string? Why);

    /// <param name="guessed">名单里的账号名是按姓名现算的（接口同步）而不是定好的（导入文件）。这时：
    /// 重名的人一律不自动认（分不清谁是谁，要人指定）；账号名被别人占了不算问题，新建时另外挑一个。</param>
    public static List<Result> Match(IReadOnlyList<Incoming> incoming, IReadOnlyList<Existing> existing, bool guessed = false)
    {
        var done = new Dictionary<string, Result>();
        var taken = new HashSet<Guid>();
        var sameNameIncoming = incoming.GroupBy(p => Norm(p.DisplayName)).ToDictionary(g => g.Key, g => g.Count());

        // 第一遍：账号名和姓名都一样
        foreach (var p in incoming)
        {
            if (guessed && sameNameIncoming[Norm(p.DisplayName)] > 1) continue;
            var hit = existing.FirstOrDefault(e => SameUsername(e.Username, p.Username));
            if (hit is null || Norm(hit.DisplayName) != Norm(p.DisplayName) || !taken.Add(hit.Id)) continue;
            done[p.Key] = new Result(p.Key, Kind.Same, hit.Id, null);
        }

        // 第二遍：剩下的按姓名找；找不到又没占用账号名的才新建
        var left = incoming.Where(p => !done.ContainsKey(p.Key)).ToList();
        var newNames = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        foreach (var p in left)
        {
            var name = Norm(p.DisplayName);
            var sameName = existing.Where(e => !taken.Contains(e.Id) && Norm(e.DisplayName) == name).ToList();
            var rivals = left.Count(x => Norm(x.DisplayName) == name);
            var byUser = existing.FirstOrDefault(e => SameUsername(e.Username, p.Username));
            if (sameName.Count == 1 && rivals == 1)
            {
                taken.Add(sameName[0].Id);
                done[p.Key] = new Result(p.Key, Kind.SameByName, sameName[0].Id, null);
            }
            else if (sameName.Count > 0)
                done[p.Key] = new Result(p.Key, Kind.Conflict, null,
                    $"系统里叫「{name}」的账号有 {sameName.Count} 个（{string.Join("、", sameName.Select(e => e.Username))}）、名单里有 {rivals} 个，分不清谁是谁");
            else if (guessed)
                done[p.Key] = new Result(p.Key, Kind.New, null, null);
            else if (byUser is not null)
                done[p.Key] = new Result(p.Key, Kind.Conflict, null, $"账号名 {byUser.Username} 已经是「{Norm(byUser.DisplayName)}」在用，姓名和名单里的不一样");
            else if (!newNames.Add(p.Username.Trim()))
                done[p.Key] = new Result(p.Key, Kind.Conflict, null, $"名单里有两个人的账号名都是 {p.Username.Trim()}");
            else
                done[p.Key] = new Result(p.Key, Kind.New, null, null);
        }
        return incoming.Select(p => done[p.Key]).ToList();
    }

    private static string Norm(string? s) => (s ?? "").Trim();
    private static bool SameUsername(string a, string b) => string.Equals(a.Trim(), b.Trim(), StringComparison.OrdinalIgnoreCase);
}
