using System.Text.Json;

namespace HT.Agent.Domain;

/// <summary>存在一个文本列里的一串代号（JSON 字符串数组），比如本人卸载的技能。坏了的、空的都当没有。</summary>
public static class CodeList
{
    public static List<string> Parse(string? raw)
    {
        if (string.IsNullOrWhiteSpace(raw)) return [];
        try { return JsonSerializer.Deserialize<List<string>>(raw) ?? []; }
        catch (JsonException) { return []; }
    }

    public static string Write(IEnumerable<string> codes) => JsonSerializer.Serialize(codes.Distinct().ToList());
}
