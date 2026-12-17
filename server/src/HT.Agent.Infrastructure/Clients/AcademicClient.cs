using System.Text.Json;
using System.Text.RegularExpressions;

namespace HT.Agent.Infrastructure.Clients;

/// <summary>「学术发现」用的论文库（OpenAlex，免费、不用注册）：按期刊、学者、关键词拉新出的论文，找期刊、找学者。
/// 中文期刊在 OpenAlex 里收得少（化工进展、化工学报这些近两年几乎没有），「中国期刊」按「在中国出版的期刊」算。</summary>
public partial class AcademicClient(IHttpClientFactory http)
{
    /// <summary>一篇论文，卡片上要的东西都在这里。Date 是「2026.12.15」这样。
    /// Url 是 DOI 链接（打开是出版社的论文页，全文多半要订阅）；FullText 是开放获取的免费全文（PDF 或全文页），没有就是 null。</summary>
    public record Paper(string WorkId, string Title, string? Source, string? SourceId, string Date, int Cited,
        List<string> Authors, string Abstract, string Url, string? Lang, string? FullText = null);

    public record Journal(string Id, string Name, string? Publisher, string? Country, int Works);

    public record Author(string Id, string Name, string? Inst, int Works);

    private const string WorkFields = "id,doi,display_name,publication_date,cited_by_count,primary_location,authorships,abstract_inverted_index,language,open_access,best_oa_location";

    /// <summary>拉论文。filter 是 OpenAlex 的筛选串（不含类型和日期上限，这里统一加）；search 为空就不按词搜。
    /// sort：publication_date:desc 最新 / cited_by_count:desc 最热 / 空 = 按相关度。</summary>
    public async Task<List<Paper>> WorksAsync(string filter, string? search, string? sort, int page, int per, string? mailto, CancellationToken ct)
    {
        var today = DateTime.UtcNow.ToString("yyyy-MM-dd");
        var f = $"type:article|review,to_publication_date:{today}" + (string.IsNullOrEmpty(filter) ? "" : "," + filter);
        var url = $"https://api.openalex.org/works?filter={Uri.EscapeDataString(f)}&per-page={per}&page={page}&select={WorkFields}"
                  + (string.IsNullOrWhiteSpace(search) ? "" : $"&search={Uri.EscapeDataString(search)}")
                  + (string.IsNullOrEmpty(sort) ? "" : $"&sort={sort}")
                  + Mail(mailto);
        using var doc = JsonDocument.Parse(await http.CreateClient("tools").GetStringAsync(url, ct));
        var list = new List<Paper>();
        foreach (var w in doc.RootElement.GetProperty("results").EnumerateArray())
            if (ToPaper(w) is { } p) list.Add(p);
        return list;
    }

    /// <summary>按名字找期刊。cn=true 只要在中国出版的，false 只要国外的。</summary>
    public async Task<List<Journal>> JournalsAsync(string q, bool cn, int take, string? mailto, CancellationToken ct)
    {
        var f = "type:journal," + (cn ? "country_code:cn" : "country_code:!cn");
        var url = $"https://api.openalex.org/sources?search={Uri.EscapeDataString(q)}&filter={Uri.EscapeDataString(f)}&per-page={take}"
                  + "&select=id,display_name,host_organization_name,country_code,works_count" + Mail(mailto);
        using var doc = JsonDocument.Parse(await http.CreateClient("tools").GetStringAsync(url, ct));
        var list = new List<Journal>();
        foreach (var s in doc.RootElement.GetProperty("results").EnumerateArray())
        {
            var id = ShortId(Str(s, "id"));
            var name = Str(s, "display_name");
            if (id is null || string.IsNullOrWhiteSpace(name)) continue;
            list.Add(new Journal(id, name, Str(s, "host_organization_name"), Str(s, "country_code"), Int(s, "works_count")));
        }
        return list;
    }

    /// <summary>按名字找学者，发论文多的排前面。</summary>
    public async Task<List<Author>> AuthorsAsync(string q, int take, string? mailto, CancellationToken ct)
    {
        var url = $"https://api.openalex.org/authors?search={Uri.EscapeDataString(q)}&per-page={take}"
                  + "&select=id,display_name,last_known_institutions,works_count" + Mail(mailto);
        using var doc = JsonDocument.Parse(await http.CreateClient("tools").GetStringAsync(url, ct));
        var list = new List<Author>();
        foreach (var a in doc.RootElement.GetProperty("results").EnumerateArray())
        {
            var id = ShortId(Str(a, "id"));
            var name = Str(a, "display_name");
            if (id is null || string.IsNullOrWhiteSpace(name)) continue;
            string? inst = null;
            if (a.TryGetProperty("last_known_institutions", out var li) && li.ValueKind == JsonValueKind.Array)
                foreach (var i in li.EnumerateArray()) { inst = Str(i, "display_name"); if (inst is not null) break; }
            list.Add(new Author(id, name, inst, Int(a, "works_count")));
        }
        return list;
    }

    private static Paper? ToPaper(JsonElement w)
    {
        var id = ShortId(Str(w, "id"));
        var title = Tags().Replace(Str(w, "display_name") ?? "", "").Trim();
        if (id is null || title.Length == 0) return null;
        string? source = null, sourceId = null;
        if (w.TryGetProperty("primary_location", out var pl) && pl.ValueKind == JsonValueKind.Object
            && pl.TryGetProperty("source", out var src) && src.ValueKind == JsonValueKind.Object)
        {
            source = Str(src, "display_name");
            sourceId = ShortId(Str(src, "id"));
        }
        var authors = new List<string>();
        if (w.TryGetProperty("authorships", out var au) && au.ValueKind == JsonValueKind.Array)
            foreach (var a in au.EnumerateArray())
                if (a.TryGetProperty("author", out var ar) && ar.ValueKind == JsonValueKind.Object && Str(ar, "display_name") is { } n)
                {
                    authors.Add(n);
                    if (authors.Count == 3) break;
                }
        var date = (Str(w, "publication_date") ?? "").Replace('-', '.');
        var url = Str(w, "doi") ?? $"https://openalex.org/{id}";
        return new Paper(id, title, source, sourceId, date, Int(w, "cited_by_count"), authors, Abstract(w), url, Str(w, "language"),
            LiteratureClient.FullTextUrl(w));
    }

    /// <summary>OpenAlex 的摘要是「词 → 位置」倒排表，拼回原文（最多 900 字）。</summary>
    private static string Abstract(JsonElement w)
    {
        if (!w.TryGetProperty("abstract_inverted_index", out var inv) || inv.ValueKind != JsonValueKind.Object) return "";
        var words = new SortedDictionary<int, string>();
        foreach (var p in inv.EnumerateObject())
            foreach (var pos in p.Value.EnumerateArray())
                if (pos.TryGetInt32(out var i)) words[i] = p.Name;
        var text = Tags().Replace(string.Join(" ", words.Values), "").Trim();
        if (text.StartsWith("Abstract ", StringComparison.OrdinalIgnoreCase)) text = text[9..];
        return text.Length > 900 ? text[..900] + "…" : text;
    }

    /// <summary>「https://openalex.org/W123」→「W123」。</summary>
    private static string? ShortId(string? id) => id is null ? null : id[(id.LastIndexOf('/') + 1)..];

    private static string Mail(string? mailto) => string.IsNullOrWhiteSpace(mailto) ? "" : $"&mailto={Uri.EscapeDataString(mailto)}";

    private static string? Str(JsonElement e, string name) =>
        e.TryGetProperty(name, out var v) && v.ValueKind == JsonValueKind.String ? v.GetString() : null;

    private static int Int(JsonElement e, string name) =>
        e.TryGetProperty(name, out var v) && v.ValueKind == JsonValueKind.Number && v.TryGetInt32(out var i) ? i : 0;

    [GeneratedRegex("<[^>]+>")]
    private static partial Regex Tags();
}
