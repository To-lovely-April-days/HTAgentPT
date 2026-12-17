using System.Collections.Concurrent;
using System.Text.Json;
using System.Text.RegularExpressions;
using HT.Agent.Application.Abstractions;
using HT.Agent.Application.Logic;
using HT.Agent.Domain;
using Microsoft.Extensions.Logging;

namespace HT.Agent.Infrastructure.Services;

/// <summary>首页「为你推荐」卡片上的真实论文图。按出版社找：
/// Elsevier 取图文摘要（没有就取图 1），Springer Nature 取图 1——这两家的图放在公开的图片服务器上，不用订阅；
/// 别的有开放全文 PDF 的（MDPI、各大学的文库……），下 PDF 交给 office 容器挑前几页里最大的插图（没有就截第一页上半截）。
/// 做过的存着直接取；都拿不到的记一笔，七天内不再试。</summary>
public sealed partial class PaperCoverService(IHttpClientFactory http, IFileStorage storage, IRuntimeConfig config,
    Clients.OfficeCheckClient office, ILogger<PaperCoverService> logger)
{
    /// <summary>公司资料转首页图一次只转一份（LibreOffice 本来也是一份一份转）。</summary>
    private static readonly SemaphoreSlim DocGate = new(1, 1);

    /// <summary>能转出第一页图的资料：PDF、Word、PPT。</summary>
    public static bool CanRenderDoc(string fileName)
        => Path.GetExtension(fileName).ToLowerInvariant() is ".pdf" or ".docx" or ".doc" or ".pptx" or ".ppt";

    /// <summary>公司资料的封面：第一页转一张图，存起来（资料换新版本是另一份资料，编号不同，不会拿到旧图）。
    /// 转不出来的记一笔，七天内不再转。权限由调用方先校验（read 只在要转的时候才读原件）。</summary>
    public async Task<byte[]?> DocCoverAsync(Guid docId, string fileName, Func<CancellationToken, Task<byte[]>> read, CancellationToken ct)
    {
        if (!CanRenderDoc(fileName)) return null;
        var key = $"doc-covers/{docId:N}.jpg";
        var none = $"doc-covers/{docId:N}.none";
        if (await storage.ExistsAsync(key, ct)) return await ReadAsync(key, ct);
        if (await storage.ExistsAsync(none, ct)
            && DateTimeOffset.TryParse(System.Text.Encoding.UTF8.GetString(await ReadAsync(none, ct)), out var when)
            && DateTimeOffset.UtcNow - when < TimeSpan.FromDays(7)) return null;
        await DocGate.WaitAsync(ct);
        try
        {
            if (await storage.ExistsAsync(key, ct)) return await ReadAsync(key, ct);
            var data = await read(ct);
            // office 只收 50MB 以内的；太大的直接当转不出来
            var r = data.Length > 45 * 1024 * 1024 ? (Pages: new List<byte[]>(), Total: 0)
                : await office.RenderAsync(Path.GetFileName(fileName), data, 560, 1, ct);
            if (r is { Pages.Count: > 0 } ok)
            {
                using var ms = new MemoryStream(ok.Pages[0]);
                await storage.SaveAtAsync(key, ms, ct);
                return ok.Pages[0];
            }
            if (r is not null)   // office 在、就是转不出来：记一笔（office 连不上不记，下次再试）
            {
                using var mark = new MemoryStream(System.Text.Encoding.UTF8.GetBytes(DateTimeOffset.UtcNow.ToString("O")));
                await storage.SaveAtAsync(none, mark, ct);
            }
            return null;
        }
        finally { DocGate.Release(); }
    }

    private const long MaxPdfBytes = 25L * 1024 * 1024;
    /// <summary>同时最多下 3 篇、转 3 篇，别把出版社和 office 容器压垮。</summary>
    private static readonly SemaphoreSlim Gate = new(3, 3);
    private static readonly ConcurrentDictionary<string, Lazy<Task<byte[]?>>> Running = new();

    [GeneratedRegex(@"^W\d{4,12}$")]
    private static partial Regex WorkIdRe();
    [GeneratedRegex(@"^S[\dX]{16}$")]
    private static partial Regex PiiRe();
    [GeneratedRegex(@"/pii/(S[\dX]{16})", RegexOptions.IgnoreCase)]
    private static partial Regex PiiInUrl();
    [GeneratedRegex(@"^10\.(?:1007|1186|1038)/s(\d{5})-(\d{3})-(\d{4,6})-[\dxX]$")]
    private static partial Regex SpringerDoi();

    /// <summary>大概率拿得到图：Elsevier、Springer Nature 的期刊论文，或有开放 PDF 的。推荐列表里这种排前面。</summary>
    public static bool Likely(string? doi, bool hasPdf)
    {
        var d = Doi(doi);
        return hasPdf || d.StartsWith("10.1016/", StringComparison.Ordinal) || SpringerDoi().IsMatch(d);
    }

    private static string Doi(string? s) => (s ?? "").Replace("https://doi.org/", "", StringComparison.OrdinalIgnoreCase).Trim().ToLowerInvariant();

    /// <summary>OpenAlex 的论文编号（W 开头一串数字）。</summary>
    public static bool IsWorkId(string id) => WorkIdRe().IsMatch(id);

    public async Task<byte[]?> GetAsync(string workId, CancellationToken ct)
    {
        if (!IsWorkId(workId)) return null;
        var key = $"paper-covers/{workId}.img";
        var none = $"paper-covers/{workId}.none";
        if (await storage.ExistsAsync(key, ct)) return await ReadAsync(key, ct);
        if (await storage.ExistsAsync(none, ct)
            && DateTimeOffset.TryParse(System.Text.Encoding.UTF8.GetString(await ReadAsync(none, ct)), out var when)
            && DateTimeOffset.UtcNow - when < TimeSpan.FromDays(7)) return null;

        // 同一篇同时被好几个人看到，只做一次；浏览器那头取消了也让它做完，下次直接取
        var job = Running.GetOrAdd(workId, id => new Lazy<Task<byte[]?>>(() => MakeAsync(id, key, none)));
        try { return await job.Value.WaitAsync(ct); }
        finally { if (job.Value.IsCompleted) Running.TryRemove(workId, out _); }
    }

    private async Task<byte[]> ReadAsync(string key, CancellationToken ct)
    {
        await using var s = await storage.OpenAsync(key, ct);
        using var ms = new MemoryStream();
        await s.CopyToAsync(ms, ct);
        return ms.ToArray();
    }

    private async Task<byte[]?> MakeAsync(string workId, string key, string none)
    {
        using var cts = new CancellationTokenSource(TimeSpan.FromSeconds(150));
        var ct = cts.Token;
        try { await Gate.WaitAsync(ct); }
        catch (OperationCanceledException) { return null; }
        try
        {
            var (doi, pages, pdfs) = await WorkAsync(workId, ct);
            // ① 出版社公开图片服务器上的图
            foreach (var url in await ImageUrlsAsync(doi, pages, ct))
            {
                var img = await ImageAsync(url, ct);
                if (img is null) continue;
                using var ms = new MemoryStream(img);
                await storage.SaveAtAsync(key, ms, ct);
                return img;
            }
            // ② 开放全文 PDF 里的插图
            var transient = false;
            foreach (var url in pdfs)
            {
                var pdf = await DownloadAsync(url, ct);
                if (pdf is null) continue;
                var (jpg, retry) = await CoverAsync(pdf, ct);
                if (jpg is not null)
                {
                    using var ms = new MemoryStream(jpg);
                    await storage.SaveAtAsync(key, ms, ct);
                    return jpg;
                }
                transient |= retry;
            }
            if (!transient)
            {
                using var mark = new MemoryStream(System.Text.Encoding.UTF8.GetBytes(DateTimeOffset.UtcNow.ToString("O")));
                await storage.SaveAtAsync(none, mark, ct);
            }
            return null;
        }
        catch (Exception e) when (e is HttpRequestException or TaskCanceledException or OperationCanceledException or JsonException or IOException)
        {
            logger.LogInformation("论文封面：{Work} 没做成（{Why}）", workId, e.Message);
            return null;
        }
        finally { Gate.Release(); }
    }

    /// <summary>OpenAlex 里这篇的 DOI、各处的网址（找 Elsevier 的 PII 用）和开放全文 PDF 地址。
    /// PDF 文库（大学、预印本）的在前——出版社网站多半不让程序下。最多试 3 个。</summary>
    private async Task<(string Doi, List<string> Pages, List<string> Pdfs)> WorkAsync(string workId, CancellationToken ct)
    {
        var mailto = await config.GetStringAsync(ConfigKeys.OpenAlexMailto, "", ct);
        var url = $"https://api.openalex.org/works/{workId}?select=doi,best_oa_location,locations"
                  + (string.IsNullOrWhiteSpace(mailto) ? "" : $"&mailto={Uri.EscapeDataString(mailto)}");
        using var doc = JsonDocument.Parse(await http.CreateClient("tools").GetStringAsync(url, ct));
        var root = doc.RootElement;
        var doi = Doi(root.TryGetProperty("doi", out var d) && d.ValueKind == JsonValueKind.String ? d.GetString() : null);
        var repo = new List<string>();
        var other = new List<string>();
        var pages = new List<string>();
        void Add(JsonElement loc)
        {
            if (loc.ValueKind != JsonValueKind.Object) return;
            foreach (var f in new[] { "landing_page_url", "pdf_url" })
                if (loc.TryGetProperty(f, out var v) && v.ValueKind == JsonValueKind.String && v.GetString() is { Length: > 0 } s) pages.Add(s);
            if (!loc.TryGetProperty("pdf_url", out var p) || p.ValueKind != JsonValueKind.String || p.GetString() is not { Length: > 0 } u) return;
            var isRepo = loc.TryGetProperty("source", out var src) && src.ValueKind == JsonValueKind.Object
                && src.TryGetProperty("type", out var t) && t.ValueKind == JsonValueKind.String && t.GetString() == "repository";
            if (!repo.Contains(u) && !other.Contains(u)) (isRepo ? repo : other).Add(u);
        }
        if (root.TryGetProperty("best_oa_location", out var best)) Add(best);
        if (root.TryGetProperty("locations", out var locs) && locs.ValueKind == JsonValueKind.Array)
            foreach (var l in locs.EnumerateArray()) Add(l);
        return (doi, pages, repo.Concat(other).Take(3).ToList());
    }

    /// <summary>出版社图片服务器上的图地址：Elsevier 图文摘要 → 图 1；Springer Nature 图 1。</summary>
    private async Task<List<string>> ImageUrlsAsync(string doi, List<string> pages, CancellationToken ct)
    {
        var list = new List<string>();
        if (doi.StartsWith("10.1016/", StringComparison.Ordinal))
        {
            string? pii = null;
            foreach (var u in pages)
                if (pii is null && PiiInUrl().Match(u) is { Success: true } m) pii = m.Groups[1].Value.ToUpperInvariant();
            pii ??= await CrossrefPiiAsync(doi, ct);
            if (pii is not null)
            {
                list.Add($"https://ars.els-cdn.com/content/image/1-s2.0-{pii}-ga1.jpg");
                list.Add($"https://ars.els-cdn.com/content/image/1-s2.0-{pii}-gr1.jpg");
            }
        }
        else if (SpringerDoi().Match(doi) is { Success: true } s)
        {
            var name = $"{s.Groups[1].Value}_{2000 + int.Parse(s.Groups[2].Value)}_{int.Parse(s.Groups[3].Value)}_Fig1_HTML";
            var art = Uri.EscapeDataString(doi);
            list.Add($"https://media.springernature.com/lw685/springer-static/image/art%3A{art}/MediaObjects/{name}.png");
            list.Add($"https://media.springernature.com/lw685/springer-static/image/art%3A{art}/MediaObjects/{name}.jpg");
        }
        return list;
    }

    /// <summary>Elsevier 的 PII（S 开头 17 位）：Crossref 的 alternative-id 里有。</summary>
    private async Task<string?> CrossrefPiiAsync(string doi, CancellationToken ct)
    {
        try
        {
            var mailto = await config.GetStringAsync(ConfigKeys.OpenAlexMailto, "", ct);
            var url = $"https://api.crossref.org/works/{Uri.EscapeDataString(doi)}" + (string.IsNullOrWhiteSpace(mailto) ? "" : $"?mailto={Uri.EscapeDataString(mailto)}");
            using var doc = JsonDocument.Parse(await http.CreateClient("tools").GetStringAsync(url, ct));
            if (doc.RootElement.TryGetProperty("message", out var m) && m.TryGetProperty("alternative-id", out var ids) && ids.ValueKind == JsonValueKind.Array)
                foreach (var x in ids.EnumerateArray())
                    if (x.GetString() is { } v && PiiRe().IsMatch(v)) return v;
        }
        catch (HttpRequestException) { }
        return null;
    }

    /// <summary>下一张图：只认 JPEG / PNG / GIF，最大 5MB。出版社没有这张图时回的是一段 XML / 网页，不要。</summary>
    private async Task<byte[]?> ImageAsync(string url, CancellationToken ct)
    {
        try
        {
            using var req = new HttpRequestMessage(HttpMethod.Get, url);
            req.Headers.UserAgent.ParseAdd("Mozilla/5.0 (compatible; HTLAB-Literature/1.0)");
            using var resp = await http.CreateClient("tools").SendAsync(req, HttpCompletionOption.ResponseHeadersRead, ct);
            if (!resp.IsSuccessStatusCode || resp.Content.Headers.ContentLength is > 5_000_000) return null;
            var bytes = await resp.Content.ReadAsByteArrayAsync(ct);
            return bytes.Length is > 2000 and < 5_000_000 && ContentType(bytes) is not null ? bytes : null;
        }
        catch (HttpRequestException) { return null; }
    }

    /// <summary>按文件头认图片格式；不是图片返回 null。</summary>
    public static string? ContentType(byte[] b)
    {
        if (b.Length > 3 && b[0] == 0xFF && b[1] == 0xD8) return "image/jpeg";
        if (b.Length > 8 && b[0] == 0x89 && b[1] == 0x50 && b[2] == 0x4E && b[3] == 0x47) return "image/png";
        if (b.Length > 6 && b[0] == 0x47 && b[1] == 0x49 && b[2] == 0x46) return "image/gif";
        return null;
    }

    /// <summary>下 PDF：内网地址连接前就拦（litfetch 的处理器），跟着跳转走，不是 PDF（出版社网页、要订阅）的不要。</summary>
    private async Task<byte[]?> DownloadAsync(string url, CancellationToken ct)
    {
        if (!Uri.TryCreate(url, UriKind.Absolute, out var uri) || !NetGuard.IsAllowedUrl(uri)) return null;
        var client = http.CreateClient("litfetch");
        try
        {
            for (var hop = 0; hop < 5; hop++)
            {
                using var req = new HttpRequestMessage(HttpMethod.Get, uri);
                req.Headers.UserAgent.ParseAdd("Mozilla/5.0 (compatible; HTLAB-Literature/1.0)");
                req.Headers.Accept.ParseAdd("application/pdf,*/*;q=0.5");
                using var resp = await client.SendAsync(req, HttpCompletionOption.ResponseHeadersRead, ct);
                if ((int)resp.StatusCode is >= 300 and < 400 && resp.Headers.Location is { } loc)
                {
                    uri = loc.IsAbsoluteUri ? loc : new Uri(uri, loc);
                    if (!NetGuard.IsAllowedUrl(uri)) return null;
                    continue;
                }
                if (!resp.IsSuccessStatusCode || resp.Content.Headers.ContentLength is > MaxPdfBytes) return null;
                await using var st = await resp.Content.ReadAsStreamAsync(ct);
                using var ms = new MemoryStream();
                var buf = new byte[81920];
                int n;
                while ((n = await st.ReadAsync(buf, ct)) > 0)
                {
                    ms.Write(buf, 0, n);
                    if (ms.Length > MaxPdfBytes) return null;
                }
                var bytes = ms.ToArray();
                return bytes.Length > 4 && bytes[0] == '%' && bytes[1] == 'P' && bytes[2] == 'D' && bytes[3] == 'F' ? bytes : null;
            }
            return null;
        }
        catch (HttpRequestException) { return null; }
    }

    /// <summary>交给 office 容器挑图。office 连不上算「下次再试」，PDF 读不出来算这份不行。</summary>
    private async Task<(byte[]? Jpg, bool Retry)> CoverAsync(byte[] pdf, CancellationToken ct)
    {
        var conv = (await config.GetStringAsync(ConfigKeys.PdfConverterUrl, "", ct)).Trim();
        if (conv.Length == 0) conv = "http://office:3000/convert";
        try
        {
            using var form = new MultipartFormDataContent { { new ByteArrayContent(pdf), "file", "paper.pdf" } };
            using var resp = await http.CreateClient("sandbox").PostAsync(new Uri(new Uri(conv), "/cover?width=560"), form, ct);
            if (resp.IsSuccessStatusCode) return (await resp.Content.ReadAsByteArrayAsync(ct), false);
            return (null, (int)resp.StatusCode is 404 or >= 500 and not 500);
        }
        catch (Exception e) when (e is HttpRequestException or UriFormatException) { return (null, true); }
    }
}
