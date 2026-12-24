using System.Text;
using System.Text.RegularExpressions;

namespace HT.Agent.Infrastructure.Services;

/// <summary>钉钉里的名字 → 系统里的显示名和账号名。规则和当初批量开账号的脚本（deploy/org-import/from_dingtalk.py）一样，
/// 这样同一个人两边算出来的账号名一致：
/// 账号名 = 姓名拼音（小写、连写），姓是多音字的按姓氏读音；名字后面带的手机号、前面带的公司前缀去掉；
/// 括号里的说明留在显示名里、不进账号名；同音的后面加 2、3（见 <see cref="Free"/>）。</summary>
public static partial class OrgNames
{
    private static readonly Lazy<Dictionary<char, string>> Table = new(Load);

    private static readonly Dictionary<char, string> Surname = new()
    {
        ['单'] = "shan", ['查'] = "zha", ['朴'] = "piao", ['翟'] = "zhai", ['曾'] = "zeng", ['解'] = "xie", ['区'] = "ou", ['仇'] = "qiu",
        ['乐'] = "yue", ['盖'] = "ge", ['缪'] = "miao", ['覃'] = "qin", ['尉'] = "yu", ['秘'] = "bi", ['种'] = "chong", ['繁'] = "po",
        ['卜'] = "bu", ['员'] = "yun", ['沈'] = "shen",
    };

    /// <summary>名字里带「测试」的是测试账号，不同步。</summary>
    public static bool IsTest(string raw) => raw.Contains("测试");

    /// <summary>显示名：去掉结尾的手机号（含打码的）和开头的公司前缀，括号里的说明留着。</summary>
    public static string Display(string raw)
    {
        var n = PhoneTail().Replace(raw.Trim(), "").Trim();
        n = CompanyPrefix().Replace(n, "").Trim();
        return n.Length > 0 ? n : raw.Trim();
    }

    /// <summary>账号名（还没加区分同音的数字）：显示名去掉括号后逐字转拼音，字母数字照留，其余丢掉。最长 30 位。</summary>
    public static string Username(string display)
    {
        var b = Brackets().Replace(display, "").Trim();
        var surnameFirst = ChineseName().IsMatch(b);
        var sb = new StringBuilder();
        for (var i = 0; i < b.Length; i++)
        {
            var c = b[i];
            if (i == 0 && surnameFirst && Surname.TryGetValue(c, out var asSurname)) sb.Append(asSurname);
            else if (Table.Value.TryGetValue(c, out var py)) sb.Append(py);
            else if (char.IsAsciiLetterOrDigit(c)) sb.Append(char.ToLowerInvariant(c));
        }
        if (sb.Length == 0) return "user";
        return sb.Length > 30 ? sb.ToString(0, 30) : sb.ToString();
    }

    /// <summary>在已经被占的账号名之外挑一个：本名没人用就用本名，否则后面加 2、3……挑中的顺手记进 taken。</summary>
    public static string Free(string baseName, ISet<string> taken)
    {
        var name = baseName;
        for (var n = 2; taken.Contains(name); n++) name = baseName + n;
        taken.Add(name);
        return name;
    }

    private static Dictionary<char, string> Load()
    {
        var map = new Dictionary<char, string>();
        using var stream = typeof(OrgNames).Assembly.GetManifestResourceStream("org/pinyin.txt");
        if (stream is null) return map;
        using var reader = new StreamReader(stream, Encoding.UTF8);
        while (reader.ReadLine() is { } line)
        {
            var sp = line.IndexOf(' ');
            if (sp <= 0) continue;
            var py = line[..sp];
            foreach (var c in line.AsSpan(sp + 1)) map.TryAdd(c, py);
        }
        return map;
    }

    [GeneratedRegex(@"\s*[0-9*]{6,}$")]
    private static partial Regex PhoneTail();
    [GeneratedRegex(@"^(?:.*?-)?(?:广州分公司销售|霍桐仪器|安徽霍桐|广州霍桐|北京霍桐|上海霍桐|安庆霍桐|山西霍桐)-?")]
    private static partial Regex CompanyPrefix();
    [GeneratedRegex(@"（.*?）|\(.*?\)")]
    private static partial Regex Brackets();
    [GeneratedRegex(@"^[\u4e00-\u9fff]{2,4}$")]
    private static partial Regex ChineseName();
}
