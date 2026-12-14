using System.Text.Json;
using System.Text.Json.Nodes;

namespace HT.Agent.Application.Logic;

/// <summary>模型写到一半的 JSON（工具参数还在一段段来）：截到最后一个完整的值，把没合上的括号补上，解析出来。
/// 只在不太深的地方截（maxDepth 层以内的逗号、括号）：表格一行一行地出来，不会出现「一行只写了一半格子」。
/// 例：maxDepth = 3 时 {"kind":"x","data":{"rows":[{…},{…},{半行 → 截成 {"kind":"x","data":{"rows":[{…},{…}]}}。</summary>
public static class PartialJson
{
    public static JsonNode? Parse(string s, int maxDepth)
    {
        if (string.IsNullOrWhiteSpace(s)) return null;
        var stack = new List<char>();
        var safeLen = -1;
        char[] safeStack = [];
        bool inStr = false, esc = false;
        void Mark(int len) { safeLen = len; safeStack = [.. stack]; }

        for (var i = 0; i < s.Length; i++)
        {
            var c = s[i];
            if (inStr)
            {
                if (esc) esc = false;
                else if (c == '\\') esc = true;
                else if (c == '"') inStr = false;
                continue;
            }
            switch (c)
            {
                case '"': inStr = true; break;
                case '{':
                case '[':
                    stack.Add(c);
                    if (stack.Count == 1) Mark(i + 1);   // 最外层刚开头：至少是个空的
                    break;
                case '}':
                case ']':
                    if (stack.Count == 0) return null;   // 括号对不上：不是 JSON
                    stack.RemoveAt(stack.Count - 1);
                    if (stack.Count == 0) return TryParse(s[..(i + 1)]);   // 整个写完了
                    if (stack.Count <= maxDepth) Mark(i + 1);
                    break;
                case ',':
                    if (stack.Count <= maxDepth) Mark(i);
                    break;
            }
        }
        if (safeLen < 0) return null;
        var sb = new System.Text.StringBuilder(s, 0, safeLen, safeLen + safeStack.Length);
        for (var k = safeStack.Length - 1; k >= 0; k--) sb.Append(safeStack[k] == '{' ? '}' : ']');
        return TryParse(sb.ToString());
    }

    private static JsonNode? TryParse(string json)
    {
        try { return JsonNode.Parse(json); }
        catch (JsonException) { return null; }
    }
}
