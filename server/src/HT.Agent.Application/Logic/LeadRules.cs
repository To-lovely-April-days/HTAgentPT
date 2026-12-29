using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;

namespace HT.Agent.Application.Logic;

/// <summary>「商机线索」的纯逻辑：拿什么去搜、搜到的网页哪些直接不要、让模型怎么判断是不是线索、同一条公告怎么认出来。
/// 来源是系统自己的联网搜索，不直接去招标网站取：2026-12-30 在公司服务器上试过，中国政府采购网第一次请求就回「访问过于频繁」、
/// 采购意向公开系统要过浏览器验证，都是不收程序的访问；用联网搜索搜「关键词 + 招标公告」这类，一个月能搜到几十条真公告。</summary>
public static class LeadRules
{
    /// <summary>没在后台填关键词时用的（按公司做的设备定的）。</summary>
    public const string DefaultKeywords = "反应釜,高压釜,聚合装置,合成装置,中试装置,加氢装置,评价装置";
    public const int MaxKeywords = 12;
    /// <summary>每个关键词配这几种说法各搜一次。</summary>
    public static readonly string[] Kinds = ["招标公告", "采购公告", "采购意向", "环境影响评价 公示"];
    /// <summary>公告日期比这还早的不要（搜索引擎偶尔会混进老的）。</summary>
    public const int MaxAgeDays = 60;

    /// <summary>线索的种类。tender 正在买（招标、采购、竞价）/ plan 打算买（采购意向、计划）/ award 已经定了卖家（中标、成交）/ eia 要上新项目（环评公示）。</summary>
    public static readonly string[] Types = ["tender", "plan", "award", "eia"];

    public static IReadOnlyList<string> Keywords(string? raw)
    {
        var list = (string.IsNullOrWhiteSpace(raw) ? DefaultKeywords : raw)
            .Split(new[] { ',', '，', '、', ';', '；', '\n', '\r' }, StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries)
            .Where(k => k.Length is >= 2 and <= 20).Distinct().Take(MaxKeywords).ToList();
        return list.Count > 0 ? list : Keywords(DefaultKeywords);
    }

    /// <summary>这一轮要搜的：每个关键词 × 每种说法。</summary>
    public static IEnumerable<(string Keyword, string Query)> Queries(IReadOnlyList<string> keywords)
        => keywords.SelectMany(k => Kinds.Select(kind => (k, $"{k} {kind}")));

    // 转载公告的聚合站：标题和摘要里有谁在买、买什么，但看全文多半要登录或付费。照样收，页面上标明是转载站
    private static readonly string[] Aggregators =
    [
        "bidcenter", "qianlima", "zhaobiao", "chinabidding", "bidnews", "okcis", "jianyu360", "cecbid", "bidizhaobiao", "zbytb", "ebnew",
        "infobidding", "bidchance", "gc-zb", "zgazxxw", "tiepayun", "bidradar", "zhaobiaoziyuan",
    ];
    // 直接不要的：卖设备的、电商、问答、文库、搜索引擎自己的页面
    private static readonly string[] Noise =
    [
        "1688.com", "alibaba", "taobao", "tmall", "jd.com", "51sole", "app17", "jobui", "coatingol", "hc360", "made-in-china", "china.cn", "b2b",
        "baidu.com", "so.com", "sogou.com", "bing.com", "zhihu.com", "sohu.com", "163.com", "sina.com", "qq.com", "douyin", "bilibili",
        "book118", "docin", "doc88", "wenku", "instrument.com.cn", "chem17", "hbzhan", "huangye88", "11467.com", "qcc.com", "tianyancha", "aiqicha",
    ];

    /// <summary>这个网站算哪一类：official 官方（政府、学校、研究院所）/ aggregator 转载站 / other 别的。</summary>
    public static string SiteKind(string host)
    {
        var h = host.ToLowerInvariant();
        if (Aggregators.Any(h.Contains)) return "aggregator";
        if (h.EndsWith(".gov.cn") || h.EndsWith(".edu.cn") || h.EndsWith(".ac.cn") || h.EndsWith(".cas.cn") || h.EndsWith(".org.cn")) return "official";
        return "other";
    }

    public static bool IsNoise(string host)
    {
        var h = host.ToLowerInvariant();
        return Noise.Any(h.Contains);
    }

    /// <summary>网页的固定编号（按地址算，「L + 12 位数字」）。同一个地址不重复收。</summary>
    public static string IdOf(string url)
    {
        var u = url.Trim().ToLowerInvariant();
        var hashAt = u.IndexOf('#');
        if (hashAt >= 0) u = u[..hashAt];
        u = u.Replace("https://", "").Replace("http://", "").TrimEnd('/');
        if (u.StartsWith("www.")) u = u[4..];
        if (u.StartsWith("m.")) u = u[2..];
        var hash = SHA256.HashData(Encoding.UTF8.GetBytes(u));
        return "L" + (BitConverter.ToUInt64(hash, 0) % 1_000_000_000_000UL).ToString("D12");
    }

    private static readonly Regex SiteSuffix = new(@"[\-_—|｜·\s]+[^\-_—|｜·]{2,14}(网|平台|中心|标讯|官网|信息网)\s*$", RegexOptions.Compiled);
    private static readonly Regex NotWord = new(@"[^\p{L}\p{Nd}]+", RegexOptions.Compiled);

    /// <summary>同一条公告在几个网站上各有一份，标题大同小异：去掉结尾的「- 某某网」和标点空格，剩下的一样就算同一条。</summary>
    public static string TitleKey(string title)
    {
        var t = title.Trim();
        for (var i = 0; i < 2; i++) t = SiteSuffix.Replace(t, "");
        t = NotWord.Replace(t, "").ToLowerInvariant();
        return t.Length > 40 ? t[..40] : t;
    }

    private static readonly Regex CnDate = new(@"(20\d{2})\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*日", RegexOptions.Compiled);
    private static readonly Regex IsoDate = new(@"(20\d{2})[-/.](\d{1,2})[-/.](\d{1,2})", RegexOptions.Compiled);

    /// <summary>从一段字里找公告日期，写成 2026-12-03；找不到返回空。日期不像真的（月、日不对）也返回空。</summary>
    public static string FindDate(string? text)
    {
        if (string.IsNullOrEmpty(text)) return "";
        var m = CnDate.Match(text);
        if (!m.Success) m = IsoDate.Match(text);
        if (!m.Success) return "";
        int y = int.Parse(m.Groups[1].Value), mo = int.Parse(m.Groups[2].Value), d = int.Parse(m.Groups[3].Value);
        return mo is >= 1 and <= 12 && d is >= 1 and <= 31 ? $"{y:0000}-{mo:00}-{d:00}" : "";
    }

    /// <summary>这个日期是不是太早了（早于今天往前 MaxAgeDays 天）。空的、读不懂的不算早。</summary>
    public static bool TooOld(string date, DateOnly today)
        => DateOnly.TryParseExact(date, "yyyy-MM-dd", out var d) && d < today.AddDays(-MaxAgeDays);

    /// <summary>交给模型判断的一条：编号、标题、网站、搜索引擎给的摘要。</summary>
    public record Candidate(int N, string Title, string Site, string Snippet);

    /// <summary>模型的判断。Type 是 Types 里的一种，或者 none（不是线索）。别的几项标题和摘要里没写就是空的。</summary>
    public record Verdict(int N, string Type, string Buyer, string Item, string Region, string Date, string Budget);

    public const string JudgeSystem = """
        你在帮一家做反应釜、高压釜、聚合装置、加氢装置的设备公司，从搜索结果里挑商机。
        下面每一条是搜到的一个网页：编号、标题、网站、摘要。逐条判断它是哪一种，只输出一个 JSON 数组，每条一项，不要写别的字：
        [{"n":1,"type":"tender","buyer":"南京工业大学","item":"实验反应釜","region":"江苏南京","date":"2026-12-02","budget":""}]

        type 只能是下面五种之一：
        - tender：有人正在买，还没定卖家（招标公告、采购公告、竞价公告、询价公告、比选公告）
        - plan：打算买，还没开始（采购意向、采购计划、招标预告）
        - award：已经定了卖家（中标公告、成交公告、结果公告）
        - eia：要新建、扩建、改造生产装置的项目（环评受理公示、拟批准公示、公众参与公示），装置里用得到反应釜这类设备
        - none：不是上面几种。卖设备的广告、招标网站的栏目页和汇总页、新闻、文章、和反应设备无关的，都是 none

        buyer 写买方或建设单位的名字；item 写要买的东西或项目内容，20 个字以内；region 写省和市；date 写公告日期，格式 年-月-日；budget 写预算金额。
        这几项只照标题和摘要里写着的填，没写就留空字符串，不要猜。拿不准它是不是一条真的公告，就写 none。
        """;

    public static string JudgePrompt(IReadOnlyList<Candidate> items)
    {
        var sb = new StringBuilder();
        foreach (var c in items)
            sb.Append(c.N).Append(". 标题：").Append(Clip(c.Title, 120)).Append("｜网站：").Append(c.Site).Append("｜摘要：").Append(Clip(c.Snippet, 220)).Append('\n');
        sb.Append("一共 ").Append(items.Count).Append(" 条，每条都要有一项。只输出 JSON 数组。");
        return sb.ToString();
    }

    /// <summary>读模型的回话。读不懂返回空表（这一批下次再判）；编号对不上的、种类不认识的那几项丢掉。</summary>
    public static IReadOnlyList<Verdict> ParseVerdicts(string? reply, int count)
    {
        var list = new List<Verdict>();
        if (string.IsNullOrWhiteSpace(reply)) return list;
        var s = Regex.Replace(reply, @"<think>.*?</think>", "", RegexOptions.Singleline);
        int a = s.IndexOf('['), b = s.LastIndexOf(']');
        if (a < 0 || b <= a) return list;
        try
        {
            using var doc = JsonDocument.Parse(s[a..(b + 1)]);
            if (doc.RootElement.ValueKind != JsonValueKind.Array) return list;
            var seen = new HashSet<int>();
            foreach (var e in doc.RootElement.EnumerateArray())
            {
                if (e.ValueKind != JsonValueKind.Object) continue;
                var n = Int(e, "n");
                if (n < 1 || n > count || !seen.Add(n)) continue;
                var type = Str(e, "type").ToLowerInvariant();
                if (type != "none" && !Types.Contains(type)) continue;
                var date = FindDate(Str(e, "date"));
                list.Add(new Verdict(n, type, Clip(Str(e, "buyer"), 60), Clip(Str(e, "item"), 40), Clip(Str(e, "region"), 20), date, Clip(Str(e, "budget"), 30)));
            }
        }
        catch (JsonException) { list.Clear(); }
        return list;
    }

    /// <summary>编号：写成数或写成字的数都认，别的返回 -1。</summary>
    private static int Int(JsonElement o, string name)
    {
        if (!o.TryGetProperty(name, out var v)) return -1;
        if (v.ValueKind == JsonValueKind.Number) return v.TryGetInt32(out var i) ? i : -1;
        return v.ValueKind == JsonValueKind.String && int.TryParse(v.GetString(), out var j) ? j : -1;
    }

    private static string Str(JsonElement o, string name) =>
        o.TryGetProperty(name, out var v) && v.ValueKind == JsonValueKind.String ? (v.GetString() ?? "").Trim() : "";

    public static string Clip(string? s, int n)
    {
        var t = Regex.Replace(s ?? "", @"\s+", " ").Trim();
        return t.Length <= n ? t : t[..n] + "…";
    }

    /// <summary>网址里的网站名（去掉 www.）。读不出来返回空。</summary>
    public static string HostOf(string url)
        => Uri.TryCreate(url, UriKind.Absolute, out var u) && (u.Scheme == Uri.UriSchemeHttp || u.Scheme == Uri.UriSchemeHttps) ? u.Host.ToLowerInvariant() : "";
}
