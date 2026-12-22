using System.Text.RegularExpressions;

namespace HT.Agent.Application.Logic;

/// <summary>
/// 员工填客户名称时的核对：名单本身不给，只回答「名单里有没有这个名字」，没有的话最多提示 3 个相近的，免得写错一个字就多出一个客户。
/// 只写「有限公司」「化工」这类谁都沾边的字，不提示——不能拿它来翻名单。
/// </summary>
public static class CustomerNameMatch
{
    public const int MaxSimilar = 3;

    public sealed record Result(bool Exact, IReadOnlyList<string> Similar);

    private static readonly Regex Suffix = new(
        "(科技股份有限公司|股份有限公司|有限责任公司|科技有限公司|集团有限公司|有限公司|集团|公司|大学|学院|研究院|研究所|化工|科技)$", RegexOptions.Compiled);

    public static Result Of(string? typed, IEnumerable<(string Name, string? Aliases)> known)
    {
        var name = (typed ?? "").Trim();
        if (name.Length < 2) return new Result(false, []);
        var all = known.ToList();
        if (all.Any(k => k.Name == name)) return new Result(true, []);

        var stem = Stem(name);
        var similar = all.Where(k =>
                QuestionHints.SplitAliases(k.Aliases).Contains(name)
                || (stem.Length >= 2 && k.Name.StartsWith(stem, StringComparison.Ordinal))
                || (stem.Length >= 3 && k.Name.Contains(stem, StringComparison.Ordinal))
                || (Stem(k.Name) is { Length: >= 3 } s && name.Contains(s, StringComparison.Ordinal)))
            .Select(k => k.Name).Distinct().OrderBy(n => Math.Abs(n.Length - name.Length)).Take(MaxSimilar).ToList();
        return new Result(false, similar);
    }

    /// <summary>去掉「有限公司」「大学」这类后缀，剩下能认出是谁的那部分。</summary>
    private static string Stem(string name)
    {
        for (var next = Suffix.Replace(name, ""); next != name; next = Suffix.Replace(name, "")) name = next;
        return name;
    }
}
