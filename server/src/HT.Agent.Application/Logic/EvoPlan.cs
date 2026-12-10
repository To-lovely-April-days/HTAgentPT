using System.Text;
using System.Text.Json;

namespace HT.Agent.Application.Logic;

/// <summary>自我改进：从一道错题找原因、提改法（别名 / 技能 / 公司规则 / 记忆），挑受影响的测试题。
/// 只放和数据库、模型调用无关的部分，方便单独测。</summary>
public static class EvoPlan
{
    public static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web);
    public static readonly string[] Types = ["alias", "skill", "rule", "memory"];
    public static readonly string[] Categories = ["missing", "parse", "alias", "crowded", "model", "not_issue"];

    /// <summary>要改的内容（按类型用其中几项）。</summary>
    public sealed class Change
    {
        /// <summary>别名：资料里的标准说法。</summary>
        public string? Value { get; set; }
        /// <summary>别名：问的人会这么叫。</summary>
        public List<string> Aliases { get; set; } = [];
        /// <summary>技能：改哪个、加的一两行。</summary>
        public Guid? SkillId { get; set; }
        public string? SkillName { get; set; }
        public string? Add { get; set; }
        /// <summary>公司规则、记忆的那一句。</summary>
        public string? Text { get; set; }
        /// <summary>记忆：记在谁那里、哪一类（偏好 / 工作 / 客户）。</summary>
        public Guid? UserId { get; set; }
        public string? UserName { get; set; }
        public string? Kind { get; set; }
    }

    /// <summary>试改法时生效的那一条（只在测试的那次问答里生效，不上线）。</summary>
    public sealed record Trial(string Type, Change Change);

    /// <summary>一句话说改什么（列表和改动记录里用）。</summary>
    public static string Title(string type, Change c) => type switch
    {
        "alias" => $"「{c.Aliases.FirstOrDefault() ?? ""}」= {c.Value}{(c.Aliases.Count > 1 ? "、" + string.Join("、", c.Aliases.Skip(1)) : "")}",
        "skill" => $"「{c.SkillName}」：{c.Add}",
        "rule" => c.Text ?? "",
        "memory" => $"{c.UserName}：{c.Text}",
        _ => "",
    };

    /// <summary>同一件事合并成一条改法用的键（别名按标准说法；技能按技能和加的话；规则、记忆按那句话）。</summary>
    public static string Key(string type, Change c) => type switch
    {
        "alias" => "alias:" + EvalScoring.Norm(c.Value),
        "skill" => $"skill:{c.SkillId}:{EvalScoring.Norm(c.Add)}",
        "rule" => "rule:" + EvalScoring.Norm(c.Text),
        "memory" => $"memory:{c.UserId}:{EvalScoring.Norm(c.Text)}",
        _ => type,
    };

    /// <summary>检查、收口：缺了关键的就不要这条改法（返回 null）。</summary>
    public static Change? Clean(string type, Change c)
    {
        string? T(string? s, int max) => string.IsNullOrWhiteSpace(s) ? null : LitPlan.Clip(s.Trim(), max);
        c.Value = T(c.Value, 60);
        c.Aliases = c.Aliases.Select(a => T(a, 60)).Where(a => a is not null && a != c.Value).Select(a => a!).Distinct().Take(6).ToList();
        c.Add = T(c.Add, 300);
        c.Text = T(c.Text, 300);
        c.SkillName = T(c.SkillName, 60);
        c.UserName = T(c.UserName, 40);
        c.Kind = c.Kind is "偏好" or "工作" or "客户" ? c.Kind : "工作";
        return type switch
        {
            "alias" when c.Value is not null && c.Aliases.Count > 0 => c,
            "skill" when c.SkillId is not null && c.Add is not null => c,
            "rule" when c.Text is not null => c,
            "memory" when c.UserId is not null && c.Text is not null => c,
            _ => null,
        };
    }

    // ── 找原因、提改法 ─────────────────────────────────
    public const string ProposePrompt = """
        你在帮管理员改进公司的智能助手。下面是一道答得不好的题：谁问的、问了什么、助手怎么答的、提问人补的话、系统从检索记录里核对出来的事实。
        先判断错在哪一步（category 选一个）：
          missing 资料里本来就没有；parse 资料有但解析出错（表格、扫描件读错）；alias 说法对不上（问的人用的叫法和资料里不一样）；
          crowded 被别的资料挤掉（相关的排在后面没用上）；model 资料查到了但模型答错、答不全；not_issue 其实没问题。
        再看能不能用下面四种改法之一修好（修不了就 proposal 写 null，比如资料里本来就没有，要人去补资料）：
          alias 加别名：{"type":"alias","value":"资料里的标准说法","aliases":["问的人的叫法",...]}——只在 alias 这一类时用；
          skill 改技能：{"type":"skill","skill":"技能名（必须是下面清单里的）","add":"要加的一两行做法"}——某类问题的做法不对时用；
          rule 加公司规则：{"type":"rule","text":"一句规则，如「问多少钱先查价格库再联网」"}——全公司都该这么做时用，慎用；
          memory 记住个人习惯：{"type":"memory","kind":"偏好|工作|客户","text":"…"}——只和提问人自己有关时用。
        只根据给的材料判断，不要编资料里没有的内容。
        另外，如果提问人补的话里说了正确答案在哪份资料、或者正确答案是什么，填 expect_doc（资料名里的一段文字）和 expect_point（答案要点，短）；没有就写 null。
        只输出一个 JSON 对象，不要别的文字：
        {"category":"alias","diagnosis":"一两句话，说清为什么错","proposal":{"type":"alias","value":"C-276","aliases":["哈氏合金 C276"]},"expect_doc":"耐蚀材料选型表","expect_point":null}
        """;

    public sealed record IssueInput(string Asker, string Question, string Answer, string? Reason, string? Comment, IReadOnlyList<string> Facts);

    public static string ProposeInput(IssueInput i, IEnumerable<string> skills, IEnumerable<string> rules)
    {
        var sb = new StringBuilder();
        sb.AppendLine($"提问人：{i.Asker}");
        sb.AppendLine($"问题：{LitPlan.Clip(i.Question, 500)}");
        sb.AppendLine($"助手的回答：{LitPlan.Clip(i.Answer, 1200)}");
        if (i.Reason is { Length: > 0 }) sb.AppendLine($"提问人选的「哪里不对」：{ReasonLabel(i.Reason)}");
        if (i.Comment is { Length: > 0 }) sb.AppendLine($"提问人补的话：{LitPlan.Clip(i.Comment, 300)}");
        sb.AppendLine("系统核对出来的事实：" + (i.Facts.Count == 0 ? "（没有检索记录）" : "\n- " + string.Join("\n- ", i.Facts.Take(12))));
        var sk = skills.ToList();
        sb.AppendLine("现有的技能：" + (sk.Count == 0 ? "（没有）" : string.Join("、", sk.Take(60))));
        var rl = rules.ToList();
        if (rl.Count > 0) sb.AppendLine("已有的公司规则：" + string.Join("；", rl.Take(20)));
        return sb.ToString();
    }

    public sealed record Proposal(string? Category, string? Diagnosis, string? Type, Change? Change, string? SkillName, string? ExpectDoc, string? ExpectPoint);

    /// <summary>解析模型的判断和改法。技能名要对得上（skills：技能名 → 编号），对不上的改法丢掉（判断留着）。</summary>
    public static Proposal? ParsePropose(string raw, IReadOnlyDictionary<string, Guid> skills)
    {
        if (string.IsNullOrWhiteSpace(raw)) return null;
        var a = raw.IndexOf('{');
        var b = raw.LastIndexOf('}');
        if (a < 0 || b <= a) return null;
        JsonElement o;
        try { o = JsonDocument.Parse(raw[a..(b + 1)]).RootElement; }
        catch (JsonException) { return null; }
        if (o.ValueKind != JsonValueKind.Object) return null;
        var cat = Str(o, "category");
        if (!Categories.Contains(cat)) cat = null;
        var diag = Str(o, "diagnosis") is { Length: > 0 } d ? LitPlan.Clip(d, 300) : null;
        string? type = null;
        Change? change = null;
        string? skillName = null;
        if (o.TryGetProperty("proposal", out var p) && p.ValueKind == JsonValueKind.Object)
        {
            type = Str(p, "type");
            var c = new Change();
            switch (type)
            {
                case "alias":
                    c.Value = Str(p, "value");
                    if (p.TryGetProperty("aliases", out var al) && al.ValueKind == JsonValueKind.Array)
                        c.Aliases = al.EnumerateArray().Where(x => x.ValueKind == JsonValueKind.String).Select(x => x.GetString() ?? "").ToList();
                    break;
                case "skill":
                    skillName = Str(p, "skill").Trim('「', '」');
                    var hit = skills.FirstOrDefault(kv => kv.Key == skillName);
                    if (hit.Key is not null) { c.SkillId = hit.Value; c.SkillName = hit.Key; }
                    c.Add = Str(p, "add");
                    break;
                case "rule":
                    c.Text = Str(p, "text");
                    break;
                case "memory":
                    c.Text = Str(p, "text");
                    c.Kind = Str(p, "kind");
                    break;
            }
            // 记忆的「记在谁那里」由调用方填（提问人），这里先放个占位，Clean 前补上
            change = type is "alias" or "skill" or "rule" ? Clean(type, c) : type == "memory" && c.Text is { Length: > 0 } ? c : null;
            if (change is null) type = null;
        }
        var doc = Str(o, "expect_doc") is { Length: > 0 and <= 80 } ed ? ed : null;
        var point = Str(o, "expect_point") is { Length: > 0 and <= 80 } ep ? ep : null;
        return new Proposal(cat, diag, type, change, skillName, doc, point);
    }

    // ── 挑受影响的测试题 ──────────────────────────────
    public sealed record Q(Guid Id, string Code, string Question);

    /// <summary>别名：题目里提到这个说法或别名的；技能：提到技能名的；规则：取最多 8 题（全公司都受影响，抽一些看看）；记忆只影响一个人，不挑题。</summary>
    public static List<Q> Affected(string type, Change c, IReadOnlyList<Q> all, int max = 8)
    {
        bool Has(Q q, string? s) => !string.IsNullOrWhiteSpace(s) && EvalScoring.Norm(q.Question).Contains(EvalScoring.Norm(s));
        var picked = type switch
        {
            "alias" => all.Where(q => Has(q, c.Value) || c.Aliases.Any(a => Has(q, a))).ToList(),
            "skill" => all.Where(q => Has(q, c.SkillName)).ToList(),
            "rule" => all.Where((_, i) => all.Count <= max || i % Math.Max(1, all.Count / max) == 0).ToList(),
            _ => [],
        };
        return picked.Take(max).ToList();
    }

    /// <summary>公司规则一行一条。</summary>
    public static List<string> Rules(string? text)
        => (text ?? "").Split('\n', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries).Where(x => x.Length > 0).ToList();

    public static string ReasonLabel(string reason) => reason switch
    {
        "no_docs" => "资料里没找到", "wrong_docs" => "找的资料不对", "wrong" => "答错了", "incomplete" => "答得不全", _ => "其他",
    };

    private static string Str(JsonElement o, string name)
        => o.TryGetProperty(name, out var v) && v.ValueKind == JsonValueKind.String ? (v.GetString() ?? "").Trim() : "";
}
