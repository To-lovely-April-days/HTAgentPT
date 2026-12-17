using System.Text.Json;
using System.Text.RegularExpressions;
using HT.Agent.Application.Abstractions;
using HT.Agent.Domain;
using HT.Agent.Infrastructure.Clients;
using HT.Agent.Infrastructure.Persistence;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Caching.Memory;

namespace HT.Agent.Api.Controllers;

/// <summary>首页「为你推荐」：本人选的兴趣方向（「你最近在做什么？」那个框）和按方向推的近期论文（OpenAlex）。</summary>
[ApiController]
[Route("api/discover")]
[Authorize]
public partial class DiscoverController(AppDbContext db, ICurrentUser me, LiteratureClient lit, IRuntimeConfig config,
    IMemoryCache cache, ILogger<DiscoverController> logger) : ControllerBase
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

    /// <summary>按方向推论文，一页 12 篇。同样几个方向的人共用 6 小时缓存，论文库不会被同一个问题反复查。</summary>
    [HttpGet("recommend")]
    public async Task<IActionResult> Recommend([FromQuery] int page, CancellationToken ct)
    {
        page = Math.Clamp(page, 1, 20);
        var raw = await db.Users.AsNoTracking().Where(u => u.Id == me.UserId).Select(u => u.Interests).FirstOrDefaultAsync(ct);
        var names = Parse(raw);
        var topics = Catalog.Where(t => names.Contains(t.Name)).ToList();
        if (topics.Count == 0) topics = Catalog.Where(t => t.Tab == "查机理").ToList();

        var key = "discover:" + string.Join("|", topics.Select(t => t.Name).Order()) + ":" + page;
        if (cache.TryGetValue(key, out List<Rec>? hit) && hit is not null)
            return Ok(new { items = hit, more = hit.Count >= PageSize });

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
                var got = await lit.RecentPapersAsync(t.Query, page, per, mailto, ct);
                return got.Select(p => new Rec(CleanTitle(p.Title), t.Name, p.Meta, p.Url)).ToList();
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

        if (failed == chosen.Count) return Ok(new { items, more = false, error = "论文库暂时连不上，过一会儿再看" });
        cache.Set(key, items, TimeSpan.FromHours(6));
        return Ok(new { items, more = items.Count >= PageSize });
    }

    /// <summary>一篇推荐：标题、按哪个方向推的、出处（期刊 · 年份 · 被引）、链接。</summary>
    public record Rec(string Title, string Tag, string Meta, string Url);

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
