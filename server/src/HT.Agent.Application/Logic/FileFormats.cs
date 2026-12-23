namespace HT.Agent.Application.Logic;

/// <summary>哪些文件值得送去解析。三维图、CAD、压缩包、视频这类系统读不出文字，
/// 送去解析必然失败，还占着队列让后面的 PDF 等——这些只存档，不算失败。</summary>
public static class FileFormats
{
    private static readonly HashSet<string> Readable = new(StringComparer.OrdinalIgnoreCase)
    {
        ".pdf", ".txt", ".md", ".csv", ".html", ".htm", ".json", ".xml", ".log",
        ".docx", ".docm", ".dotx", ".dotm", ".xlsx", ".xlsm", ".xltx", ".xltm", ".pptx", ".pptm", ".potx", ".potm",
        // 老版 Office / WPS：另存一下就能读，留在「没成功」里提示怎么办，不归到只存档
        ".doc", ".xls", ".ppt", ".rtf", ".wps", ".et", ".dps", ".odt",
        ".png", ".jpg", ".jpeg", ".jp2", ".webp", ".gif", ".bmp", ".tif", ".tiff",
    };

    private static readonly HashSet<string> OfficeXml = new(StringComparer.OrdinalIgnoreCase)
    {
        ".docx", ".docm", ".dotx", ".dotm", ".xlsx", ".xlsm", ".xltx", ".xltm", ".pptx", ".pptm", ".potx", ".potm",
    };

    /// <summary>这种格式有没有可能读出内容。没有扩展名的照旧送去试。</summary>
    public static bool CanRead(string fileName)
    {
        var ext = Path.GetExtension(fileName);
        return string.IsNullOrEmpty(ext) || Readable.Contains(ext);
    }

    /// <summary>看文件开头，判断内容和扩展名对不对得上。正常返回 null，不对返回给人看的原因。
    /// 只查 PDF 和新版 Office：这两类开头固定，对不上就一定读不了。</summary>
    public static string? HeadProblem(string fileName, ReadOnlySpan<byte> head)
    {
        var ext = Path.GetExtension(fileName);
        var pdf = ext.Equals(".pdf", StringComparison.OrdinalIgnoreCase);
        if (!pdf && !OfficeXml.Contains(ext)) return null;
        if (head.Length == 0) return "文件是空的（0 字节），请重新上传";
        // PDF 的标记允许前面有少量别的内容；新版 Office 本质是 zip，开头是 PK
        if (pdf ? head.IndexOf("%PDF"u8) >= 0 : head.StartsWith("PK"u8)) return null;
        // 公司加密软件把原文换掉，开头写一段「[该文…」的提示（UTF-16，前面两个 0）：2026-12-23 服务器上 16 份都是这个开头
        if (head.StartsWith(new byte[] { 0x00, 0x00, 0x5B, 0x00, 0xE5, 0x8B, 0x87, 0x65 }))
            return "文件被加密软件加过密，系统读不了：请先解密，再重新上传";
        if (!pdf && head.StartsWith(new byte[] { 0xD0, 0xCF, 0x11, 0xE0 }))
            return "文件加了打开密码，或者其实是老版 Office 格式：用 Office/WPS 打开，去掉密码，另存为 .docx/.xlsx/.pptx 后重新上传";
        var hex = Convert.ToHexString(head[..Math.Min(8, head.Length)]);
        return $"文件内容不是正常的{(pdf ? " PDF" : " Office 文件")}：可能被加密软件加过密，或者没有完整下载。请在能正常打开它的电脑上解密或另存后重新上传（文件开头 {hex}）";
    }
}
