using System.Text.RegularExpressions;

namespace HT.Agent.Application.Logic;

/// <summary>
/// 资料夹里拖进来的文件，系统先按文件名猜好资料类型、客户、设备、年份（不让人一个个填）；猜错了在列表里改，主管审核时也能改。
/// 只在词表里有的取值里挑：客户、设备按词表（含别名）在文件名里找，最长的那个算；资料类型按文件名里的字眼。
/// </summary>
public static partial class DriveGuess
{
    /// <summary>资料类型的字眼（按顺序，先中先算）；词表里没有的类型跳过。</summary>
    private static readonly (string Category, string[] Words)[] CategoryWords =
    [
        ("技术协议", ["技术协议", "协议"]),
        ("方案", ["方案"]),
        ("报价", ["报价"]),
        ("合同", ["合同", "回执"]),
        ("生产任务单", ["任务单", "生产单"]),
        ("图纸", ["图纸", "PID", "P&ID", "流程图", "外形图", "装配图", "布置图"]),
        ("手册", ["手册", "说明书"]),
        ("标准规范", ["标准", "规范", "GB", "HG/T", "NB/T", "JB/T"]),
    ];

    public static string Category(string fileName, IReadOnlyCollection<string> known, string fallback = "资料")
    {
        var name = Path.GetFileNameWithoutExtension(fileName);
        foreach (var (cat, words) in CategoryWords)
            if (known.Contains(cat) && words.Any(w => name.Contains(w, StringComparison.OrdinalIgnoreCase)))
                return cat;
        var ext = Path.GetExtension(fileName).ToLowerInvariant();
        if (ext is ".dwg" or ".dxf" && known.Contains("图纸")) return "图纸";
        return known.Contains(fallback) ? fallback : known.FirstOrDefault() ?? fallback;
    }

    /// <summary>词表取值（连同别名，别名用逗号、顿号分隔）里在文件名中出现的、最长的那个；都没有就 null。</summary>
    public static string? Pick(string fileName, IEnumerable<(string Value, string? Aliases)> terms)
    {
        var name = Path.GetFileNameWithoutExtension(fileName);
        string? best = null;
        var bestLen = 0;
        foreach (var (value, aliases) in terms)
        {
            var words = (aliases ?? "").Split([',', '，', '、', ';', '；'], StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries).Prepend(value);
            foreach (var w in words)
                if (w.Length >= 2 && w.Length > bestLen && name.Contains(w, StringComparison.OrdinalIgnoreCase))
                    (best, bestLen) = (value, w.Length);
        }
        return best;
    }

    /// <summary>文件名里的年份（2000 到明年之间），没有就今年。</summary>
    public static int Year(string fileName, int thisYear)
    {
        foreach (Match m in YearRe().Matches(fileName))
            if (int.TryParse(m.Value, out var y) && y >= 2000 && y <= thisYear + 1) return y;
        return thisYear;
    }

    /// <summary>同一个文件夹里重名时另存一份的名字：「名字 (2).docx」「名字 (3).docx」……</summary>
    public static string Copy(string fileName, IReadOnlyCollection<string> taken)
    {
        var stem = Path.GetFileNameWithoutExtension(fileName);
        var ext = Path.GetExtension(fileName);
        for (var i = 2; ; i++)
        {
            var n = $"{stem} ({i}){ext}";
            if (!taken.Contains(n, StringComparer.OrdinalIgnoreCase)) return n;
        }
    }

    [GeneratedRegex(@"(?<!\d)20\d{2}(?!\d)")]
    private static partial Regex YearRe();
}
