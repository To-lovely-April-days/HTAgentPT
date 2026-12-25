namespace HT.Agent.Api.Security;

/// <summary>
/// 输错口令的次数限制，给桌面客户端的「登录换钥匙」入口用：这个入口拿到客户端的人都碰得到，不能让人无限次地试口令。
/// 同一个账号 10 分钟内错 5 次，锁 10 分钟；所有账号加起来 1 分钟内错 60 次，整个入口停 1 分钟。
/// 记在内存里，后端重启就清零（够用：重启一次要一分多钟，靠重启来多试几次不划算）。
/// </summary>
public class LoginThrottle
{
    private const int MaxFails = 5;
    private const int MaxFailsAll = 60;
    private static readonly TimeSpan Window = TimeSpan.FromMinutes(10);
    private static readonly TimeSpan LockFor = TimeSpan.FromMinutes(10);

    private sealed class Entry
    {
        public int Fails;
        public DateTimeOffset First;
        public DateTimeOffset Until;
    }

    private readonly object _lock = new();
    private readonly Dictionary<string, Entry> _byUser = new();
    private int _allFails;
    private DateTimeOffset _allFirst;
    private DateTimeOffset _allUntil;

    private static string Key(string? username) => (username ?? "").Trim().ToLowerInvariant();

    /// <summary>现在还要等几分钟才能再试；0 是可以试。</summary>
    public int MinutesToWait(string? username)
    {
        var now = DateTimeOffset.UtcNow;
        lock (_lock)
        {
            var until = _allUntil;
            if (_byUser.TryGetValue(Key(username), out var e) && e.Until > until) until = e.Until;
            return until > now ? Math.Max(1, (int)Math.Ceiling((until - now).TotalMinutes)) : 0;
        }
    }

    public void Fail(string? username)
    {
        var now = DateTimeOffset.UtcNow;
        lock (_lock)
        {
            if (now - _allFirst > TimeSpan.FromMinutes(1)) { _allFirst = now; _allFails = 0; }
            if (++_allFails >= MaxFailsAll) { _allUntil = now.AddMinutes(1); _allFails = 0; }

            var key = Key(username);
            if (!_byUser.TryGetValue(key, out var e) || now - e.First > Window)
            {
                e = new Entry { First = now };
                _byUser[key] = e;
            }
            if (++e.Fails >= MaxFails) { e.Until = now + LockFor; e.Fails = 0; e.First = now; }

            // 别让这张表无限长大（有人拿一堆不存在的账号名来试）
            if (_byUser.Count > 5000)
                foreach (var stale in _byUser.Where(p => now - p.Value.First > Window && p.Value.Until < now).Select(p => p.Key).ToList())
                    _byUser.Remove(stale);
        }
    }

    public void Clear(string? username)
    {
        lock (_lock) _byUser.Remove(Key(username));
    }
}
