using System.Text.Json;

namespace HT.Agent.Application.Logic;

/// <summary>意图识别小模型的训练例子：从已经存下的问答里整理「这句话 → 怎么处理（直接答 / 先问清楚 / 多步任务 / 开文献任务）→ 用了哪些工具」，
/// 再按员工的反馈分成「确认过的」（点了有帮助）、「没反馈的」（也没被记成错题）和「排除的」（点了没帮上、记成错题）。
/// 不另外记东西：每条回答本来就存着用了哪些工具、有没有列计划、有没有停下来问。</summary>
public static class IntentData
{
    /// <summary>攒够多少条再训练。</summary>
    public const int Target = 1000;

    /// <summary>不算「用了什么工具」的步骤（列计划、思考、翻技能、自查）。</summary>
    private static readonly HashSet<string> Quiet = ["plan", "think", "use_skill", "retry", "check", "file_check"];

    public sealed record Label(string Route, List<string> Tools);

    /// <summary>从一条回答存下的记录里读出怎么处理的、用了哪些工具。读不出来（老数据、别的模式）返回 null。</summary>
    public static Label? From(string? payloadJson)
    {
        if (string.IsNullOrWhiteSpace(payloadJson)) return null;
        JsonElement root;
        try { root = JsonDocument.Parse(payloadJson).RootElement; }
        catch (JsonException) { return null; }
        if (root.ValueKind != JsonValueKind.Object || !root.TryGetProperty("kind", out var k) || k.GetString() != "assistant") return null;
        if (root.TryGetProperty("interrupted", out var intr) && intr.ValueKind == JsonValueKind.True) return null;

        var tools = new List<string>();
        if (root.TryGetProperty("steps", out var steps) && steps.ValueKind == JsonValueKind.Array)
            foreach (var s in steps.EnumerateArray())
                if (s.ValueKind == JsonValueKind.Object && s.TryGetProperty("tool", out var t) && t.GetString() is { Length: > 0 } name
                    && !Quiet.Contains(name) && !tools.Contains(name))
                    tools.Add(name);

        var lit = root.TryGetProperty("artifacts", out var arts) && arts.ValueKind == JsonValueKind.Array
                  && arts.EnumerateArray().Any(a => a.ValueKind == JsonValueKind.Object && a.TryGetProperty("kind", out var ak) && ak.GetString() == "lit_offer");
        var asked = root.TryGetProperty("ask", out var ask) && ask.ValueKind == JsonValueKind.Object;
        var planned = root.TryGetProperty("plan", out var plan) && plan.ValueKind == JsonValueKind.Object
                      && plan.TryGetProperty("items", out var items) && items.ValueKind == JsonValueKind.Array && items.GetArrayLength() > 0;
        var route = lit ? "lit_task" : asked ? "ask" : planned ? "plan" : tools.Count == 0 ? "direct" : "tools";
        return new Label(route, tools);
    }

    public static string RouteLabel(string route) => route switch
    {
        "direct" => "直接答", "tools" => "查了再答", "plan" => "多步任务", "ask" => "先问清楚", "lit_task" => "开文献任务", _ => route,
    };
}
