using System.Text.Json;
using HT.Agent.Application.Abstractions;
using HT.Agent.Application.Logic;
using HT.Agent.Domain;
using HT.Agent.Infrastructure.Clients;
using Microsoft.Extensions.Logging;

namespace HT.Agent.Infrastructure.Services;

/// <summary>「商机线索」：每天用系统自己的联网搜索，按关键词搜最近一个月的招标、采购、采购意向、环评公告，
/// 把搜到的标题和摘要交给模型判断是不是真线索、抽出谁要买、买什么、在哪、哪天发的，存成一张单子给销售看。
/// 不直接去招标网站取（它们不收程序的访问，见 LeadRules）。判是不是线索只用搜索引擎给的标题和摘要；
/// 公告日期先从网址、标题、摘要里认，认不出来才打开那一个网页读它的发布日期（只为认日期，一轮最多开 60 个，不读正文给模型）。
/// 为什么要这么认真认日期：搜索引擎的「最近一个月」是按它自己记的网页时间筛的，十年前的旧公告照样混进来（用户 2026-12-30 发来的截图里就有一条）。
/// 公告日期超过 60 天的不收；都试过了还认不出日期的照样收，但标明没认出日期、排在最后，不当成新的。
/// 每天一轮（LeadWorker 到点来叫）：搜一次隔 5 秒，一轮最多判 150 条。存成一个文件（leads/leads.json），重启不用重搜。
/// 搜索引擎没回应、模型没判出来都记下原因，页面上照实说，已经找到的照旧显示。</summary>
public sealed class LeadService(SearxClient searx, WebFetcher fetcher, IChatModelClient chat, IRuntimeConfig config, IFileStorage storage, ILogger<LeadService> logger)
{
    /// <summary>一条线索。Type 见 LeadRules.Types；Date 是公告日期（2026-12-03，没认出来是空）；SiteKind 是 official / aggregator / other。
    /// DateBy 是日期从哪认的：url 网址 / text 标题和摘要 / page 原文 / none 都试过了没认出来；空的是还没核过（改这条规则之前存的，或者这一轮开网页的名额用完了），下一轮会核。</summary>
    public sealed record Lead(string Id, string Type, string Title, string Buyer, string Item, string Region, string Date, string Budget,
        string Url, string Site, string SiteKind, string Keyword, DateTimeOffset FoundAt, string? DateBy = null);

    /// <summary>上一轮的情况：LastOk 上次找成的时间，LastTry 上次去找的时间，Error 没找成的原因，Added 上一轮新找到几条，EnginesDown 没回应的搜索引擎，
    /// Dropped 上一轮因为公告日期太早没收、或者从已有的里清掉的条数。</summary>
    public sealed record RunStatus(DateTimeOffset? LastOk, DateTimeOffset? LastTry, string? Error, int Added, List<string> EnginesDown, int Dropped = 0);

    private sealed class State
    {
        public List<Lead>? Leads { get; set; }
        /// <summary>判过的网页（不管是不是线索）：下次搜到不再判。</summary>
        public List<string>? Seen { get; set; }
        public RunStatus? Status { get; set; }
        /// <summary>存的这些线索是按第几版认日期的规则核的。比 DateRulesNow 小，就把靠原文、靠摘要认的和没认出来的重新核一遍。</summary>
        public int DateRules { get; set; }
        /// <summary>存的这些线索是按第几版「给模型的说明」判的。比 JudgeRulesNow 小，就按新的说明重判一遍，不算线索的清掉。</summary>
        public int JudgeRules { get; set; }
    }

    /// <summary>给模型的说明（LeadRules.JudgeSystem）现在是第几版。改了说明、想让已存的线索重判一遍，就加一。
    /// 2：写明这家公司做什么，给装置配的催化剂、泵、备件，检修劳务，污水、射线这类装置，医院食品加油站的环评都不算（2026-12-30，用户贴回来的清单里有二十来条这样的）。</summary>
    private const int JudgeRulesNow = 2;

    /// <summary>认日期的规则现在是第几版。改了 LeadRules.PageDate 这类规则、想让已存的线索重新核一遍，就加一。
    /// 2：原文里「日期：」后面写的可能是打开网页的那一刻，要拿正文里别的日期对一下（2026-12-30）。
    /// 3：认论坛帖子的「发表于」和网页里夹带的 publishtime（2026-12-30）。</summary>
    private const int DateRulesNow = 3;

    private const string Key = "leads/leads.json";
    private const int Keep = 600;
    private const int KeepSeen = 6000;
    /// <summary>一轮最多交给模型判这么多条；一次判这么多条。</summary>
    private const int MaxJudgePerRun = 150;
    private const int Batch = 12;
    /// <summary>一轮里为了认日期最多打开这么多个新搜到的网页；复查已有的线索最多花这么久（没核完的下一回接着核）。</summary>
    private const int MaxOpenPerRun = 60;
    private static readonly TimeSpan RecheckBudget = TimeSpan.FromMinutes(8);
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

    /// <summary>到点了就找一轮：上次找成不到 20 小时的不找；上次没找成的，过 2 小时再试。返回这次有没有去找。
    /// 没到点、但已有的线索里有日期还没核过的，就只核日期、清掉太早的，不去搜。</summary>
    public async Task<bool> RefreshIfDueAsync(CancellationToken ct)
    {
        if (!await EnabledAsync(ct)) return false;
        var cur = await LoadAsync(ct);
        var st = cur.Status;
        if (st?.LastTry is { } tried && DateTimeOffset.UtcNow - tried < (st.Error is null ? Every : RetryAfter))
        {
            if (cur.DateRules < DateRulesNow || cur.JudgeRules < JudgeRulesNow || (cur.Leads ?? []).Any(l => string.IsNullOrEmpty(l.DateBy) || LeadRules.IsListing(l.Url, l.Title)))
                await RunOnceAsync(search: false, ct);
            return false;
        }
        return await RunOnceAsync(search: true, ct);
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

    /// <summary>手动找一轮（要几分钟）。先用 WhyNotNowAsync 看能不能找。</summary>
    public async Task RefreshNowAsync(CancellationToken ct)
    {
        if (await WhyNotNowAsync(ct) is null) await RunOnceAsync(search: true, ct);
    }

    private async Task<bool> RunOnceAsync(bool search, CancellationToken ct)
    {
        if (!await runGate.WaitAsync(0, ct)) return false;
        try { await RunAsync(search, ct); return true; }
        finally { runGate.Release(); }
    }

    /// <summary>打开原文读公告日期。打不开（要登录、被拦、超时、是 PDF、地址不对）、读不出来都返回空：这一步是顺带的，哪一个网页出什么岔子都不能让这一轮停下。
    /// 一个网页最多等 12 秒，只读前 40 万个字（发布时间都写在前面；整页几兆的拿去抽正文太慢）。</summary>
    private async Task<string> PageDateAsync(string url, DateOnly today, CancellationToken ct)
    {
        using var cts = CancellationTokenSource.CreateLinkedTokenSource(ct);
        cts.CancelAfter(TimeSpan.FromSeconds(12));
        try
        {
            var raw = await fetcher.FetchRawAsync(url, cts.Token);
            if (raw.Note is not null || raw.Html.Length == 0) return "";
            var html = raw.Html.Length > 400_000 ? raw.Html[..400_000] : raw.Html;
            return LeadRules.PageDate(html, WebText.Extract(LeadRules.Unwrap(html)).Text, today);
        }
        catch (Exception e) when (!ct.IsCancellationRequested)
        {
            logger.LogDebug("商机线索：打开 {Url} 读日期没成：{Why}", url, e.Message);
            return "";
        }
    }

    /// <summary>已有的线索里日期还没核过的（改规则之前存的，或者上一轮开网页的名额用完了的），核一遍：
    /// 网址里有日期就用网址的；标题写着前年或更早的年份就按那年算；不然打开原文读，读到了用原文的；都没有就保留原来的日期，原来也没有的记成「没认出来」。
    /// 最多花 RecheckBudget 这么久，没核完的原样留着下一回再核。返回核过的单子和核了几条。</summary>
    private async Task<(List<Lead> Leads, int Checked, int ByUrl, int ByPage, int Unknown)> RecheckAsync(IReadOnlyList<Lead> leads, DateOnly today, CancellationToken ct)
    {
        var started = DateTimeOffset.UtcNow;
        var list = new List<Lead>(leads.Count);
        int done = 0, byUrl = 0, byPage = 0, unknown = 0;
        foreach (var l in leads)
        {
            if (!string.IsNullOrEmpty(l.DateBy) || DateTimeOffset.UtcNow - started > RecheckBudget) { list.Add(l); continue; }
            done++;
            var g = LeadRules.GuessDate(l.Url, l.Title, null, null, today);
            if (g.By is "url" or "title") { byUrl++; list.Add(l with { Date = g.Date, DateBy = g.By }); continue; }
            if (done > 1) await Task.Delay(300, ct);
            var page = await PageDateAsync(l.Url, today, ct);
            // 原文说的发布日期比我们找到它的那天还晚：公告不可能是找到以后才发的，那是网页现填的时间或者后来改动的时间，不算数
            var foundDay = DateOnly.FromDateTime(l.FoundAt.UtcDateTime.AddHours(8));
            if (page.Length > 0 && DateOnly.ParseExact(page, "yyyy-MM-dd") > foundDay) page = "";
            if (page.Length > 0) { byPage++; list.Add(l with { Date = page, DateBy = "page" }); continue; }
            // 原来记的日期在今天以后（多半是把截止日期当成了公告日期）：不算数
            var had = DateOnly.TryParseExact(l.Date, "yyyy-MM-dd", out var old) && old <= today.AddDays(1) ? l.Date : "";
            var keep = had.Length > 0 ? had : g.Date;
            if (keep.Length == 0) unknown++;
            list.Add(l with { Date = keep, DateBy = keep.Length > 0 ? "text" : "none" });
        }
        return (list, done, byUrl, byPage, unknown);
    }

    /// <summary>给模型的说明改过以后，把已有的线索按新的说明重判一遍，判成不算线索的清掉。只有标题和网站可看（摘要没存）。
    /// 模型漏掉没判的那几条留着；哪一批模型没判出来就停下，Done 是假，下一回从头再判。Gone 是清掉的那些的标题。</summary>
    private async Task<(List<Lead> Leads, bool Done, List<string> Gone)> RejudgeAsync(IReadOnlyList<Lead> leads, CancellationToken ct)
    {
        var keep = new List<Lead>(leads.Count);
        var gone = new List<string>();
        for (var at = 0; at < leads.Count; at += Batch)
        {
            var part = leads.Skip(at).Take(Batch).ToList();
            IReadOnlyList<LeadRules.Verdict> verdicts = [];
            try
            {
                var items = part.Select((l, k) => new LeadRules.Candidate(k + 1, l.Title, l.Site, "")).ToList();
                var reply = await chat.CompleteAsync([new ChatTurn("system", LeadRules.JudgeSystem), new ChatTurn("user", LeadRules.JudgePrompt(items))], ct);
                verdicts = LeadRules.ParseVerdicts(reply, part.Count);
            }
            catch (Exception e) when (e is HttpRequestException or JsonException || (e is OperationCanceledException && !ct.IsCancellationRequested))
            {
                logger.LogWarning("商机线索：重判已有的线索，模型这一批没判成：{Why}", e.Message);
            }
            if (verdicts.Count == 0) { keep.AddRange(leads.Skip(at)); return (keep, false, gone); }
            var none = verdicts.Where(v => v.Type == "none").Select(v => v.N).ToHashSet();
            for (var i = 0; i < part.Count; i++)
            {
                if (none.Contains(i + 1)) gone.Add(LeadRules.Clip(part[i].Title, 30)); else keep.Add(part[i]);
            }
        }
        return (keep, true, gone);
    }

    /// <summary>search 为假时只整理已有的线索（清掉栏目页、核日期、清掉太早的、说明改过就重判），不去搜。</summary>
    private async Task RunAsync(bool search, CancellationToken ct)
    {
        var cur = await LoadAsync(ct);
        var stored = cur.Leads ?? [];
        // 认日期的规则改过：靠原文认的日期作废重认，靠摘要认的和没认出来的也再打开原文核一遍；网址、标题里认的不用动
        if (cur.DateRules < DateRulesNow)
            stored = stored.Select(l => l.DateBy switch
            {
                "page" => l with { Date = "", DateBy = null },
                "text" or "none" => l with { DateBy = null },
                _ => l,
            }).ToList();
        var seen = new HashSet<string>(cur.Seen ?? []);
        foreach (var l in stored) seen.Add(l.Id);          // 清掉的也留在「判过的」里，下次搜到不再收
        // 栏目页、汇总页不是线索：清掉（以前模型放进来的）
        var listing = stored.Count(l => LeadRules.IsListing(l.Url, l.Title));
        if (listing > 0)
        {
            stored = stored.Where(l => !LeadRules.IsListing(l.Url, l.Title)).ToList();
            logger.LogInformation("商机线索：清掉栏目页、汇总页 {N} 条", listing);
        }
        var titles = stored.Select(l => LeadRules.TitleKey(l.Title)).ToHashSet();
        var today = DateOnly.FromDateTime(DateTime.UtcNow.AddHours(8));     // 按北京时间算「今天」

        // 给模型的说明改过：已有的按新的说明重判一遍（放在核日期前面：判掉的就不用再打开原文了）
        var rejudged = cur.JudgeRules >= JudgeRulesNow || stored.Count == 0;
        if (!rejudged)
        {
            var (kept2, done, gone) = await RejudgeAsync(stored, ct);
            (stored, rejudged) = (kept2, done);
            logger.LogInformation("商机线索：按新的说明重判已有的线索{State}，不算线索清掉 {N} 条：{Titles}",
                done ? "" : "（模型中途没判出来，下一回接着判）", gone.Count, string.Join("；", gone));
        }
        var judgeRules = rejudged ? JudgeRulesNow : cur.JudgeRules;

        // 0. 已有的线索里日期还没核过的，先核一遍
        var (leads, rechecked, byUrl, byPage, unknown) = await RecheckAsync(stored, today, ct);
        if (rechecked > 0)
            logger.LogInformation("商机线索：复查了已有的 {N} 条的公告日期：按网址或标题认出 {Url} 条，打开原文认出 {Page} 条，还是没认出 {Unknown} 条",
                rechecked, byUrl, byPage, unknown);
        var prev = cur.Status;
        if (!search)
        {
            var kept = Sorted(leads, today);
            var cleared = leads.Count - kept.Count;
            var after = new State { DateRules = DateRulesNow, JudgeRules = judgeRules, Leads = kept, Seen = seen.Take(KeepSeen).ToList(), Status = (prev ?? new RunStatus(null, null, null, 0, [])) with { Dropped = cleared } };
            await SaveAsync(after, ct);
            logger.LogInformation("商机线索：这一回只核日期，清掉公告日期太早的 {Dropped} 条，现在共 {Total} 条", cleared, kept.Count);
            return;
        }

        var url = await config.GetStringAsync(ConfigKeys.SearxUrl, "http://searxng:8080", ct);
        var engines = await config.GetStringAsync(ConfigKeys.SearxEngines, AssistantService.DefaultSearxEngines, ct);
        var keywords = await KeywordsAsync(ct);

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
                    if (host.Length == 0 || LeadRules.IsNoise(host) || LeadRules.IsListing(hit.Url, hit.Title)) continue;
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
        var opened = 0;
        var tooOld = 0;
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
                // 公告日期：网址、标题里认不出来的，都打开原文读一下，原文读到了就用原文的，读不到才用摘要里写的。
                // 摘要里的日期不能全信：论坛的旧帖子页脚印着「现在几点」，会被搜索引擎抄进摘要（eiafans.com 一条 2020 年的帖子就这样被记成了 2026-12-21）。
                // 一轮最多开 MaxOpenPerRun 个；名额用完的先记成没核过，下一回再核
                var g = LeadRules.GuessDate(f.Hit.Url, f.Hit.Title, f.Hit.Snippet, v.Date, today);
                if (g.By is not ("url" or "title"))
                {
                    if (opened < MaxOpenPerRun)
                    {
                        if (opened++ > 0) await Task.Delay(300, ct);
                        var page = await PageDateAsync(f.Hit.Url, today, ct);
                        if (page.Length > 0) g = new LeadRules.DateGuess(page, "page");
                        else if (g.By.Length == 0) g = new LeadRules.DateGuess("", "none");
                    }
                    else g = g with { By = "" };
                }
                if (LeadRules.TooOld(g.Date, today)) { tooOld++; continue; }
                added.Add(new Lead(f.Id, v.Type, LeadRules.Clip(f.Hit.Title, 160), v.Buyer, v.Item, v.Region, g.Date, v.Budget,
                    f.Hit.Url, f.Host, LeadRules.SiteKind(f.Host), f.Keyword, now, g.By));
            }
        }

        // 3. 存：公告日期新的在前，没认出日期的排在最后；太早的清掉
        var all = Sorted(leads.Concat(added), today);
        var dropped = tooOld + (leads.Count + added.Count - all.Count);
        var next = new State
        {
            DateRules = DateRulesNow,
            JudgeRules = judgeRules,
            Leads = all,
            Seen = seen.Take(KeepSeen).ToList(),
            Status = new RunStatus(error is null ? now : prev?.LastOk, now, error, added.Count, down.OrderBy(x => x).ToList(), dropped),
        };
        await SaveAsync(next, ct);
        if (error is null)
            logger.LogInformation("商机线索：搜了 {Searched} 次，新网页 {Found} 个，判出线索 {Added} 条（其中没认出日期 {NoDate} 条，为认日期打开原文 {Opened} 个），公告日期太早没收或清掉 {Dropped} 条，现在共 {Total} 条",
                searched, found.Count, added.Count, added.Count(l => l.Date.Length == 0), opened, dropped, all.Count);
        else logger.LogWarning("商机线索：这一轮没找成（{Why}），新判出 {Added} 条", error, added.Count);
    }

    /// <summary>要留下的线索，排好：公告日期新的在前，没认出日期的排在最后（按找到的时间）；已有的里公告日期太早的清掉，最多留 Keep 条。</summary>
    private static List<Lead> Sorted(IEnumerable<Lead> leads, DateOnly today)
        => leads.Where(l => !LeadRules.TooOld(l.Date, today.AddDays(-30)))
            .OrderByDescending(l => l.Date.Length > 0)
            .ThenByDescending(l => l.Date, StringComparer.Ordinal)
            .ThenByDescending(l => l.FoundAt).Take(Keep).ToList();

    private async Task SaveAsync(State next, CancellationToken ct)
    {
        using (var ms = new MemoryStream(JsonSerializer.SerializeToUtf8Bytes(next, Json)))
            await storage.SaveAtAsync(Key, ms, ct);
        state = next;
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
