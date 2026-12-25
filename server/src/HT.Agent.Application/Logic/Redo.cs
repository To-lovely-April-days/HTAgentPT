using System.Text.RegularExpressions;

namespace HT.Agent.Application.Logic;

/// <summary>不让助手把同一件事做了又做：同一段代码跑了又跑、同一个文件做了又做、同样的内容查了又查。
/// 画图、出表的次数在各自的工具里管；这里管运行代码、做文件和只读的查询。只放判断，不碰外部服务。</summary>
public static class Redo
{
    /// <summary>同一段代码改着重跑还是没做成（报错、该出文件没出、输出和上次一样），一次回答里最多运行几次（第一次也算）。</summary>
    public const int MaxRuns = 4;
    /// <summary>同名的文件，一次回答里最多交出几版（做一次、改一次）。</summary>
    public const int MaxVersions = 2;
    /// <summary>只读的查询，同样的参数一次回答里最多查几次（早先的结果可能被压短了，所以留一次重查的余地）。</summary>
    public const int MaxSameCalls = 2;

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
