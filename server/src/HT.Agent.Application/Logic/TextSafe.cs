namespace HT.Agent.Application.Logic;

/// <summary>存进 PostgreSQL 之前把字整理成它收得下的样子。</summary>
public static class TextSafe
{
    /// <summary>去掉空字符：原样的 0x00，和 JSON 里转义成的「\u0000」（jsonb 也不收）。没有就原样返回同一个对象。</summary>
    public static string StripNul(string s)
    {
        if (s.IndexOf('\0') < 0 && !s.Contains("\\u0000", StringComparison.Ordinal)) return s;
        return s.Replace("\0", "").Replace("\\u0000", "");
    }
}
