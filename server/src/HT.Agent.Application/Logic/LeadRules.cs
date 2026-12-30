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
    /// <summary>公告日期比这还早的不要（搜索引擎会混进老的，十年前的都有；日期怎么认见 GuessDate、PageDate）。</summary>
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

    private static readonly Regex CnDate = new(@"(?<!\d)((?:19|20)\d{2})\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*日", RegexOptions.Compiled);
    // 分隔的除了 - / . 还有长横线：漳州市政府网站的发布时间写的是「2026—12—21 10:08」
    private static readonly Regex IsoDate = new(@"(?<!\d)((?:19|20)\d{2})[-/.—–－](\d{1,2})[-/.—–－](\d{1,2})(?!\d)", RegexOptions.Compiled);

    /// <summary>从一段字里找公告日期，写成 2026-12-03；找不到返回空。日期不像真的（月、日不对）也返回空。</summary>
    public static string FindDate(string? text)
    {
        if (string.IsNullOrEmpty(text)) return "";
        var m = CnDate.Match(text);
        if (!m.Success) m = IsoDate.Match(text);
        return m.Success && Day(m) is { } d ? Iso(d) : "";
    }

    private static string Iso(DateOnly d) => d.ToString("yyyy-MM-dd");

    private static DateOnly? Day(Match m)
    {
        int y = int.Parse(m.Groups[1].Value), mo = int.Parse(m.Groups[2].Value), d = int.Parse(m.Groups[3].Value);
        return mo is >= 1 and <= 12 && d >= 1 && d <= DateTime.DaysInMonth(y, mo) ? new DateOnly(y, mo, d) : null;
    }

    /// <summary>这段字从第 at 个字起正好是一个日期，就返回它。</summary>
    private static DateOnly? DateAt(string s, int at)
    {
        if (at >= s.Length) return null;
        var m = CnDate.Match(s, at);
        if (!m.Success || m.Index != at) m = IsoDate.Match(s, at);
        return m.Success && m.Index == at ? Day(m) : null;
    }

    /// <summary>一段字里写着的所有日期（年月日齐全的），按出现的先后。</summary>
    public static List<DateOnly> Dates(string? text)
    {
        var list = new List<(int At, DateOnly Day)>();
        if (string.IsNullOrEmpty(text)) return [];
        foreach (var re in new[] { CnDate, IsoDate })
            foreach (Match m in re.Matches(text))
                if (Day(m) is { } d) list.Add((m.Index, d));
        return list.OrderBy(x => x.At).Select(x => x.Day).ToList();
    }

    /// <summary>这个日期是不是太早了（早于今天往前 MaxAgeDays 天）。空的、读不懂的不算早：没认出日期的另有说法（见 GuessDate），不在这里放行或丢掉。</summary>
    public static bool TooOld(string date, DateOnly today)
        => DateOnly.TryParseExact(date, "yyyy-MM-dd", out var d) && d < today.AddDays(-MaxAgeDays);

    // ── 公告日期到底是哪天 ──
    // 搜索时带了「只要最近一个月」，但搜索引擎（现在只有 360 在出结果）是按它自己记的网页时间筛的，十年前的老网页照样混进来；
    // 它也不给发布日期。所以日期要自己认，认的先后：网址里的日期 → 标题和摘要里的 → 标题里写的年份 → 打开原文读（LeadService 去取，这里只管读）。
    // 都认不出来的不当成新的：照样收，但排在最后、标明「没认出日期」，不算进「近 7 天」。

    /// <summary>认出来的公告日期和它是从哪认的。By：url 网址 / text 标题和摘要 / title 标题里的年份（只用来判太早）/ page 原文 / none 都试过了没认出来。</summary>
    public record DateGuess(string Date, string By);

    private static readonly Regex UrlYmd = new(@"(?<!\d)((?:19|20)\d{2})[-/_.]?(0[1-9]|1[0-2])[-/_.]?(0[1-9]|[12]\d|3[01])(?!\d)", RegexOptions.Compiled);
    private static readonly Regex UrlYmdLoose = new(@"(?<!\d)((?:19|20)\d{2})([-/_.])(\d{1,2})\2(\d{1,2})(?!\d)", RegexOptions.Compiled);

    /// <summary>网址里带的发布日期：政府、学校网站的地址里多半有（…/201603/t20160321_123.html、…/art/2016/3/21/art_1.html、…/2016/0321/c1a2/page.htm）。
    /// 只看路径，不看问号后面的（那里常是版本号、时间戳）；年份早于 2000、晚于今天的不认；有几个取最靠后的。没有返回空。</summary>
    public static string UrlDate(string url, DateOnly today)
    {
        if (!Uri.TryCreate(url, UriKind.Absolute, out var u)) return "";
        var path = Uri.UnescapeDataString(u.AbsolutePath);
        var found = new List<(int At, DateOnly Day)>();
        foreach (Match m in UrlYmd.Matches(path))
            if (Day(m) is { } d) found.Add((m.Index, d));
        foreach (Match m in UrlYmdLoose.Matches(path))
            if (int.TryParse(m.Groups[3].Value, out var mo) && int.TryParse(m.Groups[4].Value, out var dd) && mo is >= 1 and <= 12
                && dd >= 1 && dd <= DateTime.DaysInMonth(int.Parse(m.Groups[1].Value), mo))
                found.Add((m.Index, new DateOnly(int.Parse(m.Groups[1].Value), mo, dd)));
        var ok = found.Where(x => x.Day.Year >= 2000 && x.Day <= today.AddDays(1)).OrderBy(x => x.At).ToList();
        return ok.Count > 0 ? Iso(ok[^1].Day) : "";
    }

    private static readonly Regex Ago = new(@"^\s*(?:(\d{1,3})\s*(分钟|小时|天|周|个月|年)前|(今天|昨天|前天))", RegexOptions.Compiled);

    /// <summary>摘要开头搜索引擎标的「7天前」「3小时前」「昨天」，算成哪一天。只认开头的；正文里的「三天前」不是网页的时间。</summary>
    public static DateOnly? AgoDate(string? snippet, DateOnly today)
    {
        if (string.IsNullOrEmpty(snippet) || Ago.Match(snippet) is not { Success: true } m) return null;
        if (m.Groups[3].Success) return today.AddDays(m.Groups[3].Value switch { "昨天" => -1, "前天" => -2, _ => 0 });
        var n = int.Parse(m.Groups[1].Value);
        return m.Groups[2].Value switch
        {
            "分钟" => today,
            "小时" => today.AddDays(-(n / 24)),
            "天" => today.AddDays(-n),
            "周" => today.AddDays(-7 * n),
            "个月" => today.AddMonths(-n),
            _ => today.AddYears(-n),
        };
    }

    /// <summary>从标题和摘要里认公告日期。模型给的日期，要标题或摘要里真的写着才认（它偶尔会自己编一个）；
    /// 不然用摘要开头搜索引擎标的那个；再不然用里面不晚于今天的最新的一个（截止日期在以后，不是公告日期）。没有返回空。</summary>
    public static string TextDate(string? title, string? snippet, string? modelDate, DateOnly today)
    {
        var ago = AgoDate(snippet, today);
        var inText = Dates(title).Concat(Dates(snippet)).ToList();
        if (DateOnly.TryParseExact(modelDate, "yyyy-MM-dd", out var md) && md <= today.AddDays(1) && (inText.Contains(md) || ago == md)) return Iso(md);
        if (ago is { } a) return Iso(a);
        if (DateAt((snippet ?? "").TrimStart(), 0) is { } lead && lead <= today.AddDays(1)) return Iso(lead);
        var past = inText.Where(d => d <= today.AddDays(1)).ToList();
        return past.Count > 0 ? Iso(past.Max()) : "";
    }

    private static readonly Regex TitleYearRe = new(@"(?<!\d)((?:19|20)\d{2})\s*年(?!产)", RegexOptions.Compiled);

    /// <summary>标题里写的年份里最晚的一个（「2019年度设备采购」「2023-2024年框架协议」算 2024）；「年产 2000 吨」这类不算。没有返回 0。</summary>
    public static int TitleYear(string? title)
        => TitleYearRe.Matches(title ?? "").Select(m => int.Parse(m.Groups[1].Value)).DefaultIfEmpty(0).Max();

    /// <summary>不打开原文能认出的公告日期：先看网址，再看标题和摘要；都没有、而标题里写的年份是前年或更早的，按那一年的年底算（只为判它太早）。
    /// 都认不出来返回空（By 也是空），由 LeadService 决定要不要打开原文读。</summary>
    public static DateGuess GuessDate(string url, string? title, string? snippet, string? modelDate, DateOnly today)
    {
        var u = UrlDate(url, today);
        if (u.Length > 0) return new DateGuess(u, "url");
        var year = TitleYear(title);
        if (year > 0 && year < today.Year - 1) return new DateGuess($"{year:0000}-12-31", "title");
        var t = TextDate(title, snippet, modelDate, today);
        return t.Length > 0 ? new DateGuess(t, "text") : new DateGuess("", "");
    }

    private static readonly Regex MetaTag = new(@"<meta\b[^>]*>", RegexOptions.IgnoreCase | RegexOptions.Compiled);
    private static readonly Regex MetaName = new(@"\b(?:name|property|itemprop)\s*=\s*[""']?([\w:.\-]+)", RegexOptions.IgnoreCase | RegexOptions.Compiled);
    private static readonly Regex MetaContent = new(@"\bcontent\s*=\s*[""']([^""']*)[""']", RegexOptions.IgnoreCase | RegexOptions.Compiled);
    // 网页自己标发布时间的几种写法。PubDate 是政府网站统一要求写的
    private static readonly string[] MetaDateNames =
    [
        "pubdate", "publishdate", "publish_date", "publish-date", "publishtime", "publish_time", "publishedtime", "firstpublishedtime", "datepublished",
        "article:published_time", "og:published_time", "og:release_date", "weibo:article:create_at", "dc.date", "dcterms.date", "dcterms.issued",
    ];
    // 网页里夹带的数据写的发布时间：给搜索引擎看的那段说明（schema.org 的 datePublished），或者网页自己带的一段数据（剑鱼标讯写的是 publishtime）。
    // 引号前面可能带反斜杠（数据是塞在脚本里的一段字）
    private static readonly Regex JsonDate = new(
        @"\\?""(?:datePublished|dateCreated|uploadDate|publishtime|publish_time|publishdate|publish_date|pubdate|pubtime|releasetime|release_time)\\?""\s*:\s*\\?""\s*(?=(?:19|20)\d{2})",
        RegexOptions.IgnoreCase | RegexOptions.Compiled);
    // 论坛的帖子（环评爱好者网 eiafans.com 这类）：「发表于 2020-9-24 17:27」，近几天的帖子日期藏在 title 里（<span title="2026-12-28 10:00:00">前天 10:00</span>）。
    // 一页里第一个是楼主发帖的时间
    private static readonly Regex PostedAt = new(@"发表于\s*(?:<span\b[^>]*?\btitle\s*=\s*[""'])?\s*(?=(?:19|20)\d{2})", RegexOptions.IgnoreCase | RegexOptions.Compiled);
    private static readonly Regex Labeled = new(
        @"(?:发布时间|发布日期|发文日期|发稿时间|发稿日期|成文日期|公示时间|公示日期|公告时间|公告日期|信息时间|信息日期|发表时间|发帖时间|发表于|发布于)\s*[:：]?\s*(?=(?:19|20)\d{2})",
        RegexOptions.Compiled);
    // 说得含糊的：光写「日期：」「时间：」「更新时间：」。有的网站这后面填的是打开网页的那一刻，所以排在最后认
    private static readonly Regex LabeledWeak = new(
        @"(?:更新时间|更新日期|(?<![\u4e00-\u9fff])(?:时间|日期))\s*[:：]?\s*(?=(?:19|20)\d{2})",
        RegexOptions.Compiled);

    private static readonly Regex FormTag = new(@"</?form\b[^>]*>", RegexOptions.IgnoreCase | RegexOptions.Compiled);

    /// <summary>认日期前先把 form 这层壳去掉（里面的字留着）。不少学校、政府的网站把整篇正文包在一个 form 里，
    /// 抽正文的时候 form 是整块丢掉的，正文连同「发布日期：」就全没了（华侨大学土木工程学院的采购公告就是这样没认出日期）。</summary>
    public static string Unwrap(string html) => FormTag.Replace(html, "");

    /// <summary>网页自己说的发布日期，没说返回 null。认的先后：meta 里的 PubDate 这类 → 网页里夹带的数据写的 datePublished、publishtime → 论坛帖子的「发表于」→
    /// 正文里「发布时间：」「发布日期：」后面的 → 正文里光写「日期：」「时间：」「更新时间：」后面的。晚于 latest 的不认。</summary>
    private static DateOnly? Claimed(string html, string body, DateOnly latest)
    {
        foreach (Match tag in MetaTag.Matches(html))
        {
            if (MetaName.Match(tag.Value) is not { Success: true } n || !MetaDateNames.Contains(n.Groups[1].Value.ToLowerInvariant())) continue;
            if (MetaContent.Match(tag.Value) is { Success: true } c && DateAt(c.Groups[1].Value.TrimStart(), 0) is { } d && d <= latest) return d;
        }
        foreach (var re in new[] { JsonDate, PostedAt })
            foreach (Match m in re.Matches(html))
                if (DateAt(html, m.Index + m.Length) is { } d && d <= latest) return d;
        foreach (var label in new[] { Labeled, LabeledWeak })
            foreach (Match m in label.Matches(body))
                if (DateAt(body, m.Index + m.Length) is { } d && d <= latest) return d;
        return null;
    }

    /// <summary>从原文里读公告日期。html 是网页原样，text 是去掉标签后的正文（WebText.Extract）。
    /// 先看网页自己说的发布日期（见 Claimed）。说的是近的、正文里别的日期却全都比它早一年以上，就不信它，按正文里最新的那个算：
    /// 有的网站「日期：」后面填的是打开网页的那一刻（pxlihua.com 一条 2013 年的招标公告就这样被当成了当天的，用户 2026-12-30 发来截图），
    /// 也有多年以后才转载的。真的新公告，正文里总有报名、开标、公示这些近的或者以后的日期。
    /// 网页没说发布日期的：正文里的日期全都太早（一个近的都没有），那它就是旧网页，取其中最新的一个；
    /// 有近的日期又说不清哪个是发布日期的（旁边常挂着别的新闻的日期），返回空，不乱猜。晚于今天的日期不当发布日期。</summary>
    public static string PageDate(string? html, string? text, DateOnly today)
    {
        var latest = today.AddDays(1);
        var body = text ?? "";
        var all = Dates(body).ToList();
        if (Claimed(html ?? "", body, latest) is { } said)
        {
            var others = all.Where(d => d != said).ToList();
            if (!TooOld(Iso(said), today) && others.Count > 0 && others.Max() < said.AddYears(-1)) return Iso(others.Max());
            return Iso(said);
        }
        var past = all.Where(d => d <= latest).ToList();
        return past.Count > 0 && TooOld(Iso(past.Max()), today) ? Iso(past.Max()) : "";
    }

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
