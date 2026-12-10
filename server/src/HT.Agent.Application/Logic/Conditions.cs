using System.Text.Json;

namespace HT.Agent.Application.Logic;

/// <summary>对话右侧「这次用到的 · 条件」：从用户这句话里摘出他给的条件（参数名称和取值、材料牌号、介质……）。
/// 用一次快速的模型调用（不思考、不给工具、回答短），和回答同时跑，不耽误回答。
/// 摘出来的每一条都对回原话：取值里的数字必须是原话里有的，不带数字的（如材料牌号）整段要在原话里出现过；对不上的丢掉——
/// 界面上写「你说的」，就只能是用户真说过的。</summary>
public static class Conditions
{
    public const int MaxItems = 12;

    public const string Prompt = """
        从用户这句话里摘出他给的条件：要算、要选、要做的东西的参数名称和取值（带单位）、材料牌号、介质、工况、数量等。
        只摘原话里明确写了的；不推算、不换算、不补原话里没有的数和单位；问句本身、客套话不算条件。没有条件就输出 []。
        只输出一个 JSON 数组，不要别的文字：[{"label":"设计压力","value":"0.6 MPa"},{"label":"材料","value":"Q345R"}]
        label 用简短的中文名称（2–8 个字），原话没说名称的按常见叫法起（如「180 ℃」叫「温度」）；value 照原话写。最多 12 条。
        """;

    /// <summary>值得摘吗：带数字（条件基本都带数，材料牌号也带），太短太长的不摘。</summary>
    public static bool ShouldExtract(string question)
        => question.Length is >= 4 and <= 4000 && question.Any(char.IsAsciiDigit);

    public sealed record Item(string Label, string Value);

    /// <summary>解析模型给的 JSON，逐条对回原话；解析不了、对不上的都丢掉。</summary>
    public static List<Item> Parse(string raw, string question)
    {
        var list = new List<Item>();
        if (string.IsNullOrWhiteSpace(raw)) return list;
        var a = raw.IndexOf('[');
        var b = raw.LastIndexOf(']');
        if (a < 0 || b <= a) return list;
        JsonElement arr;
        try { arr = JsonDocument.Parse(raw[a..(b + 1)]).RootElement; }
        catch (JsonException) { return list; }
        if (arr.ValueKind != JsonValueKind.Array) return list;

        var said = CitationCheck.Numbers(question).ToHashSet();
        var flat = Squash(question);
        foreach (var x in arr.EnumerateArray())
        {
            if (x.ValueKind != JsonValueKind.Object) continue;
            var label = Str(x, "label");
            var value = Str(x, "value");
            if (label.Length is 0 or > 16 || value.Length is 0 or > 40) continue;
            var nums = CitationCheck.Numbers(value).ToList();
            var ok = nums.Count > 0 ? nums.All(said.Contains) : flat.Contains(Squash(value), StringComparison.OrdinalIgnoreCase);
            if (!ok) continue;
            if (list.Any(i => i.Label == label)) continue;
            list.Add(new Item(label, value));
            if (list.Count >= MaxItems) break;
        }
        return list;
    }

    private static string Str(JsonElement o, string name)
        => o.TryGetProperty(name, out var v) && v.ValueKind == JsonValueKind.String ? (v.GetString() ?? "").Trim() : "";

    /// <summary>比对用：去掉空白。</summary>
    private static string Squash(string s) => new(s.Where(c => !char.IsWhiteSpace(c)).ToArray());
}
