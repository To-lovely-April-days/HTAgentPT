using System.Collections.Concurrent;
using System.Text.Json;
using System.Text.RegularExpressions;
using HT.Agent.Application.Abstractions;
using HT.Agent.Domain;
using Microsoft.Extensions.Logging;

namespace HT.Agent.Infrastructure.Services;

/// <summary>「学术发现」里期刊的封面小图。
/// Elsevier 的公开图片服务器按 ISSN 放着期刊封面缩略图（不只 Elsevier 自己的刊，AIChE Journal 这类也有，中国的 KeAi 系期刊也在）；
/// Springer 的刊按刊号取封面（刊号从这本刊的论文 DOI 里读出来）。ACS、Wiley、RSC 不给外面取，拿不到就由前端显示刊名缩写。
/// 拿到的存着直接取；拿不到的记一笔，30 天内不再试。</summary>
public sealed partial class JournalCoverService(IHttpClientFactory http, IFileStorage storage, IRuntimeConfig config, ILogger<JournalCoverService> logger)
{
    private static readonly SemaphoreSlim Gate = new(4, 4);
    private static readonly ConcurrentDictionary<string, Lazy<Task<byte[]?>>> Running = new();

    [GeneratedRegex(@"^S\d{2,12}$")]
    private static partial Regex SourceIdRe();

    [GeneratedRegex(@"^\d{4}-?\d{3}[\dXx]$")]
    private static partial Regex IssnRe();

    [GeneratedRegex(@"10\.(?:1007|1186)/s(\d{5})-", RegexOptions.IgnoreCase)]
    private static partial Regex SpringerJid();

    /// <summary>OpenAlex 的期刊编号（S 开头一串数字）。</summary>
    public static bool IsSourceId(string id) => SourceIdRe().IsMatch(id);

    public async Task<byte[]?> GetAsync(string sourceId, CancellationToken ct)
    {
        if (!IsSourceId(sourceId)) return null;
        var key = $"journal-covers/{sourceId}.img";
        var none = $"journal-covers/{sourceId}.none";
        if (await storage.ExistsAsync(key, ct)) return await ReadAsync(key, ct);
        if (await storage.ExistsAsync(none, ct)
            && DateTimeOffset.TryParse(System.Text.Encoding.UTF8.GetString(await ReadAsync(none, ct)), out var when)
            && DateTimeOffset.UtcNow - when < TimeSpan.FromDays(30)) return null;

        // 同一本刊同时出现在好多张卡片上，只找一次；浏览器那头取消了也让它找完
        var job = Running.GetOrAdd(sourceId, id => new Lazy<Task<byte[]?>>(() => MakeAsync(id, key, none)));
        try { return await job.Value.WaitAsync(ct); }
        finally { if (job.Value.IsCompleted) Running.TryRemove(sourceId, out _); }
    }

    private async Task<byte[]> ReadAsync(string key, CancellationToken ct)
    {
        await using var s = await storage.OpenAsync(key, ct);
        using var ms = new MemoryStream();
        await s.CopyToAsync(ms, ct);
        return ms.ToArray();
    }

    private async Task<byte[]?> MakeAsync(string sourceId, string key, string none)
    {
        using var cts = new CancellationTokenSource(TimeSpan.FromSeconds(60));
        var ct = cts.Token;
        try { await Gate.WaitAsync(ct); }
        catch (OperationCanceledException) { return null; }
        try
        {
            var mailto = await config.GetStringAsync(ConfigKeys.OpenAlexMailto, "", ct);
            var mail = string.IsNullOrWhiteSpace(mailto) ? "" : $"&mailto={Uri.EscapeDataString(mailto)}";
            var urls = new List<string>();
            string publisher;
            using (var doc = JsonDocument.Parse(await http.CreateClient("tools").GetStringAsync(
                       $"https://api.openalex.org/sources/{sourceId}?select=issn,issn_l,host_organization_name{mail}", ct)))
            {
                var r = doc.RootElement;
                publisher = r.TryGetProperty("host_organization_name", out var p) && p.ValueKind == JsonValueKind.String ? p.GetString() ?? "" : "";
                var issns = new List<string>();
                if (r.TryGetProperty("issn_l", out var l) && l.ValueKind == JsonValueKind.String) issns.Add(l.GetString()!);
                if (r.TryGetProperty("issn", out var arr) && arr.ValueKind == JsonValueKind.Array)
                    foreach (var i in arr.EnumerateArray())
                        if (i.ValueKind == JsonValueKind.String) issns.Add(i.GetString()!);
                foreach (var issn in issns.Where(i => IssnRe().IsMatch(i)).Select(i => i.Replace("-", "").ToUpperInvariant()).Distinct())
                    urls.Add($"https://ars.els-cdn.com/content/image/S{issn}.gif");
            }
            if (publisher.Contains("Springer", StringComparison.OrdinalIgnoreCase) || publisher.Contains("BioMed", StringComparison.OrdinalIgnoreCase))
                if (await SpringerJournalAsync(sourceId, mail, ct) is { } jid)
                    urls.Add($"https://media.springernature.com/w153/springer-static/cover/journal/{jid}.jpg");

            foreach (var url in urls)
            {
                var img = await ImageAsync(url, ct);
                if (img is null) continue;
                using var ms = new MemoryStream(img);
                await storage.SaveAtAsync(key, ms, ct);
                return img;
            }
            using var mark = new MemoryStream(System.Text.Encoding.UTF8.GetBytes(DateTimeOffset.UtcNow.ToString("O")));
            await storage.SaveAtAsync(none, mark, ct);
            return null;
        }
        catch (Exception e) when (e is HttpRequestException or JsonException or OperationCanceledException or IOException)
        {
            // 网络不通不记，下次再试
            logger.LogInformation("期刊封面：{Id} 没取到（{Why}）", sourceId, e.Message);
            return null;
        }
        finally { Gate.Release(); }
    }

    /// <summary>Springer 的刊号：取这本刊最近几篇论文的 DOI（10.1007/s12345-…），中间那五位数就是。</summary>
    private async Task<string?> SpringerJournalAsync(string sourceId, string mail, CancellationToken ct)
    {
        using var doc = JsonDocument.Parse(await http.CreateClient("tools").GetStringAsync(
            $"https://api.openalex.org/works?filter=primary_location.source.id:{sourceId}&per-page=5&select=doi&sort=publication_date:desc{mail}", ct));
        foreach (var w in doc.RootElement.GetProperty("results").EnumerateArray())
            if (w.TryGetProperty("doi", out var d) && d.ValueKind == JsonValueKind.String && SpringerJid().Match(d.GetString()!) is { Success: true } m)
                return m.Groups[1].Value;
        return null;
    }

    private async Task<byte[]?> ImageAsync(string url, CancellationToken ct)
    {
        try
        {
            using var req = new HttpRequestMessage(HttpMethod.Get, url);
            req.Headers.UserAgent.ParseAdd("Mozilla/5.0 (compatible; HTLAB-Literature/1.0)");
            using var resp = await http.CreateClient("tools").SendAsync(req, HttpCompletionOption.ResponseHeadersRead, ct);
            if (!resp.IsSuccessStatusCode || resp.Content.Headers.ContentLength is > 2_000_000) return null;
            var bytes = await resp.Content.ReadAsByteArrayAsync(ct);
            return bytes.Length is > 500 and < 2_000_000 && PaperCoverService.ContentType(bytes) is not null ? bytes : null;
        }
        catch (HttpRequestException) { return null; }
    }
}
