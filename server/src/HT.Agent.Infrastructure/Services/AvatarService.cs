using System.Collections.Concurrent;
using HT.Agent.Application.Abstractions;
using HT.Agent.Application.Logic;
using HT.Agent.Infrastructure.Persistence;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging;

namespace HT.Agent.Infrastructure.Services;

/// <summary>头像的缓存：钉钉同步只记下头像地址，这里在第一次有人要看时去下载、存一份（avatars/编号），以后直接给存着的。
/// 头像在钉钉里换了，同步后地址变、编号跟着变，新的再下载一次，旧的那份在同步时删掉。
/// 下载不下来的（钉钉那边删了、服务器这会儿连不上）过十分钟再试，这期间网页显示默认头像。</summary>
public class AvatarService(AppDbContext db, IFileStorage storage, IHttpClientFactory http, ILogger<AvatarService> logger)
{
    /// <summary>下载没成的：编号 → 什么时候可以再试。</summary>
    private static readonly ConcurrentDictionary<string, DateTimeOffset> Failed = new();
    private static readonly TimeSpan RetryAfter = TimeSpan.FromMinutes(10);

    /// <summary>取头像图片。编号不对、这个人现在的头像已经不是这一张、下载不下来，都返回 null。</summary>
    public async Task<(byte[] Data, string ContentType)?> GetAsync(string token, CancellationToken ct)
    {
        if (!Avatars.TryUser(token, out var userId)) return null;
        var url = await db.Users.AsNoTracking().Where(u => u.Id == userId).Select(u => u.AvatarUrl).FirstOrDefaultAsync(ct);
        // 编号里的指纹要和这个人现在的头像地址对得上：换过头像的旧编号不再给
        if (!Avatars.Usable(url) || Avatars.Token(userId, url) != token) return null;

        var key = Avatars.Key(token);
        if (await storage.ExistsAsync(key, ct))
        {
            await using var saved = await storage.OpenAsync(key, ct);
            using var buf = new MemoryStream();
            await saved.CopyToAsync(buf, ct);
            var bytes = buf.ToArray();
            if (Avatars.ImageType(bytes) is { } type) return (bytes, type);
            await storage.DeleteAsync(key, ct);   // 存坏了的：删掉重新下载
        }

        if (Failed.TryGetValue(token, out var until) && until > DateTimeOffset.UtcNow) return null;
        var data = await DownloadAsync(url.Trim(), ct);
        if (data is null || Avatars.ImageType(data) is not { } contentType)
        {
            Failed[token] = DateTimeOffset.UtcNow + RetryAfter;
            return null;
        }
        Failed.TryRemove(token, out _);
        await storage.SaveAtAsync(key, new MemoryStream(data), ct);
        return (data, contentType);
    }

    /// <summary>把图片下载下来（最多 Avatars.MaxBytes）。连不上、不是 200、太大，都返回 null。</summary>
    private async Task<byte[]?> DownloadAsync(string url, CancellationToken ct)
    {
        try
        {
            using var resp = await http.CreateClient("dingtalk").GetAsync(url, HttpCompletionOption.ResponseHeadersRead, ct);
            if (!resp.IsSuccessStatusCode || resp.Content.Headers.ContentLength > Avatars.MaxBytes) return null;
            await using var body = await resp.Content.ReadAsStreamAsync(ct);
            using var buf = new MemoryStream();
            var chunk = new byte[16 * 1024];
            int n;
            while ((n = await body.ReadAsync(chunk, ct)) > 0)
            {
                if (buf.Length + n > Avatars.MaxBytes) return null;
                buf.Write(chunk, 0, n);
            }
            return buf.ToArray();
        }
        catch (Exception ex) when (ex is HttpRequestException or TaskCanceledException or IOException && !ct.IsCancellationRequested)
        {
            logger.LogWarning(ex, "头像没下载下来：{Url}", url);
            return null;
        }
    }
}
