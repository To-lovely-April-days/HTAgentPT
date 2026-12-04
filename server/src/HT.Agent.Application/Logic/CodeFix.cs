using System.Text.RegularExpressions;

namespace HT.Agent.Application.Logic;

/// <summary>
/// 助手写的 Python 跑出错时，系统先自己改了再跑（静默重跑）：把代码和报错交给模型，只要改动（原样几行 → 新的几行），
/// 套回原代码再跑，跑通了才把结果交给助手和用户。改动套不上、模型说改不了、或者超时这类改代码也没用的错，就照常把报错交回助手。
/// </summary>
public static class CodeFix
{
    public const string Prompt = """
        你是代码修复员。下面是一段在隔离环境里运行出错的 Python 代码和报错。
        只改出错的地方，不改计算思路、数值、文字和文件名。每次运行都是全新环境（上次的变量和 out/ 里的文件都不在），不能上网。
        回答只写修改，按下面的格式，可以有多处：
        <<<<<<< 原
        （原代码里要换掉的几行，一字不差照抄）
        =======
        （换成的新几行）
        >>>>>>> 新
        改动太多时，直接给完整的新代码，放在 ```python 代码块里。改不了就只回答「改不了」。
        """;

    /// <summary>值得自动改：真报错了，且不是跑超时（超时改代码一般没用，交回助手换做法）。</summary>
    public static bool Worth(string? error)
        => !string.IsNullOrWhiteSpace(error) && !error.StartsWith("运行超过", StringComparison.Ordinal);

    public static string Input(string code, string error, string stdout)
    {
        var s = $"代码：\n```python\n{code}\n```\n报错：\n{error}";
        if (!string.IsNullOrWhiteSpace(stdout)) s += "\n出错前打印出来的（最后一段）：\n" + (stdout.Length > 1500 ? stdout[^1500..] : stdout);
        return s;
    }

    private static readonly Regex Block = new(@"<<<<<<<[^\n]*\n(.*?)\n?=======[^\n]*\n(.*?)\n?>>>>>>>", RegexOptions.Singleline);
    private static readonly Regex Full = new(@"```(?:python|py)?[ \t]*\n(.*?)```", RegexOptions.Singleline);

    /// <summary>把模型给的改动套回原代码。套不上（原样那几行在代码里找不到）、没给改动、改完和原来一样，都返回 null。</summary>
    public static string? Apply(string code, string reply)
    {
        if (string.IsNullOrWhiteSpace(reply)) return null;
        var src = code.Replace("\r\n", "\n");
        var blocks = Block.Matches(reply.Replace("\r\n", "\n"));
        string? next = null;
        if (blocks.Count > 0)
        {
            next = src;
            foreach (Match m in blocks)
            {
                var old = m.Groups[1].Value;
                if (old.Trim().Length == 0) return null;
                var at = next.IndexOf(old, StringComparison.Ordinal);
                if (at < 0) return null;
                next = next[..at] + m.Groups[2].Value + next[(at + old.Length)..];
            }
        }
        else if (Full.Match(reply) is { Success: true } f && f.Groups[1].Value.Trim().Length > 0)
            next = f.Groups[1].Value.TrimEnd('\n');
        return next is null || next.Trim() == src.Trim() ? null : next;
    }

    /// <summary>改了哪几行（去掉的 - / 加上的 +，各最多 6 行），告诉助手，免得它以后接着用出错的写法。</summary>
    public static string Diff(string before, string after)
    {
        var a = before.Replace("\r\n", "\n").Split('\n').Select(l => l.TrimEnd()).ToList();
        var b = after.Replace("\r\n", "\n").Split('\n').Select(l => l.TrimEnd()).ToList();
        var removed = a.Where(l => l.Trim().Length > 0 && !b.Contains(l)).Take(6).Select(l => "- " + l.Trim());
        var added = b.Where(l => l.Trim().Length > 0 && !a.Contains(l)).Take(6).Select(l => "+ " + l.Trim());
        return string.Join("\n", removed.Concat(added));
    }
}
