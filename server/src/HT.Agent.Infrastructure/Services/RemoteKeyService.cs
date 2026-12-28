using System.Net;
using HT.Agent.Application.Abstractions;
using HT.Agent.Domain;
using HT.Agent.Domain.Entities;
using HT.Agent.Infrastructure.Persistence;
using Microsoft.EntityFrameworkCore;

namespace HT.Agent.Infrastructure.Services;

/// <summary>「通道里哪些地址要拦」的缓存：每个请求都要看一眼，不能每次都查库。20 秒过期；钥匙有改动时立刻清掉。</summary>
public class RemoteGateCache
{
    private readonly object _lock = new();
    private RemoteGate? _gate;
    private DateTimeOffset _at;

    public RemoteGate? Get()
    {
        lock (_lock) return _gate is not null && DateTimeOffset.UtcNow - _at < TimeSpan.FromSeconds(20) ? _gate : null;
    }

    public void Set(RemoteGate gate)
    {
        lock (_lock) { _gate = gate; _at = DateTimeOffset.UtcNow; }
    }

    public void Clear()
    {
        lock (_lock) _gate = null;
    }
}

public class RemoteKeyService(AppDbContext db, RemoteGateCache cache, IAuditWriter audit, ICurrentUser me) : IRemoteKeyService
{
    /// <summary>一个账号最多同时在几台电脑上登记。满了再在新电脑上登录，不拦：最早登记的那台自动被挤掉（收回它的钥匙）。</summary>
    private const int MaxDevices = 3;

    /// <summary>
    /// 一个账号 24 小时里最多有几把钥匙被收回（挤掉的、管理员收回的都算），到了就不再挤。
    /// 被挤掉的钥匙不能再发给别人，等于用掉一把备用钥匙；备用钥匙是所有人共用的，
    /// 不能让一个账号来回换电脑、或者一个出了毛病的客户端（每次打开都当自己是新电脑）把它耗光。
    /// </summary>
    private const int MaxRevokedPerDay = 5;

    public async Task<RemoteKeyOverview> OverviewAsync(CancellationToken ct = default)
    {
        var keys = await db.RemoteKeys.AsNoTracking().OrderBy(k => k.Name)
            .Select(k => new { k.Id, k.Name, k.Address, k.IsDoor, k.UserId, k.DeviceName, k.IssuedAt, k.RevokedAt })
            .ToListAsync(ct);
        var userIds = keys.Where(k => k.UserId != null).Select(k => k.UserId!.Value).Distinct().ToList();
        var users = await db.Users.AsNoTracking().Where(u => userIds.Contains(u.Id))
            .Select(u => new { u.Id, u.Username, u.DisplayName }).ToListAsync(ct);
        var byId = users.ToDictionary(u => u.Id);
        var pool = keys.Where(k => !k.IsDoor).ToList();
        var items = pool.Where(k => k.UserId != null || k.RevokedAt != null)
            .OrderBy(k => k.RevokedAt != null).ThenByDescending(k => k.IssuedAt)
            .Select(k =>
            {
                var u = k.UserId != null && byId.TryGetValue(k.UserId.Value, out var hit) ? hit : null;
                return new RemoteKeyRow(k.Id, k.Name, k.Address, u?.Username, u?.DisplayName, k.DeviceName, k.IssuedAt, k.RevokedAt);
            }).ToList();
        return new RemoteKeyOverview(
            Doors: keys.Count(k => k.IsDoor),
            Total: pool.Count,
            Free: pool.Count(k => k.UserId == null && k.RevokedAt == null),
            Issued: pool.Count(k => k.UserId != null && k.RevokedAt == null),
            Revoked: pool.Count(k => k.RevokedAt != null),
            Items: items);
    }

    public async Task<RemoteKeyImportResult> ImportAsync(RemoteKeyImport file, CancellationToken ct = default)
    {
        IReadOnlyList<RemoteKeyImportItem> doors = file.Doors ?? Array.Empty<RemoteKeyImportItem>();
        IReadOnlyList<RemoteKeyImportItem> keys = file.Keys ?? Array.Empty<RemoteKeyImportItem>();
        if (doors.Count == 0 && keys.Count == 0)
            throw new DomainRuleException("REMOTE_IMPORT_EMPTY", "这个文件里没有钥匙，是不是选错文件了？");

        var existing = await db.RemoteKeys.AsNoTracking().Select(k => new { k.Name, k.Address }).ToListAsync(ct);
        var names = existing.Select(k => k.Name).ToHashSet();
        var addresses = existing.Select(k => k.Address).ToHashSet();
        var now = DateTimeOffset.UtcNow;
        int addedDoors = 0, addedKeys = 0, skipped = 0;

        void Add(RemoteKeyImportItem item, bool isDoor)
        {
            if (item is null)
                throw new DomainRuleException("REMOTE_IMPORT_BAD", "文件里有一项是空的，没有导入任何东西。是不是选错文件了？");
            var name = (item.Name ?? "").Trim();
            var address = (item.Address ?? "").Trim();
            if (name.Length == 0 || name.Length > 64 || !IPAddress.TryParse(address, out _))
                throw new DomainRuleException("REMOTE_IMPORT_BAD", $"文件里有一把钥匙写得不对（名字「{name}」，地址「{address}」），没有导入任何东西。");
            if (!isDoor && (item.Conf is null || !item.Conf.Contains("[Interface]") || !item.Conf.Contains("PrivateKey")))
                throw new DomainRuleException("REMOTE_IMPORT_BAD", $"「{name}」缺少配置内容，没有导入任何东西。");
            if (!names.Add(name) || !addresses.Add(address)) { skipped++; return; }
            db.RemoteKeys.Add(new RemoteKey
            {
                Id = Guid.NewGuid(), Name = name, Address = address, IsDoor = isDoor,
                Conf = isDoor ? null : item.Conf, CreatedAt = now,
            });
            if (isDoor) addedDoors++; else addedKeys++;
        }

        foreach (var d in doors) Add(d, true);
        foreach (var k in keys) Add(k, false);
        await db.SaveChangesAsync(ct);
        cache.Clear();
        await audit.WriteAsync(new AuditEntry("remote.key.import", AuditResult.Success,
            UserId: me.UserId, Username: me.Username, CompanyId: me.CompanyId,
            Detail: new { doors = addedDoors, keys = addedKeys, skipped }, Ip: me.Ip, TerminalId: me.TerminalId), ct);
        return new RemoteKeyImportResult(addedDoors, addedKeys, skipped);
    }

    public async Task RevokeAsync(Guid id, CancellationToken ct = default)
    {
        var key = await db.RemoteKeys.FirstOrDefaultAsync(k => k.Id == id, ct)
            ?? throw new DomainRuleException("REMOTE_KEY_NOT_FOUND", "没找到这把钥匙");
        if (key.IsDoor) throw new DomainRuleException("REMOTE_KEY_IS_DOOR", "门铃钥匙是所有客户端共用的，不能在这里收回");
        if (key.RevokedAt is null)
        {
            key.RevokedAt = DateTimeOffset.UtcNow;
            await db.SaveChangesAsync(ct);
        }
        cache.Clear();
        await audit.WriteAsync(new AuditEntry("remote.key.revoke", AuditResult.Success,
            UserId: me.UserId, Username: me.Username, CompanyId: me.CompanyId,
            TargetType: "remote_key", TargetId: key.Id.ToString(),
            Detail: new { key.Name, key.Address, holder = key.UserId, key.DeviceName }, Ip: me.Ip, TerminalId: me.TerminalId), ct);
    }

    public async Task<string> IssueAsync(Guid userId, string username, string deviceId, string? deviceName, string? ip, CancellationToken ct = default)
    {
        deviceId = deviceId.Trim();
        if (deviceId.Length == 0 || deviceId.Length > 64)
            throw new DomainRuleException("REMOTE_BAD_DEVICE", "客户端没有报上电脑的编号，请更新客户端后再试");
        if (deviceName is { Length: > 80 }) deviceName = deviceName[..80];

        var mine = await db.RemoteKeys.AsNoTracking()
            .Where(k => !k.IsDoor && k.UserId == userId && k.RevokedAt == null).ToListAsync(ct);
        if (mine.FirstOrDefault(k => k.DeviceId == deviceId) is { Conf: { } existing }) return existing;
        // 登记满了：这次登录会把最早登记的那台挤掉。先看这一天里已经收回了几把，太多就不再挤
        if (mine.Count >= MaxDevices)
        {
            var since = DateTimeOffset.UtcNow.AddDays(-1);
            var recent = await db.RemoteKeys.AsNoTracking()
                .CountAsync(k => !k.IsDoor && k.UserId == userId && k.RevokedAt != null && k.RevokedAt > since, ct);
            if (recent >= MaxRevokedPerDay)
                throw new DomainRuleException("REMOTE_TOO_MANY_SWITCHES",
                    $"这个账号一天之内已经换了 {recent} 次电脑，暂时不能再在新电脑上登录。请先在已经登记的电脑上用，明天再试；着急的话请联系管理员收回一台不用的。");
        }

        // 两个人同时来领：谁先把「还没人领」的那一行改成自己的谁拿走，另一个换下一把再试
        for (var attempt = 0; attempt < 5; attempt++)
        {
            var free = await db.RemoteKeys.AsNoTracking()
                .Where(k => !k.IsDoor && k.UserId == null && k.RevokedAt == null && k.Conf != null)
                .OrderBy(k => k.Name).FirstOrDefaultAsync(ct);
            if (free is null)
                throw new DomainRuleException("REMOTE_NO_KEYS", "备用钥匙发完了，请联系管理员再准备一批。");
            var now = DateTimeOffset.UtcNow;
            var written = await db.RemoteKeys
                .Where(k => k.Id == free.Id && k.UserId == null && k.RevokedAt == null)
                .ExecuteUpdateAsync(x => x
                    .SetProperty(k => k.UserId, userId)
                    .SetProperty(k => k.DeviceId, deviceId)
                    .SetProperty(k => k.DeviceName, deviceName)
                    .SetProperty(k => k.IssuedAt, now), ct);
            if (written != 1) continue;
            // 先领到新钥匙、再挤旧的：备用钥匙发完了的话上面已经报错，不会白白挤掉一台
            var evicted = await EvictOldestAsync(userId, username, free.Id, ip, ct);
            cache.Clear();
            await audit.WriteAsync(new AuditEntry("remote.key.issue", AuditResult.Success,
                UserId: userId, Username: username,
                TargetType: "remote_key", TargetId: free.Id.ToString(),
                Detail: new { free.Name, free.Address, deviceId, deviceName, evicted }, Ip: ip), ct);
            return free.Conf ?? "";
        }
        throw new DomainRuleException("REMOTE_BUSY", "同时登录的人太多，请再点一次登录");
    }

    /// <summary>
    /// 这个账号手里的钥匙超过 MaxDevices 把时，从最早登记的开始收回，直到不超；刚发的那一把（keep）不动。
    /// 钥匙上没记「最后一次用是什么时候」，所以按登记的先后挤。被挤掉的那台下次打开会回到登录页，重新登录就能接着用。
    /// 返回被挤掉的电脑名（记进日志）。
    /// </summary>
    private async Task<List<string>> EvictOldestAsync(Guid userId, string username, Guid keep, string? ip, CancellationToken ct)
    {
        var others = await db.RemoteKeys.AsNoTracking()
            .Where(k => !k.IsDoor && k.UserId == userId && k.RevokedAt == null && k.Id != keep)
            .OrderBy(k => k.IssuedAt).ThenBy(k => k.Name)
            .Select(k => new { k.Id, k.Name, k.Address, k.DeviceId, k.DeviceName })
            .ToListAsync(ct);
        var names = new List<string>();
        foreach (var old in others.Take(Math.Max(0, others.Count + 1 - MaxDevices)))
        {
            var now = DateTimeOffset.UtcNow;
            // 同一个账号两台新电脑同时登录：谁先把这一行改成「收回」谁算数，另一个不重复记
            var done = await db.RemoteKeys
                .Where(k => k.Id == old.Id && k.RevokedAt == null)
                .ExecuteUpdateAsync(x => x.SetProperty(k => k.RevokedAt, now), ct);
            if (done != 1) continue;
            names.Add(old.DeviceName ?? old.Name);
            await audit.WriteAsync(new AuditEntry("remote.key.evict", AuditResult.Success,
                UserId: userId, Username: username,
                TargetType: "remote_key", TargetId: old.Id.ToString(),
                Detail: new { old.Name, old.Address, deviceId = old.DeviceId, deviceName = old.DeviceName }, Ip: ip), ct);
        }
        return names;
    }

    public async Task<RemoteGate> GateAsync(CancellationToken ct = default)
    {
        if (cache.Get() is { } hit) return hit;
        var rows = await db.RemoteKeys.AsNoTracking()
            .Select(k => new { k.Address, k.IsDoor, k.UserId, k.RevokedAt }).ToListAsync(ct);
        var gate = new RemoteGate(
            rows.Where(k => k.IsDoor).Select(k => k.Address).ToHashSet(),
            rows.Where(k => !k.IsDoor && (k.UserId == null || k.RevokedAt != null)).Select(k => k.Address).ToHashSet(),
            rows.Select(k => NetOf(k.Address)).Where(n => n.Length > 0).ToHashSet());
        cache.Set(gate);
        return gate;
    }

    /// <summary>通道的网段：钥匙地址的前三段带上点（10.8.0.5 → "10.8.0."）。</summary>
    private static string NetOf(string address)
    {
        var dot = address.LastIndexOf('.');
        return dot > 0 ? address[..(dot + 1)] : "";
    }
}
