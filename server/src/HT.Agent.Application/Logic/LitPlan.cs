using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;

namespace HT.Agent.Application.Logic;

/// <summary>文献任务（后台跑的那种）的范围、进度和各段要模型做的事：筛选、读全文摘条件、整理结论。
/// 只放和数据库、网络无关的部分，方便单独测。</summary>
public static class LitPlan
{
    public static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web);

    /// <summary>范围：用户在对话里的卡片上确认过（可以改）。</summary>
    public sealed class Spec
    {
        /// <summary>查什么（一句话）。</summary>
        public string Topic { get; set; } = "";
        /// <summary>关键词，中英文都要有（英文检索效果更好）。</summary>
        public List<string> Keywords { get; set; } = [];
        public bool Papers { get; set; } = true;
        public bool Patents { get; set; } = true;
        /// <summary>最多检索多少篇。</summary>
        public int MaxPapers { get; set; } = 40;
        /// <summary>最多读多少篇全文。</summary>
        public int MaxFull { get; set; } = 15;
        /// <summary>时间上限（分钟），到了就用已经读到的整理。</summary>
        public int Minutes { get; set; } = 30;
        /// <summary>对比表的几列（每篇摘这几项），如「工段、温度、压力、停留时间」。</summary>
        public List<string> Fields { get; set; } = [];
        /// <summary>交什么、给谁用（如「5 m³ 预缩聚釜选型参考」）。</summary>
        public string Purpose { get; set; } = "";

        /// <summary>把范围收在能跑完的大小里；关键词、列去重去空。</summary>
        public Spec Clamp()
        {
            Topic = Clip(Topic.Trim(), 200);
            Purpose = Clip(Purpose.Trim(), 200);
            Keywords = Keywords.Select(k => Clip(k.Trim(), 80)).Where(k => k.Length > 0).Distinct(StringComparer.OrdinalIgnoreCase).Take(6).ToList();
            Fields = Fields.Select(f => Clip(f.Trim(), 16)).Where(f => f.Length > 0 && f != "page").Distinct().Take(6).ToList();
            if (Fields.Count == 0) Fields = ["条件", "结果"];
            if (Keywords.Count == 0 && Topic.Length > 0) Keywords = [Clip(Topic, 80)];
            MaxPapers = Math.Clamp(MaxPapers, 10, 60);
            MaxFull = Math.Clamp(MaxFull, 0, Math.Min(20, MaxPapers));
            Minutes = Math.Clamp(Minutes, 10, 60);
            if (!Papers && !Patents) Papers = true;
            return this;
        }
    }

    /// <summary>进度：界面上那张任务卡照着画。</summary>
    public sealed class Progress
    {
        /// <summary>search 检索 · screen 筛选 · download 下全文 · read 读全文 · organize 整理 · done 做完。</summary>
        public string Stage { get; set; } = "search";
        public int Found { get; set; }
        public int Relevant { get; set; }
        /// <summary>打算下全文的篇数（相关、有开放全文的，不超过上限）。</summary>
        public int FullWanted { get; set; }
        public int Downloaded { get; set; }
        /// <summary>读完全文的篇数。</summary>
        public int Read { get; set; }
        public long Bytes { get; set; }
        /// <summary>PDF 在文献沙箱里解析（沙箱连不上时在后端解析，这里记 false）。</summary>
        public bool Sandbox { get; set; } = true;
        public List<string> Notes { get; set; } = [];
        public List<Log> Logs { get; set; } = [];
        public List<Item> Items { get; set; } = [];

        public void Add(string text, string? detail = null)
        {
            Logs.Insert(0, new Log { At = DateTimeOffset.UtcNow, Text = Clip(text, 120), Detail = detail is null ? null : Clip(detail, 120) });
            if (Logs.Count > 12) Logs.RemoveRange(12, Logs.Count - 12);
        }
    }

    public sealed class Log
    {
        public DateTimeOffset At { get; set; }
        public string Text { get; set; } = "";
        public string? Detail { get; set; }
    }

    /// <summary>检索到的一篇。</summary>
    public sealed class Item
    {
        public int N { get; set; }
        /// <summary>论文 / 专利。</summary>
        public string Kind { get; set; } = "";
        public string Title { get; set; } = "";
        public string Meta { get; set; } = "";
        public string Year { get; set; } = "";
        public string Abstract { get; set; } = "";
        public string Url { get; set; } = "";
        public string? FullUrl { get; set; }
        public bool Relevant { get; set; }
        public string? Why { get; set; }
        /// <summary>读的是全文（否则只读了摘要）。</summary>
        public bool Full { get; set; }
        public bool Read { get; set; }
        public int Pages { get; set; }
        /// <summary>摘出的条件：每行是「列名 → 值」，可带 page。</summary>
        public List<Dictionary<string, string>> Rows { get; set; } = [];
        public string? Note { get; set; }
    }

    // ── 筛选 ────────────────────────────────────────────
    public static string ScreenPrompt(Spec s) => $"""
        你在帮工程师做文献调研。调研：{s.Topic}。要对比：{string.Join("、", s.Fields)}。
        下面是检索到的论文和专利（编号、标题、摘要）。逐篇判断和这次调研有没有关系：有没有可能给出要对比的那几项。
        只输出一个 JSON 数组，不要别的文字：[{"{"}"n":1,"relevant":true,"why":"讲连续缩聚的工艺条件"{"}"}]
        why 用中文，不超过 20 字。每篇都要判断。
        """;

    public static string ScreenInput(IEnumerable<Item> items)
    {
        var sb = new StringBuilder();
        foreach (var it in items)
            sb.AppendLine($"[{it.N}] {it.Kind}｜{it.Title}（{it.Meta}）\n{Clip(it.Abstract, 400)}\n");
        return sb.ToString();
    }

    /// <summary>编号 → (相关不相关, 理由)。解析不了返回空。</summary>
    public static Dictionary<int, (bool Relevant, string? Why)> ParseScreen(string raw)
    {
        var map = new Dictionary<int, (bool, string?)>();
        if (JsonArray(raw) is not { } arr) return map;
        foreach (var x in arr.EnumerateArray())
        {
            if (x.ValueKind != JsonValueKind.Object || !x.TryGetProperty("n", out var n) || !n.TryGetInt32(out var i)) continue;
            var rel = x.TryGetProperty("relevant", out var r) && r.ValueKind == JsonValueKind.True;
            map[i] = (rel, Str(x, "why") is { Length: > 0 } w ? Clip(w, 30) : null);
        }
        return map;
    }

    // ── 读全文：摘条件 ──────────────────────────────────
    public static string ExtractPrompt(Spec s) => $"""
        从这篇文献里摘出和调研有关的条件。调研：{s.Topic}。
        要摘的项：{string.Join("、", s.Fields)}。每项照原文写数值和单位；原文没写的写「—」。
        一篇里有几组条件（不同工段、不同实施例）就写几行，最多 6 行。只摘原文明确写了的，不推算、不换算。
        page 写这组条件在第几页（原文里有「[第 N 页]」标记；没有就空着）。
        只输出一个 JSON 对象，不要别的文字：{"{"}"rows":[{"{"}{string.Join(",", s.Fields.Select(f => $"\"{f}\":\"…\""))},"page":"3"{"}"}],"note":"一句话说这篇讲什么，不超过 40 字"{"}"}
        和调研无关就输出 {"{"}"rows":[],"note":"…"{"}"}。
        """;

    /// <summary>解析摘出来的条件；每个值里的数字必须在原文里出现过，对不上的值换成「—」（不让编的数进对比表）。全是「—」的行丢掉。</summary>
    public static (List<Dictionary<string, string>> Rows, string? Note) ParseExtract(string raw, IReadOnlyList<string> fields, string source)
    {
        var rows = new List<Dictionary<string, string>>();
        string? note = null;
        var a = raw.IndexOf('{');
        var b = raw.LastIndexOf('}');
        if (a < 0 || b <= a) return (rows, null);
        JsonElement o;
        try { o = JsonDocument.Parse(raw[a..(b + 1)]).RootElement; }
        catch (JsonException) { return (rows, null); }
        if (o.ValueKind != JsonValueKind.Object) return (rows, null);
        note = Str(o, "note") is { Length: > 0 } nt ? Clip(nt, 60) : null;
        if (!o.TryGetProperty("rows", out var arr) || arr.ValueKind != JsonValueKind.Array) return (rows, note);
        var said = CitationCheck.Numbers(source).ToHashSet();
        foreach (var r in arr.EnumerateArray().Take(6))
        {
            if (r.ValueKind != JsonValueKind.Object) continue;
            var row = new Dictionary<string, string>();
            var any = false;
            foreach (var f in fields)
            {
                var v = Clip(Str(r, f), 40);
                if (v.Length == 0 || v == "—" || v == "-") { row[f] = "—"; continue; }
                var nums = CitationCheck.Numbers(v).ToList();
                if (nums.Count > 0 && !nums.All(said.Contains)) { row[f] = "—"; continue; }
                row[f] = v;
                any = true;
            }
            if (!any) continue;
            var page = Str(r, "page");
            if (page.Length is > 0 and <= 6) row["page"] = page;
            rows.Add(row);
        }
        return (rows, note);
    }

    /// <summary>一行条件的简短说法（进度里「刚才在做」那几行用）：取前两项有值的。</summary>
    public static string RowBrief(Dictionary<string, string> row, IReadOnlyList<string> fields)
        => string.Join(" · ", fields.Where(f => row.TryGetValue(f, out var v) && v != "—").Take(3).Select(f => row[f]));

    // ── 整理 ────────────────────────────────────────────
    public static string SummaryPrompt(Spec s) => $"""
        你在给工程师写文献调研的结论。调研：{s.Topic}。{(s.Purpose.Length > 0 ? $"用途：{s.Purpose}。" : "")}
        下面是各篇摘出的条件（编号、来源、读的是全文还是只读了摘要）。只根据这些数据写，不加数据里没有的数。
        格式（Markdown，不要表格，系统另附对比表）：
        第一行「结论：……」一到两句。
        然后「### 条件范围（读了全文的 N 篇）」：每项一行「- 名称：范围 [编号][编号]」，范围只算读了全文的；只读了摘要的另起一行说明。
        {(s.Purpose.Length > 0 ? $"然后「### 对{Clip(s.Purpose, 30)}的意思」：两到四条建议，每条一行，写清依据。" : "然后「### 怎么用」：两到四条建议，每条一行，写清依据。")}
        最后一行「本结论根据公开文献整理，正式设计以有资质的设计单位为准。」
        引用写 [编号]，和下面的编号一致。
        """;

    public static string SummaryInput(Spec s, IEnumerable<Item> read)
    {
        var sb = new StringBuilder();
        foreach (var it in read)
        {
            sb.AppendLine($"[{it.N}] {it.Kind}{(it.Year.Length > 0 ? " · " + it.Year : "")}｜{it.Title}｜{(it.Full ? "读了全文" : "只读了摘要")}");
            foreach (var r in it.Rows)
                sb.AppendLine("  - " + string.Join("；", s.Fields.Select(f => $"{f} {r.GetValueOrDefault(f, "—")}")) + (r.TryGetValue("page", out var p) ? $"（第 {p} 页）" : ""));
            if (it.Rows.Count == 0 && it.Note is { Length: > 0 }) sb.AppendLine("  - " + it.Note);
        }
        return sb.ToString();
    }

    /// <summary>年份：从「期刊 · 2021 · 被引 12」里取。</summary>
    public static string YearOf(string meta) => Regex.Match(meta, @"\b(19|20)\d{2}\b") is { Success: true } m ? m.Value : "";

    /// <summary>去重用：标题只留字母数字和汉字，转小写。</summary>
    public static string TitleKey(string title) => new(title.ToLowerInvariant().Where(char.IsLetterOrDigit).ToArray());

    private static JsonElement? JsonArray(string raw)
    {
        if (string.IsNullOrWhiteSpace(raw)) return null;
        var a = raw.IndexOf('[');
        var b = raw.LastIndexOf(']');
        if (a < 0 || b <= a) return null;
        try
        {
            var e = JsonDocument.Parse(raw[a..(b + 1)]).RootElement;
            return e.ValueKind == JsonValueKind.Array ? e : null;
        }
        catch (JsonException) { return null; }
    }

    private static string Str(JsonElement o, string name)
        => o.TryGetProperty(name, out var v) ? v.ValueKind switch
        {
            JsonValueKind.String => (v.GetString() ?? "").Trim(),
            JsonValueKind.Number => v.GetRawText(),
            _ => "",
        } : "";

    public static string Clip(string s, int max) => string.IsNullOrEmpty(s) ? "" : s.Length <= max ? s : s[..max] + "…";
}
