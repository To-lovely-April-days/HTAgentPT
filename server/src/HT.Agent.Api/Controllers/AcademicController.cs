using System.Text.Json;
using System.Text.RegularExpressions;
using HT.Agent.Application.Abstractions;
using HT.Agent.Domain;
using HT.Agent.Domain.Entities;
using HT.Agent.Infrastructure.Clients;
using HT.Agent.Infrastructure.Persistence;
using HT.Agent.Infrastructure.Services;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Caching.Memory;

namespace HT.Agent.Api.Controllers;

/// <summary>「学术发现」页（照客户设计稿「学术发现-所有订阅」「学术发现-期刊库」）：
/// 我的订阅——订期刊、学者、关键词，看它们新出的论文；AI 速览把订阅里最近的论文用中文讲一遍；
/// 期刊库——国际期刊、中国期刊两栏，找期刊、订期刊、看各刊新论文。论文都来自 OpenAlex；
/// 只有中国期刊里的化工学报、化工进展是每天从期刊官网取来的（CnJournalService，OpenAlex 里没有这两本）。
/// 卡片上的中文标题和中文要点是大模型翻的（打开页面后另外取，不拖慢列表）；收藏只自己看，点赞按公司计数。</summary>
[ApiController]
[Route("api/academic")]
[Authorize]
public partial class AcademicController(AppDbContext db, ICurrentUser me, AcademicClient oa, IRuntimeConfig config,
    IMemoryCache cache, IChatModelClient llm, JournalCoverService covers, CnJournalService cnJournals, ILogger<AcademicController> logger) : ControllerBase
{
    private const int PageSize = 12;
    private const int MaxSubs = 100;
    private static readonly SemaphoreSlim LlmGate = new(3, 3);

    /// <summary>期刊库默认列出的期刊：化工方向常看的，「国际期刊」「中国期刊」各一组（OpenAlex 编号）。</summary>
    private static readonly string[] IntlJournals =
    [
        "S149937609", "S33892871", "S147177414", "S202680183", "S2764466794", "S94212472",
        "S7407122749", "S150671403", "S166351637", "S97378760", "S69753523", "S1959426",
    ];
    private static readonly string[] CnJournals =
    [
        "S78268018", "S165997068", "S2500128275", "S62602987", "S177501576", "S2898348030",
        "S4210218186", "S120870440", "S138757394", "S2764488932", "S2764938866",
    ];

    public record Card(string WorkId, string Title, string? Source, string? SourceId, string Date, int Cited,
        List<string> Authors, string Abstract, string Url, string? Lang,
        bool Fav = false, bool Liked = false, int Likes = 0, string? ZhTitle = null, string? Gist = null, string? FullText = null);

    // ── 订阅 ──────────────────────────────────────────

    [HttpGet("subs")]
    public async Task<IActionResult> Subs(CancellationToken ct) =>
        Ok(await db.AcademicSubs.AsNoTracking().Where(s => s.UserId == me.UserId).OrderBy(s => s.CreatedAt)
            .Select(s => new { s.Id, s.Kind, s.Lang, s.Key, s.Name }).ToListAsync(ct));

    public record SubBody(string? Kind, string? Lang, string? Key, string? Name);

    /// <summary>订阅一个期刊（S…）、学者（A…）或关键词。订过的再订直接返回原来那条。</summary>
    [HttpPost("subs")]
    public async Task<IActionResult> AddSub([FromBody] SubBody b, CancellationToken ct)
    {
        var kind = b.Kind?.Trim() ?? "";
        var key = (b.Key ?? "").Trim();
        var name = (b.Name ?? "").Trim();
        if (kind == "keyword") { key = Regex.Replace(key, @"\s+", " "); name = key; }
        var ok = kind switch
        {
            "journal" => SourceId().IsMatch(key),
            "author" => AuthorId().IsMatch(key),
            "keyword" => key.Length is >= 2 and <= 60,
            _ => false,
        };
        if (!ok || name.Length is 0 or > 200) return BadRequest(new { message = "订阅的内容不对" });
        var lang = kind switch
        {
            "keyword" => Cjk().IsMatch(key) ? "zh" : "en",
            "author" => "en",
            _ => b.Lang == "zh" ? "zh" : "en",
        };
        var old = await db.AcademicSubs.FirstOrDefaultAsync(s => s.UserId == me.UserId && s.Kind == kind && s.Lang == lang && s.Key == key, ct);
        if (old is not null) return Ok(new { old.Id, old.Kind, old.Lang, old.Key, old.Name });
        if (await db.AcademicSubs.CountAsync(s => s.UserId == me.UserId, ct) >= MaxSubs)
            return BadRequest(new { message = $"最多订阅 {MaxSubs} 个，先取消几个不看的" });
        var sub = new AcademicSub { Id = Guid.NewGuid(), UserId = me.UserId, Kind = kind, Lang = lang, Key = key, Name = name, CreatedAt = DateTimeOffset.UtcNow };
        db.AcademicSubs.Add(sub);
        await db.SaveChangesAsync(ct);
        return Ok(new { sub.Id, sub.Kind, sub.Lang, sub.Key, sub.Name });
    }

    [HttpDelete("subs/{id:guid}")]
    public async Task<IActionResult> DeleteSub(Guid id, CancellationToken ct)
    {
        await db.AcademicSubs.Where(s => s.Id == id && s.UserId == me.UserId).ExecuteDeleteAsync(ct);
        return Ok();
    }

    /// <summary>订阅里新出的论文，最新的在前。sub=all 全部订阅一起看；或某一条订阅的编号。</summary>
    [HttpGet("feed")]
    public async Task<IActionResult> Feed([FromQuery] string? sub, [FromQuery] int page, CancellationToken ct)
    {
        page = Math.Clamp(page, 1, 50);
        var subs = await db.AcademicSubs.AsNoTracking().Where(s => s.UserId == me.UserId).ToListAsync(ct);
        if (Guid.TryParse(sub, out var sid)) subs = subs.Where(s => s.Id == sid).ToList();
        if (subs.Count == 0) return Ok(new { items = Array.Empty<Card>(), more = false });
        var (papers, failed) = await SubPapersAsync(subs, page, ct);
        if (failed && papers.Count == 0) return Ok(new { items = Array.Empty<Card>(), more = false, error = "论文库暂时连不上，过一会儿再看" });
        return Ok(new { items = await CardsAsync(papers, ct), more = papers.Count >= PageSize / 2 });
    }

    /// <summary>把订阅拆成几次查询（期刊一起查、学者一起查、关键词一个一个查），每页每次取几篇，合起来按日期排。</summary>
    private async Task<(List<AcademicClient.Paper> Papers, bool Failed)> SubPapersAsync(List<AcademicSub> subs, int page, CancellationToken ct)
    {
        var since = DateTime.UtcNow.AddYears(-2).ToString("yyyy-MM-dd");
        var queries = new List<(string Filter, string? Search)>();
        var journals = subs.Where(s => s.Kind == "journal").Select(s => s.Key).Distinct().ToList();
        if (journals.Count > 0) queries.Add(("primary_location.source.id:" + string.Join("|", journals), null));
        var authors = subs.Where(s => s.Kind == "author").Select(s => s.Key).Distinct().ToList();
        if (authors.Count > 0) queries.Add(("authorships.author.id:" + string.Join("|", authors), null));
        // 关键词一个词一次查（标题、摘要里要有这个词的每个字），查得准；超过 8 个的并成一次查
        var words = subs.Where(s => s.Kind == "keyword").Select(s => (s.Lang, Word: FilterSafe().Replace(s.Key, " ").Trim()))
            .Where(w => w.Word.Length >= 2).Distinct().ToList();
        foreach (var w in words.Take(8))
            queries.Add(($"language:{w.Lang},primary_location.source.type:journal,from_publication_date:{since},title_and_abstract.search:{w.Word}", null));
        foreach (var g in words.Skip(8).GroupBy(w => w.Lang))
            queries.Add(($"language:{g.Key},primary_location.source.type:journal,from_publication_date:{since},title_and_abstract.search:{string.Join("|", g.Select(w => w.Word))}", null));
        if (queries.Count == 0) return (new List<AcademicClient.Paper>(), false);
        var per = Math.Max(3, (int)Math.Ceiling((double)PageSize / queries.Count));
        var mailto = await config.GetStringAsync(ConfigKeys.OpenAlexMailto, "", ct);
        var key = "acad-feed:" + string.Join(";", queries.Select(q => q.Filter + "~" + q.Search)) + ":" + page;
        if (cache.TryGetValue(key, out List<AcademicClient.Paper>? hit) && hit is not null) return (hit, false);
        var failed = false;
        var lists = await Task.WhenAll(queries.Select(async q =>
        {
            try { return await oa.WorksAsync(q.Filter, q.Search, "publication_date:desc", page, per, mailto, ct); }
            catch (Exception e) when (e is not OperationCanceledException)
            {
                logger.LogWarning(e, "学术发现：订阅论文没取到（{Filter}）", q.Filter);
                failed = true;
                return new List<AcademicClient.Paper>();
            }
        }));
        var seen = new HashSet<string>();
        var papers = lists.SelectMany(l => l).Where(p => seen.Add(p.WorkId)).OrderByDescending(p => p.Date, StringComparer.Ordinal).ToList();
        if (!failed) cache.Set(key, papers, TimeSpan.FromMinutes(30));
        return (papers, failed);
    }

    // ── 期刊库 ──────────────────────────────────────────

    /// <summary>期刊库。scope=intl 国际期刊 / cn 中国期刊。
    /// 中国期刊不带词：从期刊官网取来的化工学报、化工进展，新的在前（还一篇没取到时，退回去显示在中国出版的那一组刊，并说明）；
    /// 中国期刊带词：这两本刊里对得上的排在第一页最前面，后面照旧是论文库里的。
    /// 不带词：这一栏常看期刊的新论文；带词：先给对得上的期刊（可订阅），再给近三年相关的论文；journal=S…：只看这本刊。</summary>
    [HttpGet("explore")]
    public async Task<IActionResult> Explore([FromQuery] string? scope, [FromQuery] string? q, [FromQuery] string? journal, [FromQuery] int page, CancellationToken ct)
    {
        page = Math.Clamp(page, 1, 50);
        var cn = scope == "cn";
        q = (q ?? "").Trim();
        if (q.Length > 100) q = q[..100];

        string? note = null;
        var localHits = new List<Card>();
        if (cn && journal is null)
        {
            var local = await cnJournals.PapersAsync(ct);
            if (q.Length == 0)
            {
                note = await CnNoteAsync(local.Count, ct);
                if (local.Count > 0)
                {
                    var slice = local.Skip((page - 1) * PageSize).Take(PageSize).Select(CnCard).ToList();
                    return Ok(new { journals = Array.Empty<object>(), items = await MarkAsync(slice, ct), more = local.Count > page * PageSize, note });
                }
            }
            else if (page == 1)
            {
                string word = q;
                localHits = local.Where(p => CnHit(p, word)).Take(PageSize).Select(CnCard).ToList();
            }
        }

        var mailto = await config.GetStringAsync(ConfigKeys.OpenAlexMailto, "", ct);
        string filter, sort;
        string? search = null;
        if (journal is not null && SourceId().IsMatch(journal)) { filter = "primary_location.source.id:" + journal; sort = "publication_date:desc"; }
        else if (q.Length > 0)
        {
            filter = $"primary_location.source.type:journal,primary_location.source.country_code:{(cn ? "cn" : "!cn")},from_publication_date:{DateTime.UtcNow.AddYears(-3):yyyy-MM-dd}";
            search = q;
            sort = "";
        }
        else { filter = "primary_location.source.id:" + string.Join("|", cn ? CnJournals : IntlJournals); sort = "publication_date:desc"; }

        var key = $"acad-explore:{filter}~{search}~{sort}:{page}";
        var journalsTask = q.Length > 0 && page == 1 && journal is null ? FindJournalsAsync(q, cn, mailto, ct) : Task.FromResult(new List<AcademicClient.Journal>());
        List<AcademicClient.Paper> papers;
        if (cache.TryGetValue(key, out List<AcademicClient.Paper>? hit) && hit is not null) papers = hit;
        else
        {
            try { papers = await oa.WorksAsync(filter, search, sort, page, PageSize, mailto, ct); }
            catch (Exception e) when (e is not OperationCanceledException)
            {
                logger.LogWarning(e, "学术发现：期刊库没取到");
                return Ok(new { journals = await journalsTask, items = await MarkAsync(localHits, ct), more = false, error = "论文库暂时连不上，过一会儿再看", note });
            }
            cache.Set(key, papers, TimeSpan.FromMinutes(30));
        }
        var found = await journalsTask;
        var items = await CardsAsync(papers, ct);
        if (localHits.Count > 0) items.InsertRange(0, await MarkAsync(localHits, ct));
        var mine = await db.AcademicSubs.AsNoTracking().Where(s => s.UserId == me.UserId && s.Kind == "journal").Select(s => s.Key).ToListAsync(ct);
        return Ok(new
        {
            journals = found.Select(j => new { j.Id, j.Name, j.Publisher, j.Works, subscribed = mine.Contains(j.Id) }),
            items,
            more = papers.Count >= PageSize,
            note,
        });
    }

    private static Card CnCard(CnJournalService.Paper p) =>
        new(p.Id, p.Title, p.Source, null, p.Date, 0, p.Authors, p.Abstract, p.Url, "zh");

    private static bool CnHit(CnJournalService.Paper p, string q) =>
        p.Title.Contains(q, StringComparison.OrdinalIgnoreCase) || p.Abstract.Contains(q, StringComparison.OrdinalIgnoreCase)
        || p.Authors.Any(a => a.Contains(q, StringComparison.OrdinalIgnoreCase));

    /// <summary>「中国期刊」顶上那句话：化工学报、化工进展从哪来、多久取一次；哪本这次没取成也照实说。count 是现在存着多少篇。</summary>
    private async Task<string> CnNoteAsync(int count, CancellationToken ct)
    {
        var status = await cnJournals.StatusAsync(ct);
        var names = string.Join("、", CnJournalService.Sites.Select(s => s.Name));
        var bad = status.Where(s => s.Error is not null).ToList();
        if (count == 0)
        {
            var why = bad.Count == 0 ? "每天取一次，刚更新完系统要等几分钟" : bad[0].Error;
            return $"{names}的论文还没从期刊官网取到（{why}），先显示在中国出版的其它期刊。";
        }
        var text = $"{names}每天从期刊官网取一次新论文，点开回官网看全文。";
        foreach (var s in bad)
        {
            var since = s.LastOk is { } ok ? ok.ToOffset(TimeSpan.FromHours(8)).ToString("M月d日") : "之前";
            text += $"{s.Name}这次没取成（{s.Error}），显示的是{since}取到的。";
        }
        return text;
    }

    private async Task<List<AcademicClient.Journal>> FindJournalsAsync(string q, bool cn, string? mailto, CancellationToken ct)
    {
        try { return await oa.JournalsAsync(q, cn, 6, mailto, ct); }
        catch (Exception e) when (e is not OperationCanceledException)
        {
            logger.LogInformation("学术发现：找期刊没找到（{Why}）", e.Message);
            return [];
        }
    }

    /// <summary>订阅学者时找人。</summary>
    [HttpGet("authors")]
    public async Task<IActionResult> Authors([FromQuery] string? q, CancellationToken ct)
    {
        q = (q ?? "").Trim();
        if (q.Length < 2) return Ok(Array.Empty<object>());
        try
        {
            var mailto = await config.GetStringAsync(ConfigKeys.OpenAlexMailto, "", ct);
            return Ok(await oa.AuthorsAsync(q.Length > 80 ? q[..80] : q, 8, mailto, ct));
        }
        catch (Exception e) when (e is not OperationCanceledException)
        {
            logger.LogInformation("学术发现：找学者没找到（{Why}）", e.Message);
            return Ok(Array.Empty<object>());
        }
    }

    /// <summary>期刊封面小图；没有就 404（前端显示刊名缩写）。</summary>
    [HttpGet("journal-cover/{id}")]
    public async Task<IActionResult> JournalCover(string id, CancellationToken ct)
    {
        if (!JournalCoverService.IsSourceId(id)) return NotFound();
        var img = await covers.GetAsync(id, ct);
        if (img is null) return NotFound();
        Response.Headers.CacheControl = "private, max-age=604800";
        return File(img, PaperCoverService.ContentType(img) ?? "image/jpeg");
    }

    // ── 收藏、点赞 ──────────────────────────────────────────

    public record MarkBody(Card? Card);

    /// <summary>收藏（fav）或点赞（like）。收藏时把卡片内容存下来，「我的收藏」直接用。</summary>
    [HttpPut("marks/{workId}/{kind}")]
    public async Task<IActionResult> Mark(string workId, string kind, [FromBody] MarkBody b, CancellationToken ct)
    {
        if (!MarkId().IsMatch(workId) || kind is not ("fav" or "like")) return BadRequest(new { message = "不对" });
        if (await db.PaperMarks.AnyAsync(m => m.UserId == me.UserId && m.WorkId == workId && m.Kind == kind, ct)) return Ok();
        var card = b.Card is { } c && c.WorkId == workId && !string.IsNullOrWhiteSpace(c.Title)
            ? c with
            {
                Fav = false, Liked = false, Likes = 0, Title = Cut(c.Title, 500), Abstract = Cut(c.Abstract ?? "", 900), Url = Cut(c.Url ?? "", 500),
                Gist = c.Gist is null ? null : Cut(c.Gist, 300), ZhTitle = c.ZhTitle is null ? null : Cut(c.ZhTitle, 300),
                Source = c.Source is null ? null : Cut(c.Source, 200), Date = Cut(c.Date ?? "", 20),
                FullText = c.FullText is { } f && f.StartsWith("http", StringComparison.OrdinalIgnoreCase) ? Cut(f, 500) : null,
                Authors = (c.Authors ?? []).Take(3).Select(a => Cut(a ?? "", 100)).ToList(),
            }
            : null;
        db.PaperMarks.Add(new PaperMark
        {
            Id = Guid.NewGuid(), UserId = me.UserId, CompanyId = me.CompanyId, WorkId = workId, Kind = kind,
            Title = Cut(card?.Title ?? workId, 500), Card = kind == "fav" && card is not null ? JsonSerializer.Serialize(card) : null,
            CreatedAt = DateTimeOffset.UtcNow,
        });
        try { await db.SaveChangesAsync(ct); }
        catch (DbUpdateException) { /* 同时点了两下，另一下已经存了 */ }
        return Ok();
    }

    [HttpDelete("marks/{workId}/{kind}")]
    public async Task<IActionResult> Unmark(string workId, string kind, CancellationToken ct)
    {
        await db.PaperMarks.Where(m => m.UserId == me.UserId && m.WorkId == workId && m.Kind == kind).ExecuteDeleteAsync(ct);
        return Ok();
    }

    /// <summary>我的收藏，最近收的在前。</summary>
    [HttpGet("favs")]
    public async Task<IActionResult> Favs([FromQuery] int page, CancellationToken ct)
    {
        page = Math.Clamp(page, 1, 200);
        var rows = await db.PaperMarks.AsNoTracking().Where(m => m.UserId == me.UserId && m.Kind == "fav")
            .OrderByDescending(m => m.CreatedAt).Skip((page - 1) * PageSize).Take(PageSize + 1).Select(m => new { m.WorkId, m.Title, m.Card }).ToListAsync(ct);
        var cards = new List<Card>();
        foreach (var r in rows.Take(PageSize))
        {
            Card? c = null;
            if (r.Card is not null) try { c = JsonSerializer.Deserialize<Card>(r.Card); } catch (JsonException) { }
            cards.Add(c ?? new Card(r.WorkId, r.Title, null, null, "", 0, [], "", $"https://openalex.org/{r.WorkId}", null));
        }
        return Ok(new { items = await MarkAsync(cards, ct), more = rows.Count > PageSize });
    }

    // ── 中文标题、中文要点 ──────────────────────────────────────────

    public record ZhBody(List<string>? Ids);

    /// <summary>给卡片配中文标题和一两句中文要点（大模型翻，一篇只翻一次，存 7 天）。一次最多 12 篇。</summary>
    [HttpPost("zh")]
    public async Task<IActionResult> Zh([FromBody] ZhBody b, CancellationToken ct)
    {
        var ids = (b.Ids ?? []).Where(id => WorkId().IsMatch(id)).Distinct().Take(PageSize).ToList();
        var result = new Dictionary<string, (string Title, string Gist)>();
        var todo = new List<AcademicClient.Paper>();
        foreach (var id in ids)
        {
            if (cache.TryGetValue("acad-zh:" + id, out (string, string) z)) result[id] = z;
            else if (cache.TryGetValue("acad-card:" + id, out AcademicClient.Paper? p) && p is not null) todo.Add(p);
        }
        if (todo.Count > 0)
        {
            await LlmGate.WaitAsync(ct);
            try
            {
                foreach (var (id, z) in await TranslateAsync(todo, ct))
                {
                    result[id] = z;
                    cache.Set("acad-zh:" + id, z, TimeSpan.FromDays(7));
                }
            }
            finally { LlmGate.Release(); }
        }
        return Ok(result.Select(kv => new { workId = kv.Key, title = kv.Value.Title, gist = kv.Value.Gist }));
    }

    private async Task<Dictionary<string, (string, string)>> TranslateAsync(List<AcademicClient.Paper> papers, CancellationToken ct)
    {
        var map = new Dictionary<string, (string, string)>();
        var input = string.Join("\n\n", papers.Select((p, i) =>
            $"[{i + 1}] 标题：{p.Title}\n摘要：{(p.Abstract.Length == 0 ? "（无）" : p.Abstract.Length > 700 ? p.Abstract[..700] : p.Abstract)}"));
        try
        {
            using var cts = CancellationTokenSource.CreateLinkedTokenSource(ct);
            cts.CancelAfter(TimeSpan.FromSeconds(90));
            var answer = await llm.CompleteAsync(
            [
                new ChatTurn("system", "你帮化工企业的工程师读学术论文。下面是几篇论文的标题和摘要。对每一篇：\n"
                    + "1. title：把标题译成通顺的中文（标题本来就是中文就照抄）。专业名词用国内化工行业的通行译法，化学式、缩写保留。\n"
                    + "2. gist：用中文一到两句话说清这篇做了什么、得到什么结果（有数字就带上），不超过 90 个字；没有摘要就回空字符串，不要编。\n"
                    + "只回 JSON 数组，比如 [{\"n\":1,\"title\":\"…\",\"gist\":\"…\"}]，不要别的话。"),
                new ChatTurn("user", input),
            ], cts.Token);
            var s = answer.IndexOf('[');
            var e = answer.LastIndexOf(']');
            if (s < 0 || e <= s) return map;
            using var doc = JsonDocument.Parse(answer[s..(e + 1)]);
            foreach (var x in doc.RootElement.EnumerateArray())
            {
                if (x.ValueKind != JsonValueKind.Object || !x.TryGetProperty("n", out var n) || !n.TryGetInt32(out var i) || i < 1 || i > papers.Count) continue;
                var title = x.TryGetProperty("title", out var t) && t.ValueKind == JsonValueKind.String ? t.GetString()!.Trim() : "";
                var gist = x.TryGetProperty("gist", out var g) && g.ValueKind == JsonValueKind.String ? g.GetString()!.Trim() : "";
                if (title.Length == 0 && gist.Length == 0) continue;
                map[papers[i - 1].WorkId] = (Cut(title, 300), Cut(gist, 300));
            }
        }
        catch (Exception e) when (e is not OperationCanceledException || !ct.IsCancellationRequested)
        {
            logger.LogInformation("学术发现：中文标题没翻出来（{Why}）", e.Message);
        }
        return map;
    }

    // ── AI 速览 ──────────────────────────────────────────

    public record BriefBody(bool Force);

    /// <summary>AI 速览：把订阅里最新的十几篇论文用中文讲一遍（先一句总括，再分条讲值得看的，每条标出处）。
    /// 一人一天一份，点「重新生成」才重写。</summary>
    [HttpPost("brief")]
    public async Task<IActionResult> Brief([FromBody] BriefBody? b, CancellationToken ct)
    {
        var today = DateTimeOffset.UtcNow.ToOffset(TimeSpan.FromHours(8)).ToString("yyyy-MM-dd");
        var key = $"acad-brief:{me.UserId}:{today}";
        if (b?.Force != true && cache.TryGetValue(key, out object? hit) && hit is not null) return Ok(hit);
        var subs = await db.AcademicSubs.AsNoTracking().Where(s => s.UserId == me.UserId).ToListAsync(ct);
        if (subs.Count == 0) return BadRequest(new { message = "先订阅几个期刊、学者或关键词，速览才有内容" });
        var (papers, _) = await SubPapersAsync(subs, 1, ct);
        papers = papers.Take(15).ToList();
        if (papers.Count == 0) return BadRequest(new { message = "订阅里暂时没取到新论文，过一会儿再试" });
        foreach (var p in papers) cache.Set("acad-card:" + p.WorkId, p, TimeSpan.FromDays(1));

        var input = string.Join("\n\n", papers.Select((p, i) =>
            $"[{i + 1}] {p.Source} · {p.Date}\n标题：{p.Title}\n摘要：{(p.Abstract.Length == 0 ? "（无）" : p.Abstract.Length > 600 ? p.Abstract[..600] : p.Abstract)}"));
        string text;
        await LlmGate.WaitAsync(ct);
        try
        {
            using var cts = CancellationTokenSource.CreateLinkedTokenSource(ct);
            cts.CancelAfter(TimeSpan.FromSeconds(120));
            text = (await llm.CompleteAsync(
            [
                new ChatTurn("system", "你是化工企业的文献助理。下面是这位工程师订阅的期刊、学者、关键词最近新出的论文（编号、来源、日期、标题、摘要）。"
                    + "用中文给他写今天的速览：第一行一句话说这批论文总体在讲什么；然后分 3 到 6 条，每条一行，以「- 」开头，"
                    + "讲一个值得看的发现、方法或趋势，能带数字就带，句末用 [编号] 标出处（可以标多篇）。"
                    + "只根据给的内容写，摘要里没有的不要补；不要客套话，不要标题，不要 Markdown 加粗。"),
                new ChatTurn("user", input),
            ], cts.Token)).Trim();
        }
        catch (Exception e) when (e is not OperationCanceledException || !ct.IsCancellationRequested)
        {
            logger.LogWarning(e, "学术发现：AI 速览没生成出来");
            return BadRequest(new { message = "大模型暂时没回应，过一会儿再点一次" });
        }
        finally { LlmGate.Release(); }
        if (text.Length == 0) return BadRequest(new { message = "大模型没写出内容，再点一次试试" });

        var result = new
        {
            date = today,
            text = text.Length > 3000 ? text[..3000] : text,
            refs = papers.Select((p, i) => new { n = i + 1, p.WorkId, p.Title, p.Source, p.Url }).ToList(),
        };
        cache.Set(key, (object)result, TimeSpan.FromHours(26));
        return Ok(result);
    }

    // ── 共用 ──────────────────────────────────────────

    /// <summary>论文 → 卡片：记下来（翻中文时要用），带上收藏、点赞、同事点赞数，已翻好的中文也带上。</summary>
    private async Task<List<Card>> CardsAsync(List<AcademicClient.Paper> papers, CancellationToken ct)
    {
        var cards = new List<Card>();
        foreach (var p in papers)
        {
            cache.Set("acad-card:" + p.WorkId, p, TimeSpan.FromDays(1));
            cards.Add(new Card(p.WorkId, p.Title, p.Source, p.SourceId, p.Date, p.Cited, p.Authors, p.Abstract, p.Url, p.Lang, FullText: p.FullText));
        }
        return await MarkAsync(cards, ct);
    }

    private async Task<List<Card>> MarkAsync(List<Card> cards, CancellationToken ct)
    {
        if (cards.Count == 0) return cards;
        var ids = cards.Select(c => c.WorkId).ToList();
        var marks = await db.PaperMarks.AsNoTracking().Where(m => m.CompanyId == me.CompanyId && ids.Contains(m.WorkId))
            .Select(m => new { m.WorkId, m.Kind, Mine = m.UserId == me.UserId }).ToListAsync(ct);
        return cards.Select(c =>
        {
            var zh = cache.TryGetValue("acad-zh:" + c.WorkId, out (string? Title, string? Gist) z) ? z : default;
            return c with
            {
                Fav = marks.Any(m => m.WorkId == c.WorkId && m.Kind == "fav" && m.Mine),
                Liked = marks.Any(m => m.WorkId == c.WorkId && m.Kind == "like" && m.Mine),
                Likes = marks.Count(m => m.WorkId == c.WorkId && m.Kind == "like"),
                ZhTitle = zh.Title ?? c.ZhTitle,
                Gist = zh.Gist ?? c.Gist,
            };
        }).ToList();
    }

    private static string Cut(string s, int max) => s.Length > max ? s[..max] : s;

    [GeneratedRegex(@"^S\d{2,12}$")]
    private static partial Regex SourceId();

    [GeneratedRegex(@"^A\d{2,12}$")]
    private static partial Regex AuthorId();

    [GeneratedRegex(@"^W\d{2,12}$")]
    private static partial Regex WorkId();

    /// <summary>能收藏、点赞的论文编号：OpenAlex 的（W…），或者从期刊官网取来的（C…，见 CnJournalService.IdOf）。</summary>
    [GeneratedRegex(@"^[WC]\d{2,12}$")]
    private static partial Regex MarkId();

    /// <summary>OpenAlex 筛选串里有特殊含义的符号（逗号分条件、竖线是「或」、冒号、引号），关键词里的换成空格。</summary>
    [GeneratedRegex(@"[,|:""!<>]+")]
    private static partial Regex FilterSafe();

    [GeneratedRegex(@"\p{IsCJKUnifiedIdeographs}")]
    private static partial Regex Cjk();
}
