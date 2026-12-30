using System.Text.RegularExpressions;

namespace HT.Agent.Application.Logic;

/// <summary>不让助手原地打转：一模一样的代码不再运行、同样参数的查询不再查。
/// 画图、出表的次数在各自的工具里管；这里管运行代码、做文件和只读的查询。只放判断，不碰外部服务。
/// 2026-12-30 用户定「不要规定模型，让它自己列计划做完再交付」：改着重跑、文件改几版，原来的上限（4 次、2 版）正常改东西也会撞上，
/// 撞上以后系统就让它「别做了、写进回答」，等于带着没做完的交出去。现在这两个数只是兜底，放到正常干活碰不到的地方；
/// 真正拦的是没有变化的重复（代码一模一样、输出和上次一样、查询参数一样）。</summary>
public static class Redo
{
    /// <summary>同一段代码改着重跑还是没做成（报错、该出文件没出、输出和上次一样），一次回答里最多运行几次（第一次也算）。兜底，原来是 4。</summary>
    public const int MaxRuns = 8;
    /// <summary>同名的文件，一次回答里最多交出几版（新的一版换掉上一版，回答里只留一张文件卡）。兜底，原来是 2（做一次、改一次）。</summary>
    public const int MaxVersions = 5;
    /// <summary>只读的查询，同样的参数一次回答里最多查几次（早先的结果可能被压短了，所以留一次重查的余地）。</summary>
    public const int MaxSameCalls = 2;

    /// <summary>同名的文件这次回答里又交了一版：把上一版的文件卡从回答里拿掉（回答里只留最新的一张），
    /// 返回上一张卡的编号（界面按它把旧卡收掉；第一版时是 null）和这是第几版。调用方做好新卡以后，把（第几版、新卡编号、新卡）记回 made。
    /// 「做 PPT」原来没走这一步：同一问里做了两遍，两份都留在回答里（2026-12-30 用户：「让做一个ppt但是它做了两遍 不同的页数的」）。</summary>
    public static (string? Replaces, int Version) NewVersion(
        IReadOnlyDictionary<string, (int Count, string Draft, object Card)> made, ICollection<object> artifacts, string fileName)
    {
        if (!made.TryGetValue(fileName, out var prior) || prior.Count <= 0) return (null, 1);
        artifacts.Remove(prior.Card);
        return (prior.Draft, prior.Count + 1);
    }

    /// <summary>结果只跟参数有关的查询工具：参数一样，再查也是一样的结果。</summary>
    private static readonly HashSet<string> ReadOnlyTools =
    [
        "search_documents", "search_standards", "query_projects", "web_search", "fetch_url", "chemical_info", "hazard_lookup",
        "search_literature", "search_prices", "erp_materials", "dingtalk_org", "calculate", "convert_unit",
    ];

    public static bool ReadOnly(string tool) => ReadOnlyTools.Contains(tool);

    /// <summary>这段代码是不是要做文件的（往 out/ 里写，或者用 htcad 出模型、出图）：运行完一个文件都没交出来，就是没做成。</summary>
    public static bool WritesFile(string code)
        => code.Contains("out/", StringComparison.Ordinal) || code.Contains("htcad.build(", StringComparison.Ordinal) || code.Contains("htcad.vessel(", StringComparison.Ordinal);

    /// <summary>去掉所有空白：比「是不是一模一样」用（只改了缩进、空行的算一样）。</summary>
    public static string Squash(string text) => Regex.Replace(text, @"\s+", "");

    /// <summary>一段代码里有内容的行（去掉空白；空行、注释、import 不算）。</summary>
    public static HashSet<string> Lines(string code)
    {
        var set = new HashSet<string>();
        foreach (var raw in code.Split('\n'))
        {
            var line = Squash(raw);
            if (line.Length < 6 || line[0] == '#' || line.StartsWith("import", StringComparison.Ordinal) || line.StartsWith("from", StringComparison.Ordinal)) continue;
            set.Add(line);
        }
        return set;
    }

    /// <summary>两段代码是不是同一件事改着重跑：短的那段有六成以上的行在另一段里原样出现。太短的（不到 3 行）不比。</summary>
    public static bool SameJob(HashSet<string> one, HashSet<string> other)
    {
        var small = Math.Min(one.Count, other.Count);
        if (small < 3) return false;
        var shared = one.Count(other.Contains);
        return shared * 10 >= small * 6;
    }
}
