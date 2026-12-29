using System.Text;
using System.Text.Encodings.Web;
using System.Text.Json;
using System.Text.Json.Nodes;

namespace HT.Agent.Application.Logic;

/// <summary>做 PPT 的「自由设计」：模型把每一页画成 SVG，沙箱里检查（htslides + PPT Master）、照报错改、转成可编辑的 PPT。
/// 这里是给模型的话（画图规则、每页的要求、改错的要求）和配色；跑流程在 PptDesignService。
/// 标题、页脚、页码由沙箱统一画（封面、过渡页、结尾除外），所以规则里让模型只画中间的内容区。</summary>
public static class PptDesign
{
    /// <summary>一页最多照报错改几轮；还不过就用固定版式（内容不丢）。</summary>
    public const int MaxFixRounds = 2;
    /// <summary>一份 PPT 同时画几页。</summary>
    public const int Parallel = 4;
    /// <summary>画和改加起来最多用几分钟；到点没画完的页用固定版式。</summary>
    public const int MaxMinutes = 12;
    public const int PageMaxTokens = 6000;

    /// <summary>配色。Theme：整份退回自带主题时用哪一套（htdeck 的主题）。</summary>
    public record Palette(string Code, string Name, string Theme, string Bg, string Dark, string Primary, string Accent, string Text, string Muted, string Soft, string Line);

    public static readonly Palette[] Palettes =
    [
        new("navy", "深海蓝", "navy", "#F8FAFC", "#1E293B", "#0F4C81", "#F59E0B", "#334155", "#64748B", "#E8EEF4", "#D5DEE8"),
        new("indigo", "靛蓝", "indigo", "#FFFFFF", "#1C1773", "#3A2BE8", "#F08C2E", "#1F2333", "#5B6075", "#F2F1FE", "#E3E5EC"),
        new("graphite", "石墨橙", "graphite", "#FFFFFF", "#24272C", "#3A3E45", "#E0662F", "#202328", "#5E636B", "#F6F4F2", "#E6E4E1"),
    ];

    /// <summary>按名字挑配色（「靛蓝」「RTQEN 靛蓝」「indigo」都认）；没写或不认识用深海蓝。</summary>
    public static Palette PickPalette(string? wanted)
    {
        var w = (wanted ?? "").Trim().ToLowerInvariant();
        if (w.Length == 0) return Palettes[0];
        foreach (var p in Palettes)
            if (w.Contains(p.Code) || w.Contains(p.Name)) return p;
        if (w.Contains("靛") || w.Contains("rtqen") || w.Contains("紫")) return Palettes[1];
        if (w.Contains("石墨") || w.Contains("橙") || w.Contains("灰") || w.Contains("黑")) return Palettes[2];
        return Palettes[0];
    }

    /// <summary>交给沙箱的配色（htslides 用它画标题、页脚和固定版式）。</summary>
    public static JsonObject DesignJson(Palette p) => new()
    {
        ["bg"] = p.Bg, ["dark"] = p.Dark, ["primary"] = p.Primary, ["accent"] = p.Accent,
        ["text"] = p.Text, ["muted"] = p.Muted, ["soft"] = p.Soft, ["line"] = p.Line,
    };

    static string DesignLine(Palette p) =>
        $"设计系统：背景色 {p.Bg}；深色（大标题、深色块）{p.Dark}；主色 {p.Primary}；强调色 {p.Accent}；正文色 {p.Text}；次要文字色 {p.Muted}；"
        + $"浅底色（卡片底、图标底）{p.Soft}；线条色 {p.Line}；另外可以用白色 #FFFFFF。字体不用写，系统统一设。";

    public const string Rules = """
        你是幻灯片设计师，把一页幻灯片画成一个 SVG。这个 SVG 会被程序转成 PowerPoint 里可编辑的文本框和形状，所以必须严格按下面的规则写。

        【格式规则，违反会被程序拒收】
        1. 只输出一个完整的 SVG，不要解释，不要代码块标记。根元素原样写成：
           <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1280 720">
           画布固定 1280×720。
        2. 根元素里的第一个元素必须是铺满画布的背景：<rect x="0" y="0" width="1280" height="720" fill="背景色"/>。
        3. 不能用：<style>、class、style 属性、mask、filter、foreignObject、textPath、<image>、动画、脚本、emoji。所有样式直接写成属性（fill、stroke、font-size、font-weight、opacity 等）。颜色只写 #RRGGBB，字母大写。坐标和尺寸只写数字，不带单位。
        4. 分组：页面上每个内容单元（每张卡片、每个步骤、图示、表格的每一行）各放在一个顶层 <g id="英文小写id" data-pptx-bounds="x y 宽 高"> 里，id 在本页唯一；bounds 是这个单元的外框，必须把组里所有图形和文字都包在里面。不要用一个 <g> 包住整页；不要有不在 <g> 里的文字。
           只起装饰作用的顶层图形（色块、线条、圆）可以不放进 <g>，但要写 id 和 data-pptx-role="decoration"。
        5. 文字用 <text x="" y="" font-size="" fill="">。一段话写在一个 <text> 里，换行用 <tspan x="和text相同的x" dy="行距">，行距取字号的 1.4 到 1.6 倍。居中的文字在 <text> 上写 text-anchor="middle"。文字里的 & 写成 &amp;，< 写成 &lt;。
        6. 文字不会自动换行，你必须自己算宽度：汉字和全角标点每个宽度≈字号，英文字母和数字每个≈字号的 0.6 倍。每一行的宽度都不能超出它所在 <g> 的 bounds，也不能超出画布；放不下就拆成多行或缩小字号。不同的文字之间不能重叠。
        7. 字号：封面标题 48–64，卡片里的小标题 22–28，正文 18–24，大数字 40–72，最小的字不小于 16。
        8. 可用的图形：rect（可带 rx 圆角）、circle、ellipse、line、polyline、polygon、path。箭头用 polygon 或 path 画出来。

        【内容规则，系统会逐字核对】
        9. 只用给你的文字，不要自己加内容：不要编数字、日期、公司名、人名、电话、邮箱、网址、地址、口号、英文装饰词。给你的文字里的数字和单位原样照写。可以自己加的只有序号（01、02……）。
        10. 给你的每一条文字都要出现在页面上，不要漏、不要改写。

        【设计要求】
        - 元素对齐、间距一致，留出空白，不要塞满。
        - 不要做成整页的文字列表：按给你的版式，把内容做成数字卡片、对比、流程、时间线、表格、图示。内容讲设备、流程、安全的时候，用基本图形画简单的示意图或图标（釜、阀、仪表、盾牌、时钟这一类），几个图形拼出来就行，不要画复杂的。
        - 卡片的高度按里面的内容定，不要留半张空卡片；内容少的时候把整组内容放在可用区域的正中，不要全挤在上面。
        - 只用给定设计系统里的颜色。强调色只用在最要紧的一两处。
        """;

    public const string Example = """
        <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1280 720">
          <rect x="0" y="0" width="1280" height="720" fill="#F8FAFC"/>
          <g id="card-pressure" data-pptx-bounds="80 270 350 220">
            <rect x="80" y="270" width="350" height="220" rx="12" fill="#FFFFFF" stroke="#D5DEE8" stroke-width="1"/>
            <rect x="80" y="270" width="350" height="6" fill="#0F4C81"/>
            <text x="110" y="348" font-size="52" font-weight="bold" fill="#0F4C81">2.5 MPa</text>
            <text x="110" y="398" font-size="20" fill="#334155">设计压力<tspan x="110" dy="30">工作压力 2.0 MPa</tspan><tspan x="110" dy="30">安全阀整定 2.3 MPa</tspan></text>
          </g>
          <g id="card-temp" data-pptx-bounds="465 270 350 220">
            <rect x="465" y="270" width="350" height="220" rx="12" fill="#FFFFFF" stroke="#D5DEE8" stroke-width="1"/>
            <rect x="465" y="270" width="350" height="6" fill="#0F4C81"/>
            <text x="495" y="348" font-size="52" font-weight="bold" fill="#0F4C81">250 ℃</text>
            <text x="495" y="398" font-size="20" fill="#334155">设计温度<tspan x="495" dy="30">电加热，控温精度 ±1 ℃</tspan></text>
          </g>
          <g id="card-material" data-pptx-bounds="850 270 350 220">
            <rect x="850" y="270" width="350" height="220" rx="12" fill="#FFFFFF" stroke="#D5DEE8" stroke-width="1"/>
            <rect x="850" y="270" width="350" height="6" fill="#F59E0B"/>
            <text x="880" y="348" font-size="52" font-weight="bold" fill="#0F4C81">316L</text>
            <text x="880" y="398" font-size="20" fill="#334155">接液材质<tspan x="880" dy="30">磁力密封搅拌</tspan><tspan x="880" dy="30">转速 0–1000 r/min</tspan></text>
          </g>
        </svg>
        """;

    static readonly JsonSerializerOptions Plain = new() { Encoder = JavaScriptEncoder.UnsafeRelaxedJsonEscaping };

    static readonly HashSet<string> FreeTypes = ["cover", "section", "end"];

    /// <summary>这一页给模型看的内容：去掉 type、image、svg 这些不是文字的字段。</summary>
    static string ContentJson(JsonObject page)
    {
        var o = new JsonObject();
        foreach (var kv in page)
            if (kv.Key is not ("type" or "image" or "svg") && kv.Value is not null) o[kv.Key] = kv.Value.DeepClone();
        return o.ToJsonString(Plain);
    }

    static string TypeName(string type) => type switch { "cover" => "封面", "section" => "章节过渡页", "end" => "结尾页", "toc" => "目录页", _ => "内容页" };

    /// <summary>没有策划结果时每种页面的默认版式（按页码换着用，免得各页一个样）。</summary>
    public static string DefaultLayout(string type, int index) => type switch
    {
        "cover" => "左边大标题和副标题，右边用基本图形画一个和主题有关的简单示意图",
        "section" => "整页主色背景，大标题靠左，旁边一个大的装饰图形",
        "end" => "标题居中，下面一条强调色短线和副标题",
        "toc" => "两列目录，每项一个序号色块加标题",
        "num" => "数字卡片横排，数字用大字号，每张卡片配一个简单图标",
        "table" => "表格：主色表头白字、隔行浅底色、第一列加粗，每一行一个 <g>",
        "img" => "左边照片，右边要点逐条排开",
        "items" => (index % 3) switch
        {
            0 => "横排卡片，每张卡片顶部一个简单图标",
            1 => "左边一个示意图，右边每一点一张横条卡片",
            _ => "带序号的步骤，用箭头连起来",
        },
        _ => index % 2 == 0 ? "左边一个主色大色块放最要紧的一条，右边其余要点逐条排开，每条前面一个小图形" : "要点做成两列卡片，每张卡片一个序号",
    };

    /// <summary>画之前先让模型看全篇，给每页定一个版式（各页不重复、适合内容）。</summary>
    public const string PlanSystem = "你是资深的演示文稿设计师。";

    public static string PlanPrompt(JsonArray pages)
    {
        var sb = new StringBuilder();
        sb.AppendLine("下面是一份幻灯片每一页的内容。给每一页定一个版式（一两句话：用什么形式、怎么摆、配什么简单图示），要求各页的版式不重复、适合内容：");
        sb.AppendLine("- 数字多的用数字卡片；有先后顺序的用流程或时间线；讲设备结构的用「左边示意图 + 右边引线说明」；做比较的用表格或左右对比；并列的几点用带图标的卡片；type 是 table 的一定用表格。");
        sb.AppendLine("- 封面、过渡页、结尾也说一下怎么摆（比如左边大标题、右边用基本图形画一个设备示意）。");
        sb.AppendLine("- 只说版式，不要改内容、不要加内容。图示只能用矩形、圆、线、多边形这些基本图形拼，不要照片。");
        sb.AppendLine($"只输出一个 JSON 数组，正好 {pages.Count} 个字符串，顺序和下面的页一致，不要解释。");
        sb.AppendLine();
        for (var i = 0; i < pages.Count; i++)
            if (pages[i] is JsonObject p)
                sb.AppendLine($"第 {i + 1} 页（type={p["type"]}）：{ContentJson(p)}");
        return sb.ToString();
    }

    /// <summary>读策划结果：正好每页一条才用，否则返回 null（用默认版式）。</summary>
    public static string[]? ParsePlan(string? text, int count)
    {
        var s = text ?? "";
        int i = s.IndexOf('['), j = s.LastIndexOf(']');
        if (i < 0 || j <= i) return null;
        try
        {
            if (JsonNode.Parse(s[i..(j + 1)]) is not JsonArray arr || arr.Count != count) return null;
            var list = arr.Select(x => x switch
            {
                JsonValue v => v.ToString().Trim(),
                JsonObject o => (o["layout"]?.ToString() ?? "").Trim(),
                _ => "",
            }).ToArray();
            return list.All(x => x.Length > 0) ? list.Select(x => x.Length > 200 ? x[..200] : x).ToArray() : null;
        }
        catch (JsonException) { return null; }
    }

    /// <summary>让模型画一页的话。</summary>
    public static string PagePrompt(Palette palette, JsonObject page, int index, int total, string layout)
    {
        var type = page["type"]?.ToString() ?? "list";
        var sb = new StringBuilder();
        sb.AppendLine(DesignLine(palette));
        sb.AppendLine();
        sb.AppendLine("下面是一页合格的内容页例子（只示范格式和写法，版式、颜色不要照抄）：");
        sb.AppendLine(Example);
        sb.AppendLine();
        sb.AppendLine($"现在画这一页：第 {index} 页，共 {total} 页，是{TypeName(type)}。");
        if (FreeTypes.Contains(type))
            sb.AppendLine("这一页整页由你画（系统不加标题和页脚）：大标题要醒目，可以用大色块和基本图形装饰；内容离画布四边至少 60。");
        else
        {
            sb.AppendLine($"这一页的标题「{page["title"]}」" + (page["subtitle"] is { } st && st.ToString().Length > 0 ? $"、副标题「{st}」" : "")
                + "和页脚、页码由系统统一画在固定位置，你不要画，也不要再写一遍。");
            sb.AppendLine("你只画中间的内容区：x 从 80 到 1200，y 从 150 到 640。这个范围以外不要放任何文字和内容（背景那个矩形除外）。");
        }
        if (page["image"] is { } img && img.ToString().Length > 0)
            sb.AppendLine("这一页有一张照片，由系统放进去：你画一个 <rect id=\"photo\" x=\"\" y=\"\" width=\"\" height=\"\" fill=\"浅底色\"/> 留出照片的位置"
                + "（宽高比大约 4:3，宽不小于 400，高不小于 300），放在它自己的顶层 <g> 里，上面不要压文字。");
        sb.AppendLine($"版式：{layout}");
        sb.AppendLine("这一页的内容（JSON 里所有的字符串值都要出现在页面上；键名不要出现" + (FreeTypes.Contains(type) ? "" : "；title、subtitle 系统已经画了，不要再写") + "）：");
        sb.AppendLine(ContentJson(page));
        return sb.ToString();
    }

    /// <summary>检查没过，让模型照着问题改的话。last：它上次画的（太长截断）。</summary>
    public static string FixPrompt(string pagePrompt, string? last, IReadOnlyList<string> problems)
    {
        var sb = new StringBuilder(pagePrompt);
        sb.AppendLine();
        if (!string.IsNullOrWhiteSpace(last))
        {
            sb.AppendLine("你上次画的是：");
            sb.AppendLine(last.Length > 12000 ? last[..12000] : last);
            sb.AppendLine();
        }
        sb.AppendLine("检查程序报了这些必须改的问题（里面的 sys-title、sys-footer 是系统画的标题和页脚，你动不了它们，要改的是你自己画的部分）：");
        foreach (var p in problems.Take(10)) sb.AppendLine("- " + (p.Length > 600 ? p[..600] : p));
        sb.AppendLine();
        sb.AppendLine("把这些问题全部改掉，其它地方尽量不动，重新输出完整的 SVG。如果上次没写完，就把图形画简单些、元素少一些。");
        return sb.ToString();
    }

    /// <summary>沙箱返回的问题清单 {"3": ["…"]} → 页码 → 问题。0 是对不上具体哪一页的，不要。</summary>
    public static Dictionary<int, List<string>> Problems(JsonNode? report)
    {
        var map = new Dictionary<int, List<string>>();
        if (report?["problems"] is not JsonObject o) return map;
        foreach (var kv in o)
        {
            if (!int.TryParse(kv.Key, out var n) || n <= 0 || kv.Value is not JsonArray arr) continue;
            var list = arr.Select(x => x?.ToString() ?? "").Where(x => x.Length > 0).ToList();
            if (list.Count > 0) map[n] = list;
        }
        return map;
    }

    /// <summary>做完以后给模型的话和文件卡上的检查项。fallback：改了几轮还不过、用了固定版式的页码。</summary>
    public static (string ForModel, List<string> Checks) Report(int slides, IReadOnlyList<int> fallback, int fixedPages, string paletteName)
    {
        var checks = new List<string> { $"{slides} 页", "没有字超出框", "没有自己加的内容" };
        if (fixedPages > 0) checks.Add($"{fixedPages} 页照检查结果改过");
        var sb = new StringBuilder($"这份是「自由设计」做的：每一页的版式和图示是模型按内容画的，配色「{paletteName}」，标题、页脚、页码是系统统一加的。");
        if (fallback.Count > 0)
        {
            checks.Add($"{fallback.Count} 页用了固定版式");
            sb.Append($"第 {string.Join("、", fallback)} 页画了几遍都没通过检查，换成了固定版式（内容都在，样子朴素一些）：在回答里照实说一句，不要为这个再调一次 make_ppt。");
        }
        sb.AppendLine();
        return (sb.ToString(), checks);
    }
}
