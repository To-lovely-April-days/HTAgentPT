using System.Text.Json;
using HT.Agent.Application.Abstractions;
using HT.Agent.Application.Logic;
using HT.Agent.Domain;
using HT.Agent.Infrastructure.Clients;
using Microsoft.Extensions.Logging;

namespace HT.Agent.Infrastructure.Services;

/// <summary>「商机线索」：每天用系统自己的联网搜索，按关键词搜最近一个月的招标、采购、采购意向、环评公告，
/// 把搜到的标题和摘要交给模型判断是不是真线索、抽出谁要买、买什么、在哪、哪天发的，存成一张单子给销售看。
/// 不直接去招标网站取（它们不收程序的访问，见 LeadRules）；也不打开搜到的网页，只用搜索引擎给的标题和摘要，点开看原文是人去点。
/// 每天一轮（LeadWorker 到点来叫）：搜一次隔 5 秒，一轮最多判 150 条。存成一个文件（leads/leads.json），重启不用重搜。
/// 搜索引擎没回应、模型没判出来都记下原因，页面上照实说，已经找到的照旧显示。</summary>
public sealed class LeadService(SearxClient searx, IChatModelClient chat, IRuntimeConfig config, IFileStorage storage, ILogger<LeadService> logger)
{
    /// <summary>一条线索。Type 见 LeadRules.Types；Date 是公告日期（2026-12-03，没认出来是空）；SiteKind 是 official / aggregator / other。</summary>
    public sealed record Lead(string Id, string Type, string Title, string Buyer, string Item, string Region, string Date, string Budget,
        string Url, string Site, string SiteKind, string Keyword, DateTimeOffset FoundAt);

    /// <summary>上一轮的情况：LastOk 上次找成的时间，LastTry 上次去找的时间，Error 没找成的原因，Added 上一轮新找到几条，EnginesDown 没回应的搜索引擎。</summary>
    public sealed record RunStatus(DateTimeOffset? LastOk, DateTimeOffset? LastTry, string? Error, int Added, List<string> EnginesDown);

    private sealed class State
    {
        public List<Lead>? Leads { get; set; }
        /// <summary>判过的网页（不管是不是线索）：下次搜到不再判。</summary>
        public List<string>? Seen { get; set; }
        public RunStatus? Status { get; set; }
    }

    private const string Key = "leads/leads.json";
    private const int Keep = 600;
    private const int KeepSeen = 6000;
    /// <summary>一轮最多交给模型判这么多条；一次判这么多条。</summary>
    private const int MaxJudgePerRun = 150;
    private const int Batch = 12;
    private static readonly TimeSpan Every = TimeSpan.FromHours(20);
    private static readonly TimeSpan RetryAfter = TimeSpan.FromHours(2);
    /// <summary>手动点「现在找一次」，离上一次不到这么久就不找。</summary>
    public static readonly TimeSpan ManualGap = TimeSpan.FromMinutes(30);
    private static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web);

    private readonly SemaphoreSlim loadGate = new(1, 1);
    private readonly SemaphoreSlim runGate = new(1, 1);
    private volatile State? state;

    public bool Running => runGate.CurrentCount == 0;

    public async Task<bool> EnabledAsync(CancellationToken ct)
        => !(await config.GetStringAsync(ConfigKeys.LeadsEnabled, "on", ct)).Trim().Equals("off", StringComparison.OrdinalIgnoreCase);

    public async Task<IReadOnlyList<string>> KeywordsAsync(CancellationToken ct)
        => LeadRules.Keywords(await config.GetStringAsync(ConfigKeys.LeadsKeywords, "", ct));

    /// <summary>找到的线索，公告日期新的在前。</summary>
    public async Task<IReadOnlyList<Lead>> LeadsAsync(CancellationToken ct) => (await LoadAsync(ct)).Leads ?? [];

    public async Task<RunStatus> StatusAsync(CancellationToken ct) => (await LoadAsync(ct)).Status ?? new RunStatus(null, null, null, 0, []);

    /// <summary>到点了就找一轮：上次找成不到 20 小时的不找；上次没找成的，过 2 小时再试。返回这次有没有去找。</summary>
    public async Task<bool> RefreshIfDueAsync(CancellationToken ct)
    {
        if (!await EnabledAsync(ct)) return false;
        var st = (await LoadAsync(ct)).Status;
        if (st?.LastTry is { } tried && DateTimeOffset.UtcNow - tried < (st.Error is null ? Every : RetryAfter)) return false;
        return await RunOnceAsync(ct);
    }

    /// <summary>现在能不能手动找一轮：能就返回 null；正在找、或者离上一次不到半小时，返回原因。</summary>
    public async Task<string?> WhyNotNowAsync(CancellationToken ct)
    {
        if (!await EnabledAsync(ct)) return "商机线索在后台关着";
        if (Running) return "正在找，过一两分钟再来看";
        var st = (await LoadAsync(ct)).Status;
        if (st?.LastTry is { } tried && DateTimeOffset.UtcNow - tried < ManualGap)
            return $"刚找过（{(int)(DateTimeOffset.UtcNow - tried).TotalMinutes} 分钟前），半小时内不重复找";
        return null;
    }

    /// <summary>手动找一轮（要一两分钟）。先用 WhyNotNowAsync 看能不能找。</summary>
    public async Task RefreshNowAsync(CancellationToken ct)
    {
        if (await WhyNotNowAsync(ct) is null) await RunOnceAsync(ct);
    }

    private async Task<bool> RunOnceAsync(CancellationToken ct)
    {
        if (!await runGate.WaitAsync(0, ct)) return false;
        try { await RunAsync(ct); return true; }
        finally { runGate.Release(); }
    }

    private async Task RunAsync(CancellationToken ct)
    {
        var cur = await LoadAsync(ct);
        var leads = cur.Leads ?? [];
        var seen = new HashSet<string>(cur.Seen ?? []);
        foreach (var l in leads) seen.Add(l.Id);
        var titles = leads.Select(l => LeadRules.TitleKey(l.Title)).ToHashSet();
        var url = await config.GetStringAsync(ConfigKeys.SearxUrl, "http://searxng:8080", ct);
        var engines = await config.GetStringAsync(ConfigKeys.SearxEngines, AssistantService.DefaultSearxEngines, ct);
        var keywords = await KeywordsAsync(ct);
        var today = DateOnly.FromDateTime(DateTime.UtcNow.AddHours(8));     // 按北京时间算「今天」

        // 1. 搜：每个关键词 × 每种说法，只要最近一个月的
        var found = new List<(string Id, string Keyword, SearxClient.Hit Hit, string Host)>();
        var down = new HashSet<string>();
        var searched = 0;
        var searchFailed = 0;
        string? error = null;
        foreach (var (keyword, query) in LeadRules.Queries(keywords))
        {
            if (searched++ > 0) await Task.Delay(TimeSpan.FromSeconds(5), ct);
            try
            {
                var r = await searx.SearchWithStatusAsync(url, query, engines, 20, ct, "month");
                foreach (var (engine, _) in r.Failed) down.Add(engine);
                foreach (var hit in r.Hits)
                {
                    var host = LeadRules.HostOf(hit.Url);
                    if (host.Length == 0 || LeadRules.IsNoise(host)) continue;
                    var id = LeadRules.IdOf(hit.Url);
                    if (!seen.Add(id)) continue;
                    // 同一条公告别的网站已经收过了
                    if (!titles.Add(LeadRules.TitleKey(hit.Title))) continue;
                    found.Add((id, keyword, hit, host));
                }
            }
            catch (Exception e) when (e is HttpRequestException or JsonException || (e is OperationCanceledException && !ct.IsCancellationRequested))
            {
                searchFailed++;
                logger.LogWarning("商机线索：搜「{Query}」没成：{Why}", query, e.Message);
                // 连着都搜不成就是联网搜索本身不通，不往下试了
                if (searchFailed >= 4 && found.Count == 0) { error = "联网搜索连不上（" + LeadRules.Clip(e.Message, 100) + "）"; break; }
            }
        }
        if (error is null && searched > 0 && searchFailed == searched) error = "联网搜索每一次都没成";

        // 2. 判：官方网站的排前面，一轮最多判 MaxJudgePerRun 条，一批一批交给模型
        var todo = found.OrderBy(x => LeadRules.SiteKind(x.Host) == "official" ? 0 : 1).Take(MaxJudgePerRun).ToList();
        var picked = todo.Select(x => x.Id).ToHashSet();
        foreach (var left in found.Where(x => !picked.Contains(x.Id))) seen.Remove(left.Id);      // 这一轮没排上的，下一轮再判
        var added = new List<Lead>();
        var judgeFailed = 0;
        var now = DateTimeOffset.UtcNow;
        for (var at = 0; at < todo.Count; at += Batch)
        {
            var part = todo.Skip(at).Take(Batch).ToList();
            var items = part.Select((x, k) => new LeadRules.Candidate(k + 1, x.Hit.Title, x.Host, x.Hit.Snippet)).ToList();
            IReadOnlyList<LeadRules.Verdict> verdicts = [];
            try
            {
                var reply = await chat.CompleteAsync([new ChatTurn("system", LeadRules.JudgeSystem), new ChatTurn("user", LeadRules.JudgePrompt(items))], ct);
                verdicts = LeadRules.ParseVerdicts(reply, part.Count);
            }
            catch (Exception e) when (e is HttpRequestException or JsonException || (e is OperationCanceledException && !ct.IsCancellationRequested))
            {
                logger.LogWarning("商机线索：模型这一批没判成：{Why}", e.Message);
            }
            if (verdicts.Count == 0)
            {
                // 这一批没判出来：下一轮再判；连着两批都这样就是模型现在不行，不往下试了
                foreach (var x in part) seen.Remove(x.Id);
                if (++judgeFailed >= 2)
                {
                    foreach (var x in todo.Skip(at + Batch)) seen.Remove(x.Id);
                    error ??= "模型现在判不了（没回应，或者回的话读不懂）";
                    break;
                }
                continue;
            }
            var judged = verdicts.Select(v => v.N).ToHashSet();
            for (var i = 0; i < part.Count; i++)
            {
                var f = part[i];
                if (!judged.Contains(i + 1)) { seen.Remove(f.Id); continue; }      // 模型漏了这一条，下一轮再判
                var v = verdicts.First(x => x.N == i + 1);
                if (v.Type == "none") continue;
                var date = v.Date.Length > 0 ? v.Date : LeadRules.FindDate(f.Hit.Snippet);
                if (LeadRules.TooOld(date, today)) continue;
                added.Add(new Lead(f.Id, v.Type, LeadRules.Clip(f.Hit.Title, 160), v.Buyer, v.Item, v.Region, date, v.Budget,
                    f.Hit.Url, f.Host, LeadRules.SiteKind(f.Host), f.Keyword, now));
            }
        }

        // 3. 存：公告日期新的在前，没日期的按找到的时间排在它那天；太早的清掉
        var all = leads.Concat(added).Where(l => !LeadRules.TooOld(l.Date, today.AddDays(-30)))
            .OrderByDescending(l => l.Date.Length > 0 ? l.Date : l.FoundAt.ToOffset(TimeSpan.FromHours(8)).ToString("yyyy-MM-dd"), StringComparer.Ordinal)
            .ThenByDescending(l => l.FoundAt).Take(Keep).ToList();
        var prev = cur.Status;
        var next = new State
        {
            Leads = all,
            Seen = seen.Take(KeepSeen).ToList(),
            Status = new RunStatus(error is null ? now : prev?.LastOk, now, error, added.Count, down.OrderBy(x => x).ToList()),
        };
        using (var ms = new MemoryStream(JsonSerializer.SerializeToUtf8Bytes(next, Json)))
            await storage.SaveAtAsync(Key, ms, ct);
        state = next;
        if (error is null) logger.LogInformation("商机线索：搜了 {Searched} 次，新网页 {Found} 个，判出线索 {Added} 条，现在共 {Total} 条", searched, found.Count, added.Count, all.Count);
        else logger.LogWarning("商机线索：这一轮没找成（{Why}），新判出 {Added} 条", error, added.Count);
    }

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
                logger.LogWarning(e, "商机线索：存着的那份读不出来，当作没有，重新找");
            }
            state = loaded;
            return loaded;
        }
        finally { loadGate.Release(); }
    }
}
