namespace HT.Agent.Application.Abstractions;

/// <summary>
/// 桌面客户端的钥匙：导入提前生成好的那一批、登录成功后发一把、收回、以及「通道里哪些地址要拦」。
/// 见 RemoteKey 实体上的说明。
/// </summary>
public interface IRemoteKeyService
{
    Task<RemoteKeyOverview> OverviewAsync(CancellationToken ct = default);
    /// <summary>导入：名字或地址已经有的跳过，不覆盖。</summary>
    Task<RemoteKeyImportResult> ImportAsync(RemoteKeyImport file, CancellationToken ct = default);
    Task RevokeAsync(Guid id, CancellationToken ct = default);
    /// <summary>给这个人的这台电脑发一把钥匙，返回配置原文。同一台电脑再来，拿回的还是原来那把。登记的电脑满了，最早登记的那台自动被挤掉（钥匙收回）。</summary>
    Task<string> IssueAsync(Guid userId, string username, string deviceId, string? deviceName, string? ip, CancellationToken ct = default);
    /// <summary>门铃钥匙的地址，和要拦的地址（没发出去的、收回了的）。有缓存，改动后立刻失效。</summary>
    Task<RemoteGate> GateAsync(CancellationToken ct = default);
}

public record RemoteKeyImportItem(string? Name, string? Address, string? Conf);
public record RemoteKeyImport(IReadOnlyList<RemoteKeyImportItem>? Doors, IReadOnlyList<RemoteKeyImportItem>? Keys);
public record RemoteKeyImportResult(int Doors, int Keys, int Skipped);

/// <summary>一把发出去过的钥匙：发给了谁的哪台电脑。</summary>
public record RemoteKeyRow(Guid Id, string Name, string Address, string? Username, string? DisplayName, string? DeviceName,
    DateTimeOffset? IssuedAt, DateTimeOffset? RevokedAt);

/// <summary>后台看的：门铃几把、备用钥匙一共几把、还剩几把没发、发出去的清单。</summary>
public record RemoteKeyOverview(int Doors, int Total, int Free, int Issued, int Revoked, IReadOnlyList<RemoteKeyRow> Items);

/// <summary>Nets 是通道用的网段（地址的前三段加一个点，如 "10.8.0."）：来源地址落在里面的就是经中转进来的。</summary>
public record RemoteGate(IReadOnlySet<string> Doors, IReadOnlySet<string> Blocked, IReadOnlySet<string>? Nets = null)
{
    /// <summary>这个来源地址是不是经中转进来的（不是公司内网直接来的）。</summary>
    public bool FromTunnel(string ip) => Nets is not null && Nets.Any(n => ip.StartsWith(n, StringComparison.Ordinal));
}
