using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using HT.Agent.Application.Abstractions;
using HT.Agent.Application.Logic;
using HT.Agent.Domain;
using HT.Agent.Domain.Entities;
using HT.Agent.Infrastructure.Persistence;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging;

namespace HT.Agent.Infrastructure.Services;

/// <summary>PPT 模板库：导入系统自带的模板、管理员上传的模板，在沙箱里分析每页类型（htppt.analyze）、
/// 在 office 容器里转每页缩略图；做 PPT 时在沙箱里套模板（htppt.build）。</summary>
public sealed class PptTemplateService(AppDbContext db, IFileStorage storage, Clients.SandboxClient sandbox, Clients.OfficeCheckClient office,
    IRuntimeConfig config, ILogger<PptTemplateService> logger)
{
    private static readonly SemaphoreSlim ImportLock = new(1, 1);
    public const int PreviewWidth = 480;

    public record BuiltIn(string Id, string Name, string[] Tags, string File, string Source, string License, string Credit);

    /// <summary>自带主题（deploy/sandbox/htdeck.py）：不套别人的模板，每页按内容用代码排版，中文技术内容排得最好。
    /// 模板库里和别的模板一样列着（缩略图是 htdeck 做的样页），做 PPT 时走 htdeck.build。改了 htdeck 的样子就把 ThemeVersion 加一，缩略图会重做。</summary>
    public record Theme(string Code, string Name, string Tags);
    public static readonly Theme[] Themes =
    [
        new("indigo", "RTQEN 靛蓝", "推荐,商务,科技"),
        new("navy", "深海蓝", "推荐,工业,科技,深色"),
        new("graphite", "石墨橙", "推荐,简约"),
    ];
    public const int ThemeVersion = 1;
    public const string ThemePrefix = "ht-";

    /// <summary>「自由设计」：不是固定的主题，每页的版式和图示由模型按内容画（PptDesignService + 沙箱里的 htslides）。
    /// 模板库里排第一、带「推荐」，没指定模板时默认用它；做不成时整份退回上面的自带主题。样页是 htslides.sample 做的，改了样页就把 DesignVersion 加一。</summary>
    public const string DesignCode = "design";
    public const string DesignSlug = ThemePrefix + DesignCode;
    public const string DesignName = "自由设计";
    public const string DesignTags = "推荐,逐页设计,带图示";
    public const int DesignVersion = 1;
    public static bool IsDesign(PptTemplate t) => t.BuiltIn && t.Slug == DesignSlug;
    /// <summary>库里这套主题的样页是不是当前版本做的（Analysis 是 jsonb，库里会重新排版，不能直接比字符串）。</summary>
    private static bool StampOk(string? analysis, string code, int version = ThemeVersion)
    {
        try
        {
            var a = analysis is null ? null : JsonNode.Parse(analysis);
            return a?["theme"]?.ToString() == code && a?["version"]?.GetValue<int>() == version;
        }
        catch (Exception ex) when (ex is JsonException or InvalidOperationException or FormatException) { return false; }
    }

    /// <summary>自带主题的代号（indigo / navy / graphite）；「自由设计」不是 htdeck 的主题，不算。</summary>
    public static string? ThemeOf(PptTemplate t) => t.BuiltIn && t.Slug.StartsWith(ThemePrefix) && t.Slug != DesignSlug ? t.Slug[ThemePrefix.Length..] : null;

    public async Task<string> DirAsync(CancellationToken ct) => (await config.GetStringAsync(ConfigKeys.PptTemplateDir, "/app/ppt-templates", ct)).Trim();

    /// <summary>系统自带的模板清单（templates.json）；目录没挂载返回空。</summary>
    public async Task<List<BuiltIn>> BuiltInsAsync(CancellationToken ct)
    {
        var path = Path.Combine(await DirAsync(ct), "templates.json");
        if (!File.Exists(path)) return [];
        var node = JsonNode.Parse(await File.ReadAllTextAsync(path, ct));
        return ((node?["templates"] as JsonArray) ?? []).OfType<JsonObject>().Select(t => new BuiltIn(
            t["id"]?.ToString() ?? "", t["name"]?.ToString() ?? "", ((t["tags"] as JsonArray) ?? []).Select(x => x?.ToString() ?? "").ToArray(),
            t["file"]?.ToString() ?? "", t["source"]?.ToString() ?? "", t["license"]?.ToString() ?? "", t["credit"]?.ToString() ?? ""))
            .Where(t => t.Id.Length > 0 && t.File.Length > 0).ToList();
    }

    /// <summary>把还没导入的自带模板导进来（分析、转缩略图）。沙箱、office 连不上的记成 failed，下次再试。</summary>
    public async Task<(int Added, int Failed)> ImportBuiltInAsync(CancellationToken ct)
    {
        if (!await ImportLock.WaitAsync(0, ct)) return (0, 0);
        try
        {
            var dir = await DirAsync(ct);
            var list = await BuiltInsAsync(ct);
            var have = await db.PptTemplates.Where(t => t.BuiltIn).ToDictionaryAsync(t => t.Slug, ct);
            int added = 0, failed = 0;
            {
                var stamp = $"{{\"theme\":\"{DesignCode}\",\"version\":{DesignVersion}}}";
                if (!(have.TryGetValue(DesignSlug, out var row) && row.Status == "ready" && StampOk(row.Analysis, DesignCode, DesignVersion) && await HasPreviewsAsync(row, ct)))
                {
                    row ??= new PptTemplate { Id = Guid.NewGuid(), Slug = DesignSlug, Name = DesignName, BuiltIn = true, CreatedAt = DateTimeOffset.UtcNow };
                    row.Name = DesignName; row.Tags = DesignTags; row.Source = ""; row.License = "公司自有"; row.Credit = null;
                    if (!have.ContainsKey(DesignSlug)) { db.PptTemplates.Add(row); have[DesignSlug] = row; }
                    await PrepareThemeAsync(row, "import htslides\nhtslides.sample('out/sample.pptx')", "htslides", 6, stamp, ct);
                    await db.SaveChangesAsync(ct);
                    if (row.Status == "ready") added++; else failed++;
                }
            }
            foreach (var th in Themes)
            {
                var slug = ThemePrefix + th.Code;
                var stamp = $"{{\"theme\":\"{th.Code}\",\"version\":{ThemeVersion}}}";
                if (have.TryGetValue(slug, out var row) && row.Status == "ready" && StampOk(row.Analysis, th.Code) && await HasPreviewsAsync(row, ct)) continue;
                row ??= new PptTemplate { Id = Guid.NewGuid(), Slug = slug, Name = th.Name, BuiltIn = true, CreatedAt = DateTimeOffset.UtcNow };
                row.Name = th.Name; row.Tags = th.Tags; row.Source = ""; row.License = "公司自有"; row.Credit = null;
                if (!have.ContainsKey(slug)) { db.PptTemplates.Add(row); have[slug] = row; }
                await PrepareThemeAsync(row, $"import htdeck\nhtdeck.sample('{th.Code}', 'out/sample.pptx')", "htdeck", 8, stamp, ct);
                await db.SaveChangesAsync(ct);
                if (row.Status == "ready") added++; else failed++;
            }
            foreach (var b in list)
            {
                if (have.TryGetValue(b.Id, out var row) && row.Status == "ready" && await HasPreviewsAsync(row, ct)) continue;
                var file = Path.Combine(dir, Path.GetFileName(b.File));
                if (!File.Exists(file)) continue;
                var data = await File.ReadAllBytesAsync(file, ct);
                row ??= new PptTemplate { Id = Guid.NewGuid(), Slug = b.Id, Name = b.Name, BuiltIn = true, CreatedAt = DateTimeOffset.UtcNow };
                row.Name = b.Name; row.Tags = string.Join(",", b.Tags); row.Source = b.Source; row.License = b.License;
                row.Credit = b.Credit.Length > 0 ? b.Credit : null;
                if (!have.ContainsKey(b.Id)) { db.PptTemplates.Add(row); have[b.Id] = row; }
                await PrepareAsync(row, data, ct);
                await db.SaveChangesAsync(ct);
                if (row.Status == "ready") added++; else failed++;
            }
            return (added, failed);
        }
        finally { ImportLock.Release(); }
    }

    public static string PreviewKey(Guid id, int page) => $"ppt-templates/{id:N}/p{page}.jpg";

    private async Task<bool> HasPreviewsAsync(PptTemplate row, CancellationToken ct)
        => row.Previews > 0 && await storage.ExistsAsync(PreviewKey(row.Id, 1), ct);

    /// <summary>缩略图找不到的模板（早先的版本把缩略图存到了带随机编号的地方，按固定地址取不到）重新转一遍。
    /// 系统自带的由 ImportBuiltInAsync 处理；这里管管理员上传的。</summary>
    public async Task<int> RepairUploadedPreviewsAsync(CancellationToken ct)
    {
        var rows = await db.PptTemplates.Where(t => !t.BuiltIn && t.Status == "ready" && t.FileKey != null).ToListAsync(ct);
        var fixedCount = 0;
        foreach (var row in rows)
        {
            if (await HasPreviewsAsync(row, ct)) continue;
            byte[] data;
            await using (var s = await storage.OpenAsync(row.FileKey!, ct))
            using (var ms = new MemoryStream()) { await s.CopyToAsync(ms, ct); data = ms.ToArray(); }
            await PrepareAsync(row, data, ct);
            await db.SaveChangesAsync(ct);
            if (row.Status == "ready") fixedCount++;
        }
        return fixedCount;
    }

    /// <summary>存文件、分析每页、转缩略图。分析不了标 failed（不给员工选）。</summary>
    public async Task PrepareAsync(PptTemplate row, byte[] data, CancellationToken ct)
    {
        if (row.FileKey is null)
            row.FileKey = await storage.SaveAsync(new MemoryStream(data), $"ppt-templates/{row.Id:N}.pptx", ct);
        row.Size = data.Length;
        var problem = await AnalyzeAsync(row, data, ct);
        if (problem is not null) { row.Status = "failed"; row.Problem = problem; return; }
        var pv = await office.RenderAsync("t.pptx", data, PreviewWidth, 40, ct);
        if (pv is null) { row.Status = "failed"; row.Problem = "转缩略图的服务（office 容器）连不上"; return; }
        for (var i = 0; i < pv.Value.Pages.Count; i++)
        {
            await storage.SaveAtAsync(PreviewKey(row.Id, i + 1), new MemoryStream(pv.Value.Pages[i]), ct);
        }
        row.Previews = pv.Value.Pages.Count;
        row.Status = "ready";
        row.Problem = null;
    }

    /// <summary>自带主题、自由设计：沙箱里做一份样页当「模板文件」，转缩略图。code：做样页的那段 Python；module：出错时提示里说的是哪个程序。</summary>
    private async Task PrepareThemeAsync(PptTemplate row, string code, string module, int slides, string stamp, CancellationToken ct)
    {
        var url = await config.GetStringAsync(ConfigKeys.SandboxUrl, "http://sandbox:8000", ct);
        Clients.SandboxClient.RunResult r;
        try { r = await sandbox.RunAsync(url, code, 90, ct, []); }
        catch (Exception ex) when (ex is HttpRequestException or TaskCanceledException)
        {
            row.Status = "failed"; row.Problem = "沙箱（代码解释器）连不上"; return;
        }
        var file = r.Files?.FirstOrDefault(f => f.Name.EndsWith(".pptx", StringComparison.OrdinalIgnoreCase));
        if (r.Error is not null || file is null)
        {
            row.Status = "failed";
            row.Problem = "做样页出错：" + (r.Error is { Length: > 300 } e ? e[^300..] : r.Error ?? $"没做出文件（沙箱里的 {module} 是不是旧的？重新构建 sandbox）");
            return;
        }
        row.FileKey = await storage.SaveAsync(new MemoryStream(file.Data), $"ppt-templates/{row.Id:N}.pptx", ct);
        row.Size = file.Data.Length;
        row.Slides = slides;
        row.PageTypes = string.Join(",", PptPages.Types);
        var pv = await office.RenderAsync("t.pptx", file.Data, PreviewWidth, 40, ct);
        if (pv is null) { row.Status = "failed"; row.Problem = "转缩略图的服务（office 容器）连不上"; return; }
        for (var i = 0; i < pv.Value.Pages.Count; i++)
            await storage.SaveAtAsync(PreviewKey(row.Id, i + 1), new MemoryStream(pv.Value.Pages[i]), ct);
        row.Previews = pv.Value.Pages.Count;
        row.Analysis = stamp;
        row.Status = "ready";
        row.Problem = null;
    }

    private async Task<string?> AnalyzeAsync(PptTemplate row, byte[] data, CancellationToken ct)
    {
        var url = await config.GetStringAsync(ConfigKeys.SandboxUrl, "http://sandbox:8000", ct);
        Clients.SandboxClient.RunResult r;
        try
        {
            r = await sandbox.RunAsync(url, "import htppt, json\nprint(json.dumps(htppt.analyze('in/t.pptx'), ensure_ascii=False))", 60, ct,
                [new Clients.SandboxClient.InFile("t.pptx", data)]);
        }
        catch (Exception ex) when (ex is HttpRequestException or TaskCanceledException)
        {
            return "沙箱（代码解释器）连不上";
        }
        if (r.Error is not null) return "分析不了：" + (r.Error.Length > 300 ? r.Error[^300..] : r.Error);
        try
        {
            var a = JsonNode.Parse(r.Stdout.Trim());
            row.Slides = a?["slides"]?.GetValue<int>() ?? 0;
            var types = ((a?["types"] as JsonArray) ?? []).Select(x => x?.ToString() ?? "").Where(x => x.Length > 0).ToList();
            row.PageTypes = string.Join(",", PptPages.Types.Where(types.Contains));
            row.Analysis = a?.ToJsonString();
            if (!types.Contains("cover") || types.Count < 3) return "认出的页面太少（至少要有封面和两种内容页），这套模板没法自动套";
            return null;
        }
        catch (JsonException) { return "分析结果读不懂"; }
    }

    public async Task<byte[]> LoadAsync(PptTemplate t, CancellationToken ct)
    {
        await using var st = await storage.OpenAsync(t.FileKey!, ct);
        using var ms = new MemoryStream();
        await st.CopyToAsync(ms, ct);
        return ms.ToArray();
    }

    public record BuildResult(byte[]? File, string? Error, JsonNode? Report, bool Unavailable = false);

    /// <summary>在沙箱里按模板做 PPT。images：页面里引用的附件（放进 in/）。</summary>
    public async Task<BuildResult> BuildAsync(PptTemplate t, JsonArray pages, string fileName, IReadOnlyList<Clients.SandboxClient.InFile> images, CancellationToken ct)
    {
        var theme = ThemeOf(t);
        var payload = new JsonObject { ["pages"] = pages.DeepClone(), ["out"] = "out/" + fileName, ["credit"] = t.Credit, ["theme"] = theme };
        var b64 = Convert.ToBase64String(Encoding.UTF8.GetBytes(payload.ToJsonString()));
        var code = (theme is not null ? "import htdeck, json, base64\n" : "import htppt, json, base64\n")
                   + $"a = json.loads(base64.b64decode('{b64}').decode('utf-8'))\n"
                   + (theme is not null
                       ? "r = htdeck.build(a['theme'], a['pages'], a['out'])\n"
                       : "r = htppt.build('in/__template.pptx', a['pages'], a['out'], credit=a['credit'])\n")
                   + "print(json.dumps(r, ensure_ascii=False))";
        var inputs = new List<Clients.SandboxClient.InFile>();
        if (theme is null) inputs.Add(new("__template.pptx", await LoadAsync(t, ct)));
        inputs.AddRange(images.Take(2));
        var url = await config.GetStringAsync(ConfigKeys.SandboxUrl, "http://sandbox:8000", ct);
        var timeout = Math.Clamp(await config.GetIntAsync(ConfigKeys.SandboxTimeout, 30, ct), 60, 120);
        Clients.SandboxClient.RunResult r;
        try { r = await sandbox.RunAsync(url, code, timeout, ct, inputs); }
        catch (Exception ex) when (ex is HttpRequestException or TaskCanceledException)
        {
            return new BuildResult(null, "计算环境（沙箱）连不上", null, true);
        }
        if (r.Error is not null)
        {
            logger.LogWarning("做 PPT 出错 {Template}: {Error}", t.Name, r.Error);
            return new BuildResult(null, "套模板出错：" + (r.Error.Length > 600 ? r.Error[^600..] : r.Error), null);
        }
        var file = r.Files?.FirstOrDefault(f => f.Name.EndsWith(".pptx", StringComparison.OrdinalIgnoreCase));
        if (file is null) return new BuildResult(null, "没做出文件" + (r.Skipped is { Count: > 0 } sk ? "：" + string.Join("、", sk) : ""), null);
        JsonNode? report = null;
        try { report = JsonNode.Parse(r.Stdout.Trim().Split('\n').Last()); } catch (JsonException) { }
        return new BuildResult(file.Data, null, report);
    }

    /// <summary>做好的 PPT 每页转图（文件卡上看）。</summary>
    public Task<(List<byte[]> Pages, int Total)?> RenderPagesAsync(byte[] data, CancellationToken ct) => office.RenderAsync("deck.pptx", data, 640, 30, ct);
}
