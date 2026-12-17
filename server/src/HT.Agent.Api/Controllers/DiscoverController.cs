using System.Text.Json;
using System.Text.RegularExpressions;
using HT.Agent.Application.Abstractions;
using HT.Agent.Domain;
using HT.Agent.Infrastructure.Clients;
using HT.Agent.Infrastructure.Persistence;
using HT.Agent.Infrastructure.Services;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Caching.Memory;

namespace HT.Agent.Api.Controllers;

/// <summary>首页「为你推荐」：按这个人自己的情况推近期论文（OpenAlex）——助手记下的他在做的事（长期记忆）排在前面，
/// 再加上他选的兴趣方向（「你最近在做什么？」那个框）。卡片上的图是论文里的真图（PaperCoverService）。
/// 每页还穿插 4 份公司资料：按同样的方向在公司资料库里找（走问答的检索，权限一样），封面是资料第一页。</summary>
[ApiController]
[Route("api/discover")]
[Authorize]
public partial class DiscoverController(AppDbContext db, ICurrentUser me, LiteratureClient lit, IRuntimeConfig config,
    IMemoryCache cache, IChatModelClient llm, PaperCoverService covers, IRetrievalService retrieval, IDocumentService docs,
    ILogger<DiscoverController> logger) : ControllerBase
{
    /// <summary>一个兴趣方向：属于哪一栏、哪一组，名字，去论文库查的英文关键词。</summary>
    public record Topic(string Tab, string Group, string Name, string Query);

    /// <summary>方向目录。「查机理」一栏照设计稿；其余几栏是按同样的粒度补的。</summary>
    public static readonly Topic[] Catalog =
    [
        new("查机理", "反应与催化机理", "动力学", "reaction kinetics chemical reactor"),
        new("查机理", "反应与催化机理", "失活", "catalyst deactivation"),
        new("查机理", "反应与催化机理", "副反应路径", "side reaction pathway selectivity"),
        new("查机理", "反应与催化机理", "催化剂匹配", "catalyst screening selection"),
        new("查机理", "传递与分离原理", "传热/传质限制", "heat and mass transfer limitation reactor"),
        new("查机理", "传递与分离原理", "塔器水力学", "distillation column tray hydraulics"),
        new("查机理", "传递与分离原理", "膜/吸附/萃取机理", "membrane adsorption extraction separation mechanism"),
        new("查机理", "设备失效机理", "腐蚀", "corrosion chemical process equipment"),
        new("查机理", "设备失效机理", "疲劳", "fatigue failure pressure vessel"),
        new("查机理", "设备失效机理", "蠕变", "creep high temperature equipment"),
        new("查机理", "设备失效机理", "冲蚀", "erosion pipeline elbow"),
        new("查机理", "设备失效机理", "密封失效", "mechanical seal failure"),
        new("查机理", "标准与规程条款", "GB/HG/API/ASME", "pressure vessel design code ASME API"),
        new("查机理", "标准与规程条款", "内部操作规程", "standard operating procedure process safety"),
        new("查机理", "标准与规程条款", "安全联锁逻辑", "safety instrumented system interlock"),

        new("算参数", "物性与热力学", "物性估算", "thermophysical property estimation"),
        new("算参数", "物性与热力学", "相平衡", "vapor liquid equilibrium"),
        new("算参数", "物性与热力学", "反应热", "reaction enthalpy calorimetry"),
        new("算参数", "反应器与换热", "反应器设计", "chemical reactor design scale-up"),
        new("算参数", "反应器与换热", "换热计算", "heat exchanger design"),
        new("算参数", "反应器与换热", "搅拌混合", "stirred tank mixing"),
        new("算参数", "流体与管道", "管道压降", "pipe pressure drop two-phase flow"),
        new("算参数", "流体与管道", "泵与压缩机", "centrifugal pump compressor performance"),
        new("算参数", "流体与管道", "安全泄放", "pressure relief valve sizing"),

        new("诊异常", "工艺异常", "飞温失控", "thermal runaway reaction"),
        new("诊异常", "工艺异常", "转化率下降", "conversion decline catalyst reactor"),
        new("诊异常", "工艺异常", "堵塞结焦", "fouling coking"),
        new("诊异常", "设备异常", "泄漏", "leak detection chemical plant"),
        new("诊异常", "设备异常", "振动", "vibration fault diagnosis rotating machinery"),
        new("诊异常", "设备异常", "仪表故障", "sensor fault detection process"),

        new("优运行", "能耗与收率", "节能降耗", "energy saving chemical process"),
        new("优运行", "能耗与收率", "热集成", "heat integration pinch analysis"),
        new("优运行", "能耗与收率", "收率提升", "yield improvement process optimization"),
        new("优运行", "控制与调度", "先进控制", "model predictive control chemical process"),
        new("优运行", "控制与调度", "软测量", "soft sensor chemical process"),
        new("优运行", "控制与调度", "生产排产", "production scheduling chemical plant"),

        new("出文件", "设计文件", "工艺包", "process design basis"),
        new("出文件", "设计文件", "HAZOP分析", "HAZOP analysis"),
        new("出文件", "设计文件", "设备选型", "equipment selection chemical plant"),
        new("出文件", "设计文件", "安全评价", "process safety risk assessment"),
    ];

    private static readonly string[] Tabs = ["查机理", "算参数", "诊异常", "优运行", "出文件"];
    private const int PageSize = 12;

    /// <summary>方向目录，按栏、组排好。</summary>
    [HttpGet("topics")]
    public IActionResult Topics() => Ok(Tabs.Select(t => new
    {
        name = t,
        groups = Catalog.Where(x => x.Tab == t).GroupBy(x => x.Group)
            .Select(g => new { name = g.Key, tags = g.Select(x => x.Name).ToList() }).ToList()
    }));

    /// <summary>本人选过的方向。picked=false：还没选过，首页弹「你最近在做什么？」。</summary>
    [HttpGet("interests")]
    public async Task<IActionResult> GetInterests(CancellationToken ct)
    {
        var raw = await db.Users.AsNoTracking().Where(u => u.Id == me.UserId).Select(u => u.Interests).FirstOrDefaultAsync(ct);
        return Ok(new { picked = raw != null, interests = Parse(raw) });
    }

    public record InterestsBody(List<string>? Interests);

    /// <summary>保存方向；空的也存（= 点了「跳过」，以后不再弹）。</summary>
    [HttpPut("interests")]
    public async Task<IActionResult> PutInterests([FromBody] InterestsBody b, CancellationToken ct)
    {
        var names = (b.Interests ?? []).Where(n => Catalog.Any(t => t.Name == n)).Distinct().Take(60).ToList();
        var json = JsonSerializer.Serialize(names);
        await db.Users.Where(u => u.Id == me.UserId).ExecuteUpdateAsync(x => x.SetProperty(u => u.Interests, json), ct);
        return Ok(new { interests = names });
    }

    /// <summary>推论文，一页 12 篇。方向：先是从这个人的记忆里读出来的（最多 3 个），再是他选的方向；都没有就用「查机理」那一栏。
    /// 同样几个方向共用 6 小时缓存，论文库不会被同一个问题反复查。</summary>
    [HttpGet("recommend")]
    public async Task<IActionResult> Recommend([FromQuery] int page, CancellationToken ct)
    {
        page = Math.Clamp(page, 1, 20);
        var raw = await db.Users.AsNoTracking().Where(u => u.Id == me.UserId).Select(u => u.Interests).FirstOrDefaultAsync(ct);
        var names = Parse(raw);
        var topics = (await MemoryTopicsAsync(ct)).Concat(Catalog.Where(t => names.Contains(t.Name))).ToList();
        if (topics.Count == 0) topics = Catalog.Where(t => t.Tab == "查机理").ToList();

        // 公司资料每页穿插 4 份，和论文同时去找（检索用数据库，论文只走网络，互不影响）
        async Task<List<Rec>> PageDocsAsync()
        {
            try { return (await CompanyDocsAsync(topics, ct)).Skip((page - 1) * DocsPerPage).Take(DocsPerPage).ToList(); }
            catch (Exception e) when (e is not OperationCanceledException)
            {
                logger.LogWarning(e, "为你推荐：公司资料没取到");
                return [];
            }
        }
        var docsTask = PageDocsAsync();
        var key = "discover:" + string.Join("|", topics.Select(t => t.Name + "=" + t.Query).Order()) + ":" + page;
        if (cache.TryGetValue(key, out List<Rec>? hit) && hit is not null)
            return Ok(new { items = Mix(hit, await docsTask), more = hit.Count >= PageSize });

        // 方向多时每页轮着取 6 个，每个取几篇，交错排开，标题一样的只留一篇
        var chosen = topics.Count <= 6 ? topics
            : Enumerable.Range(0, 6).Select(i => topics[((page - 1) * 6 + i) % topics.Count]).Distinct().ToList();
        var per = Math.Max(2, (int)Math.Ceiling((double)PageSize / chosen.Count));
        var mailto = await config.GetStringAsync(ConfigKeys.OpenAlexMailto, "", ct);
        var failed = 0;
        var lists = await Task.WhenAll(chosen.Select(async t =>
        {
            try
            {
                // 多取一倍，拿得到论文图的（Elsevier、Springer Nature、有开放 PDF 的）排前面
                var got = await lit.RecentPapersAsync(t.Query, page, per * 2, mailto, ct);
                return got.Select(p => new Rec(CleanTitle(p.Title), t.Name, p.Meta, p.Url,
                        p.WorkId is { } w && PaperCoverService.IsWorkId(w) && PaperCoverService.Likely(p.Url, p.HasPdf) ? $"/api/discover/cover/{w}" : null))
                    .OrderBy(r => r.Cover is null).Take(per).ToList();
            }
            catch (Exception e) when (e is not OperationCanceledException)
            {
                logger.LogWarning(e, "为你推荐：查「{Topic}」没查到", t.Name);
                Interlocked.Increment(ref failed);
                return new List<Rec>();
            }
        }));
        var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        var items = new List<Rec>();
        for (var i = 0; items.Count < PageSize && lists.Any(l => i < l.Count); i++)
            foreach (var l in lists)
                if (i < l.Count && items.Count < PageSize && l[i].Title.Length > 0 && seen.Add(l[i].Title)) items.Add(l[i]);

        var companyDocs = await docsTask;
        if (failed == chosen.Count) return Ok(new { items = Mix(items, companyDocs), more = false, error = "论文库暂时连不上，过一会儿再看" });
        cache.Set(key, items, TimeSpan.FromHours(6));
        return Ok(new { items = Mix(items, companyDocs), more = items.Count >= PageSize });
    }

    /// <summary>公司资料穿插在论文里：第 2、5、8、11 张。</summary>
    private static List<Rec> Mix(List<Rec> papers, List<Rec> companyDocs)
    {
        if (companyDocs.Count == 0) return papers;
        var list = new List<Rec>(papers);
        for (var i = 0; i < companyDocs.Count; i++) list.Insert(Math.Min(1 + i * 3, list.Count), companyDocs[i]);
        return list;
    }

    private const int DocsPerPage = 4;

    /// <summary>按这个人的方向在公司资料库里找资料（最多 16 份，每页放 4 份）：走问答用的检索，密级、可见范围和问答一样过滤；
    /// 每个方向取最接近的几份（不卡问答的相关度门槛，推荐不是答题，要保证有公司资料露出来），越相关越靠前。
    /// 不要自己传的、自动维护的条目（故障案例这些）。按人缓存一小时。</summary>
    private async Task<List<Rec>> CompanyDocsAsync(List<Topic> topics, CancellationToken ct)
    {
        var key = $"discover-docs:{me.UserId}:" + string.Join("|", topics.Select(t => t.Name).Order());
        if (cache.TryGetValue(key, out List<Rec>? hit) && hit is not null) return hit;
        var found = new List<(Guid DocId, string Tag, double Score)>();
        foreach (var t in topics.Take(6))
        {
            try
            {
                var r = await retrieval.RetrieveAsync(new RetrievalRequest(t.Tab == "记忆" ? t.Name : $"{t.Group} {t.Name}", AllowBelowThreshold: true), ct);
                found.AddRange(r.Chunks.Select(c => (c.DocId, t.Name, c.RerankScore)));
            }
            catch (Exception e) when (e is not OperationCanceledException)
            {
                logger.LogInformation("为你推荐：在公司资料里找「{Topic}」没找成（{Why}）", t.Name, e.Message);
            }
        }
        var best = found.GroupBy(f => f.DocId).Select(g => g.MaxBy(x => x.Score)).OrderByDescending(x => x.Score).ToList();
        var ids = best.Select(b => b.DocId).ToList();
        var rows = await db.Documents.AsNoTracking()
            .Where(d => ids.Contains(d.Id) && !d.FileKey.StartsWith("virtual:") && d.UploadedById != me.UserId
                        && d.DeletedAt == null && d.SupersededAt == null && !d.IsWithdrawn)
            .Select(d => new
            {
                d.Id, d.Title, d.FileName,
                Cat = d.Metadata == null ? null : d.Metadata.DocCategory,
                Customer = d.Metadata == null ? null : d.Metadata.CustomerName,
                Year = d.Metadata == null ? (int?)null : d.Metadata.Year,
            }).ToListAsync(ct);
        var byId = rows.ToDictionary(r => r.Id);
        var list = best.Where(b => byId.ContainsKey(b.DocId)).Take(4 * DocsPerPage).Select(b =>
        {
            var d = byId[b.DocId];
            var meta = string.Join(" · ", new[] { "公司资料", d.Cat, d.Customer, d.Year is > 0 ? d.Year.ToString() : null }.Where(s => !string.IsNullOrWhiteSpace(s)));
            var cover = PaperCoverService.CanRenderDoc(d.FileName) ? $"/api/discover/doc-cover/{d.Id}" : null;
            return new Rec(d.Title, b.Tag, meta, "", cover, "doc", d.Id, d.FileName);
        }).ToList();
        cache.Set(key, list, TimeSpan.FromHours(1));
        return list;
    }

    /// <summary>公司资料的封面：资料第一页。先过下载口的权限校验（和打开原件同一套），第一次转图，之后直接取。</summary>
    [HttpGet("doc-cover/{docId:guid}")]
    public async Task<IActionResult> DocCover(Guid docId, CancellationToken ct)
    {
        var (content, fileName, _) = await docs.DownloadAsync(docId, ct);
        await using (content)
        {
            var img = await covers.DocCoverAsync(docId, fileName, async c =>
            {
                using var ms = new MemoryStream();
                await content.CopyToAsync(ms, c);
                return ms.ToArray();
            }, ct);
            if (img is null) return NotFound();
            Response.Headers.CacheControl = "private, max-age=86400";
            return File(img, "image/jpeg");
        }
    }

    /// <summary>一张推荐卡：标题、按哪个方向推的、出处（期刊 · 年份 · 被引，或「公司资料 · 类别 · 客户 · 年份」）、链接、封面图地址（拿不到图的是 null）。
    /// Kind：paper 论文（点开去原文）/ doc 公司资料（点开在平台里看，DocId、FileName 给预览用）。</summary>
    public record Rec(string Title, string Tag, string Meta, string Url, string? Cover, string Kind = "paper", Guid? DocId = null, string? FileName = null);

    /// <summary>卡片上的论文图：论文里最大的一张插图，没有就是第一页上半截。第一次要下全文，慢一点；做好的存着。</summary>
    [HttpGet("cover/{id}")]
    public async Task<IActionResult> Cover(string id, CancellationToken ct)
    {
        if (!PaperCoverService.IsWorkId(id)) return NotFound();
        var img = await covers.GetAsync(id, ct);
        if (img is null) return NotFound();
        Response.Headers.CacheControl = "private, max-age=604800";
        return File(img, PaperCoverService.ContentType(img) ?? "image/jpeg");
    }

    /// <summary>从助手记下的这个人在做的事（长期记忆）里读出最多 3 个文献方向：中文短标签 + 英文检索词。
    /// 记忆没变就用上次读的（缓存一天）；没有记忆、模型不通都当没有，照样按选的方向推。</summary>
    private async Task<List<Topic>> MemoryTopicsAsync(CancellationToken ct)
    {
        var mems = await db.UserMemories.AsNoTracking().Where(m => m.UserId == me.UserId)
            .OrderByDescending(m => m.UpdatedAt).Take(30).Select(m => m.Text).ToListAsync(ct);
        if (mems.Count == 0) return [];
        var text = string.Join("\n", mems.Select(m => "- " + (m.Length > 200 ? m[..200] : m)));
        var key = "discover-mem:" + Convert.ToHexString(System.Security.Cryptography.SHA256.HashData(System.Text.Encoding.UTF8.GetBytes(text)))[..24];
        if (cache.TryGetValue(key, out List<Topic>? hit) && hit is not null) return hit;
        var list = new List<Topic>();
        try
        {
            using var cts = CancellationTokenSource.CreateLinkedTokenSource(ct);
            cts.CancelAfter(TimeSpan.FromSeconds(25));
            var answer = await llm.CompleteAsync(
            [
                new ChatTurn("system", "你帮一位化工企业的员工挑他会想看的学术论文方向。下面是助手记下的关于他的事（在做的项目、设备、工艺、客户、偏好）。"
                    + "从里面读出他眼下真正在做的技术方向，最多 3 个，越具体越好（比如具体的反应、设备、物料、工况），只取和化工技术有关的；"
                    + "客户名、人名、价格这类不要。每个方向给一个中文短标签（2 到 8 个字）和一串去英文论文库检索用的英文关键词（3 到 6 个词）。"
                    + "只回 JSON 数组，比如 [{\"tag\":\"加氢釜放大\",\"query\":\"hydrogenation reactor scale-up mass transfer\"}]；读不出就回 []。"),
                new ChatTurn("user", text),
            ], cts.Token);
            var s = answer.IndexOf('[');
            var e = answer.LastIndexOf(']');
            if (s >= 0 && e > s)
            {
                using var doc = JsonDocument.Parse(answer[s..(e + 1)]);
                foreach (var x in doc.RootElement.EnumerateArray())
                {
                    if (x.ValueKind != JsonValueKind.Object) continue;
                    var tag = x.TryGetProperty("tag", out var t) && t.ValueKind == JsonValueKind.String ? t.GetString()!.Trim() : "";
                    var q = x.TryGetProperty("query", out var qq) && qq.ValueKind == JsonValueKind.String ? qq.GetString()!.Trim() : "";
                    if (tag.Length is 0 or > 12 || q.Length is < 3 or > 120) continue;
                    list.Add(new Topic("记忆", "记忆", tag, q));
                    if (list.Count == 3) break;
                }
            }
        }
        catch (Exception e) when (e is not OperationCanceledException || !ct.IsCancellationRequested)
        {
            logger.LogInformation("为你推荐：从记忆里读方向没读出来（{Why}）", e.Message);
            return [];
        }
        cache.Set(key, list, TimeSpan.FromDays(1));
        return list;
    }

    private static List<string> Parse(string? raw)
    {
        if (string.IsNullOrWhiteSpace(raw)) return [];
        try { return JsonSerializer.Deserialize<List<string>>(raw) ?? []; } catch (JsonException) { return []; }
    }

    /// <summary>论文库的标题里偶尔带 &lt;i&gt;、&lt;sub&gt; 这类标记，去掉。</summary>
    private static string CleanTitle(string t) => Tags().Replace(t, "").Trim();

    [GeneratedRegex("<[^>]+>")]
    private static partial Regex Tags();
}
