using System.Net;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;
using HT.Agent.Application.Abstractions;
using Microsoft.Extensions.Logging;

namespace HT.Agent.Infrastructure.Services;

/// <summary>「学术发现 → 期刊库 → 中国期刊」里的中文刊：化工学报、化工进展。
/// 这两本刊的论文 OpenAlex 近几年一篇都没有，也没在 Crossref 登记，只能从期刊自己的官网取：
/// 官网首页列着最新的论文，每篇论文页里有给学术搜索引擎读的 citation_* 标签（题目、作者、日期）和中文摘要。
/// 每天取一次（CnJournalWorker 到点来叫）：先读首页拿到论文链接，没存过的再一篇篇打开，中间隔 2 秒，访问时报上自己是谁。
/// 只存题目、作者、摘要、日期、链接，不存全文，点开回官网看。存成一个文件（cn-journals/papers.json），重启不用重新取。
/// 官网连不上或者改版取不到时记下原因，页面上照实说，已经取到的照旧显示。</summary>
public sealed partial class CnJournalService(IHttpClientFactory http, IFileStorage storage, ILogger<CnJournalService> logger)
{
    public sealed record Site(string Id, string Name, string Home, string Host);

    /// <summary>一篇论文。Id 是「C + 12 位数字」（按 DOI 算出来的，固定不变），收藏、点赞用它；Date 是「2026.12.24」这样，没有就是空。</summary>
    public sealed record Paper(string Id, string Site, string Source, string Title, List<string> Authors, string Abstract, string Date, string Url, string Doi);

    /// <summary>一本刊上次取的情况：LastOk 上次取成的时间，LastTry 上次去取的时间，Error 上次没取成的原因（取成了是 null）。</summary>
    public sealed record SiteStatus(string Id, string Name, DateTimeOffset? LastOk, DateTimeOffset? LastTry, string? Error);

    public static readonly IReadOnlyList<Site> Sites =
    [
        new Site("hgxb", "化工学报", "https://www.hgxb.com.cn/zh/home/", "www.hgxb.com.cn"),
        new Site("hgjz", "化工进展", "https://www.hgjz.com.cn/zh/home/", "www.hgjz.com.cn"),
    ];

    private sealed class State
    {
        public List<Paper>? Papers { get; set; }
        public Dictionary<string, SiteStatus>? Status { get; set; }
    }

    private const string Key = "cn-journals/papers.json";
    /// <summary>一本刊一次最多新打开这么多篇论文页。</summary>
    private const int MaxNewPerRun = 120;
    /// <summary>一本刊最多留这么多篇（留新的）。</summary>
    private const int KeepPerSite = 400;
    /// <summary>取成了以后，隔这么久再取下一次。</summary>
    private static readonly TimeSpan Every = TimeSpan.FromHours(20);
    /// <summary>没取成，隔这么久再试（所以一本刊一天最多试 12 次）。</summary>
    private static readonly TimeSpan RetryAfter = TimeSpan.FromHours(2);
    private static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web);

    private readonly SemaphoreSlim loadGate = new(1, 1);
    private readonly SemaphoreSlim runGate = new(1, 1);
    private volatile State? state;

    [GeneratedRegex(@"href=""https?://([a-z0-9.\-]+)/zh/article/doi/(10\.\d{4,9}/[^""/\s?#]+)/?""", RegexOptions.IgnoreCase)]
    private static partial Regex ArticleLink();

    [GeneratedRegex(@"<meta\s[^>]*?name=""(citation_title|citation_author|citation_date|citation_online_date|description)""[^>]*?content=""([^""]*)""", RegexOptions.IgnoreCase)]
    private static partial Regex MetaTag();

    [GeneratedRegex(@"class=""abstractsZh""[^>]*>(.*?)</div>", RegexOptions.Singleline)]
    private static partial Regex AbstractZh();

    [GeneratedRegex(@"<[^>]+>")]
    private static partial Regex Tag();

    [GeneratedRegex(@"\s+")]
    private static partial Regex Spaces();

    [GeneratedRegex(@"(\d{4})-(\d{1,2})-(\d{1,2})")]
    private static partial Regex Day();

    /// <summary>取到的论文，新的在前。还没取过就是空的。</summary>
    public async Task<IReadOnlyList<Paper>> PapersAsync(CancellationToken ct) => (await LoadAsync(ct)).Papers ?? [];

    /// <summary>每本刊上次取的情况（还没取过的刊，时间都是空的）。</summary>
    public async Task<IReadOnlyList<SiteStatus>> StatusAsync(CancellationToken ct)
    {
        var status = (await LoadAsync(ct)).Status;
        return Sites.Select(s => status is not null && status.TryGetValue(s.Id, out var st) ? st : new SiteStatus(s.Id, s.Name, null, null, null)).ToList();
    }

    /// <summary>到点了就去取：上次取成不到 20 小时的不取；上次没取成的，过 2 小时再试。返回这次有没有去取。</summary>
    public async Task<bool> RefreshIfDueAsync(CancellationToken ct)
    {
        var status = (await LoadAsync(ct)).Status;
        var now = DateTimeOffset.UtcNow;
        var due = Sites.Where(s => IsDue(status is not null && status.TryGetValue(s.Id, out var st) ? st : null, now)).ToList();
        if (due.Count == 0) return false;
        if (!await runGate.WaitAsync(0, ct)) return false;
        try
        {
            foreach (var site in due) await RefreshSiteAsync(site, ct);
            return true;
        }
        finally { runGate.Release(); }
    }

    private static bool IsDue(SiteStatus? st, DateTimeOffset now)
    {
        if (st is null || st.LastTry is not { } tried) return true;
        return now - tried >= (st.Error is null ? Every : RetryAfter);
    }

    private async Task RefreshSiteAsync(Site site, CancellationToken ct)
    {
        var cur = await LoadAsync(ct);
        var all = cur.Papers ?? [];
        var mine = all.Where(p => p.Site == site.Id).ToList();
        var known = mine.Select(p => p.Doi).ToHashSet(StringComparer.OrdinalIgnoreCase);
        SiteStatus? prev = null;
        if (cur.Status is not null && cur.Status.TryGetValue(site.Id, out var before)) prev = before;
        var added = new List<Paper>();
        string? error = null;
        try
        {
            var home = await GetHomeAsync(site.Home, ct);
            var dois = ArticleLink().Matches(home)
                .Where(m => m.Groups[1].Value.Equals(site.Host, StringComparison.OrdinalIgnoreCase))
                .Select(m => m.Groups[2].Value).Distinct(StringComparer.OrdinalIgnoreCase).ToList();
            if (dois.Count == 0) error = "官网首页上没找到论文链接，可能改版了";
            var todo = dois.Where(d => !known.Contains(d)).Take(MaxNewPerRun).ToList();
            var failed = 0;
            foreach (var doi in todo)
            {
                // 一篇一篇慢慢取，不给官网添负担
                await Task.Delay(TimeSpan.FromSeconds(2), ct);
                var url = $"https://{site.Host}/zh/article/doi/{doi}/";
                try
                {
                    var paper = Parse(site, doi, url, await GetAsync(url, ct));
                    if (paper is not null) added.Add(paper);
                    else failed++;
                }
                catch (Exception e) when (NetError(e, ct))
                {
                    failed++;
                }
                // 连着都打不开就不往下试了，下次再说
                if (failed >= 8 && added.Count == 0) break;
            }
            if (error is null && todo.Count > 0 && added.Count == 0) error = "论文页打不开或者读不出题目，可能改版了";
        }
        catch (Exception e) when (NetError(e, ct))
        {
            error = "官网连不上（" + Cut(e.Message, 120) + "）";
        }

        var now = DateTimeOffset.UtcNow;
        var kept = mine.Concat(added).OrderByDescending(p => p.Date, StringComparer.Ordinal).Take(KeepPerSite);
        var papers = all.Where(p => p.Site != site.Id).Concat(kept)
            .OrderByDescending(p => p.Date, StringComparer.Ordinal).ThenBy(p => p.Id, StringComparer.Ordinal).ToList();
        var status = cur.Status is null ? new Dictionary<string, SiteStatus>() : new Dictionary<string, SiteStatus>(cur.Status);
        status[site.Id] = new SiteStatus(site.Id, site.Name, error is null ? now : prev?.LastOk, now, error);
        var next = new State { Papers = papers, Status = status };
        using (var ms = new MemoryStream(JsonSerializer.SerializeToUtf8Bytes(next, Json)))
            await storage.SaveAtAsync(Key, ms, ct);
        state = next;
        if (error is null) logger.LogInformation("中文期刊：{Name} 新取到 {Added} 篇，现在共 {Total} 篇", site.Name, added.Count, mine.Count + added.Count);
        else logger.LogWarning("中文期刊：{Name} 这次没取成（{Why}），新取到 {Added} 篇", site.Name, error, added.Count);
    }

    /// <summary>首页偶尔会很慢，连不上就再试一次（只再试这一次）。</summary>
    private async Task<string> GetHomeAsync(string url, CancellationToken ct)
    {
        try { return await GetAsync(url, ct); }
        catch (Exception e) when (NetError(e, ct))
        {
            await Task.Delay(TimeSpan.FromSeconds(10), ct);
            return await GetAsync(url, ct);
        }
    }

    private async Task<string> GetAsync(string url, CancellationToken ct)
    {
        using var req = new HttpRequestMessage(HttpMethod.Get, url);
        req.Headers.UserAgent.ParseAdd("Mozilla/5.0 (compatible; HTLAB-Literature/1.0)");
        using var resp = await http.CreateClient("tools").SendAsync(req, HttpCompletionOption.ResponseHeadersRead, ct);
        resp.EnsureSuccessStatusCode();
        if (resp.Content.Headers.ContentLength is > 8_000_000) throw new HttpRequestException("页面太大");
        return await resp.Content.ReadAsStringAsync(ct);
    }

    /// <summary>从论文页里读出一篇论文；没有题目的不算（多半不是论文页，或者改版了）。</summary>
    internal static Paper? Parse(Site site, string doi, string url, string html)
    {
        string? title = null, date = null, online = null, desc = null;
        var authors = new List<string>();
        foreach (Match m in MetaTag().Matches(html))
        {
            var value = Clean(m.Groups[2].Value);
            if (value.Length == 0) continue;
            switch (m.Groups[1].Value.ToLowerInvariant())
            {
                case "citation_title": title ??= value; break;
                case "citation_author": if (authors.Count < 30) authors.Add(Cut(value, 100)); break;
                case "citation_date": date ??= value; break;
                case "citation_online_date": online ??= value; break;
                case "description": desc ??= value; break;
            }
        }
        if (title is null) return null;
        var abs = AbstractZh().Match(html) is { Success: true } a ? Clean(Tag().Replace(a.Groups[1].Value, " ")) : "";
        if (abs.Length < 20) abs = desc ?? "";
        var day = Day().Match(date ?? online ?? "") is { Success: true } d
            ? $"{d.Groups[1].Value}.{int.Parse(d.Groups[2].Value):00}.{int.Parse(d.Groups[3].Value):00}"
            : "";
        return new Paper(IdOf(doi), site.Id, site.Name, Cut(title, 500), authors, Cut(abs, 2000), day, url, doi);
    }

    /// <summary>按 DOI 算出来的编号：C + 12 位数字，同一篇每次算都一样。</summary>
    internal static string IdOf(string doi)
    {
        var hash = SHA256.HashData(Encoding.UTF8.GetBytes(doi.ToLowerInvariant()));
        return "C" + (BitConverter.ToUInt64(hash, 0) % 1_000_000_000_000UL).ToString("D12");
    }

    /// <summary>连不上、超时、读到一半断了：算这次没取成，不算程序出错。服务要停了的那种取消不算。</summary>
    private static bool NetError(Exception e, CancellationToken ct) =>
        e is HttpRequestException || e is IOException || (e is OperationCanceledException && !ct.IsCancellationRequested);

    private static string Clean(string s) => Spaces().Replace(WebUtility.HtmlDecode(s), " ").Trim();

    private static string Cut(string s, int max) => s.Length > max ? s[..max] : s;

    private async Task<State> LoadAsync(CancellationToken ct)
    {
        if (state is { } have) return have;
        await loadGate.WaitAsync(ct);
        try
        {
            if (state is { } again) return again;
            var loaded = new State();
            try
            {
                if (await storage.ExistsAsync(Key, ct))
                {
                    await using var file = await storage.OpenAsync(Key, ct);
                    loaded = await JsonSerializer.DeserializeAsync<State>(file, Json, ct) ?? new State();
                }
            }
            catch (Exception e) when (e is JsonException or IOException)
            {
                logger.LogWarning(e, "中文期刊：存着的那份读不出来，当作没有，重新取");
            }
            state = loaded;
            return loaded;
        }
        finally { loadGate.Release(); }
    }
}
