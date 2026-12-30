using System.IO.Compression;
using System.Text.Json;
using System.Text.RegularExpressions;

namespace HT.Agent.Application.Logic;

/// <summary>助手做的文件：哪种文件、基本检查（文件本身没坏）、卡片上的说明、检查没过时告诉模型什么。
/// 深入检查（Excel 公式重算、转一遍 PDF）在 office 容器里做，这里只放不依赖外部服务的部分。</summary>
public static class MadeFiles
{
    /// <summary>四种文件，后台各自开关。csv 算在 Excel 里。</summary>
    public static readonly string[] Kinds = ["xlsx", "docx", "pptx", "pdf"];

    /// <summary>CAD 文件（外形图 DXF、三维模型 STEP）：能运行代码就能做，不另设开关，也不过 office 检查。</summary>
    public static readonly string[] CadKinds = ["dxf", "step"];
    public static bool IsCad(string kind) => CadKinds.Contains(kind);

    /// <summary>用 ezdxf 手画管道仪表图、工艺流程图：中文成问号、线斜着乱连、字叠在一起，还要来回改很久。
    /// 这两种图由 show_block 的 pid / pfd 按图例画、自动排版，卡片上就能下载 DXF。是这种代码就返回退回给模型的话，不是返回 null。</summary>
    public static string? HandDrawnDiagram(string code)
    {
        if (!code.Contains("ezdxf", StringComparison.Ordinal) || code.Contains("htcad", StringComparison.Ordinal)) return null;
        if (!DiagramWords.IsMatch(code)) return null;
        return "这段代码没有运行：管道仪表图、工艺流程图不要用代码画。改用 show_block 的 pid（管道仪表图）或 pfd（工艺流程图）出图，"
            + "只给设备、管线、阀门、仪表的结构化内容，系统按图例画、自动排版；卡片上可以直接下载 DXF（CAD 能打开，按图层分）、draw.io、PDF。"
            + "用户要 CAD 图纸也这样做，回答里告诉用户点卡片上的「DXF」下载。ezdxf 只用来出设备外形图（htcad.vessel）。";
    }

    private static readonly Regex DiagramWords = new(@"P&ID|\bPID\b|\bPFD\b|管道仪表|工艺流程|流程图|仪表图", RegexOptions.IgnoreCase);

    /// <summary>文件检查没过，一个回答里同一种文件最多做几遍（兜底，原来是 3）。</summary>
    public const int MaxAttempts = 5;

    public static string Label(string kind) => kind switch
    {
        "xlsx" => "Excel", "docx" => "Word", "pptx" => "PPT", "pdf" => "PDF", "csv" => "CSV", "dxf" => "DXF 图纸", "step" => "STEP 三维模型", _ => kind
    };

    /// <summary>文件名 → 种类（xlsx/docx/pptx/pdf/csv）；不认的返回 null。</summary>
    public static string? KindOf(string fileName)
    {
        var ext = Path.GetExtension(fileName ?? "").TrimStart('.').ToLowerInvariant();
        return ext is "xlsx" or "docx" or "pptx" or "pdf" or "csv" or "dxf" or "step" ? ext : ext == "stp" ? "step" : null;
    }

    /// <summary>做文件的技能对应哪种文件：这种文件没开时，技能也不列给模型。</summary>
    public static string? SkillKind(string skillCode) => skillCode switch
    {
        "excel-files" => "xlsx", "word-files" => "docx", "ppt-files" => "pptx", "pdf-files" => "pdf", _ => null
    };

    /// <summary>开关和角色按哪一种算：csv 跟着 Excel。</summary>
    public static string SwitchOf(string kind) => kind == "csv" ? "xlsx" : kind;

    /// <summary>不依赖外部服务的检查：是不是这种文件、包里该有的部分在不在。</summary>
    public static List<string> BasicProblems(byte[] data, string kind)
    {
        var problems = new List<string>();
        if (data.Length == 0) { problems.Add("文件是空的"); return problems; }
        if (kind == "csv") return problems;
        if (kind is "dxf" or "step")
        {
            var head = System.Text.Encoding.ASCII.GetString(data, 0, Math.Min(data.Length, 4096));
            var tail = System.Text.Encoding.ASCII.GetString(data, Math.Max(0, data.Length - 256), Math.Min(data.Length, 256));
            if (kind == "dxf" && !(head.Contains("SECTION") && tail.Contains("EOF"))) problems.Add("不是完整的 DXF 文件（缺 SECTION 或 EOF）");
            if (kind == "step" && !head.TrimStart().StartsWith("ISO-10303-21")) problems.Add("不是 STEP 文件（开头不是 ISO-10303-21）");
            return problems;
        }
        if (kind == "pdf")
        {
            if (data.Length < 5 || data[0] != '%' || data[1] != 'P' || data[2] != 'D' || data[3] != 'F') problems.Add("不是 PDF 文件");
            return problems;
        }
        var must = kind switch { "xlsx" => "xl/workbook.xml", "docx" => "word/document.xml", _ => "ppt/presentation.xml" };
        try
        {
            using var zip = new ZipArchive(new MemoryStream(data), ZipArchiveMode.Read);
            if (zip.GetEntry(must) is null) problems.Add($"不是 {Label(kind)} 文件（缺 {must}）");
        }
        catch (InvalidDataException) { problems.Add($"不是合法的 {Label(kind)} 文件（打不开）"); }
        return problems;
    }

    /// <summary>Excel 排版问题（office 检查报的：字比格子宽、旁边格子有内容，打开后被截断或挤在一起）。</summary>
    public static List<string> LayoutIssues(JsonElement? info)
        => info is { ValueKind: JsonValueKind.Object } o && o.TryGetProperty("layout", out var l) && l.ValueKind == JsonValueKind.Array
            ? l.EnumerateArray().Select(x => x.ValueKind == JsonValueKind.String ? x.GetString() ?? "" : "").Where(x => x.Length > 0).ToList()
            : [];

    /// <summary>排版问题要不要让助手先改了再交：还有重做次数就改（留最后一次照样交付，免得为排版把文件卡死）。</summary>
    public static bool FixLayoutFirst(int failsSoFar) => failsSoFar < MaxAttempts - 1;

    public const string LayoutHint = "排版：这些格子里的字比格子宽、旁边格子又有内容，打开后会被截断或和旁边挤在一起。加宽这一列（column_dimensions[列].width）、把标签和内容放进合并单元格，或给这个格子设自动换行并调高行高";

    /// <summary>卡片上的一行说明，比如「3 个工作表 · 42 个公式 · 已检查：能打开，公式没有错误」。</summary>
    public static string Detail(string kind, JsonElement? info, bool fullCheck)
    {
        int? I(string k) => info is { ValueKind: JsonValueKind.Object } o && o.TryGetProperty(k, out var v) && v.TryGetInt32(out var n) ? n : null;
        var parts = new List<string>();
        switch (kind)
        {
            case "xlsx":
                if (I("sheets") is { } s) parts.Add($"{s} 个工作表");
                if (I("formulas") is { } f) parts.Add($"{f} 个公式");
                break;
            case "docx":
                if (I("revisions") is { } r && r > 0) parts.Add($"修订 {r} 处");
                if (I("comments") is { } c && c > 0) parts.Add($"批注 {c} 条");
                if (I("pages") is { } p) parts.Add($"{p} 页");
                break;
            case "pptx":
                if (I("slides") is { } sl) parts.Add($"{sl} 页");
                break;
            case "pdf":
                if (I("pages") is { } pg) parts.Add($"{pg} 页");
                break;
            case "dxf":
                return "AutoCAD、中望、浩辰等 CAD 软件能打开";
            case "step":
                return "可以在右边转着看；下载后 SolidWorks、FreeCAD 等三维软件能打开";
        }
        parts.Add(!fullCheck ? "检查服务没连上，只确认了文件能打开"
            : kind == "xlsx" && I("formulas") is > 0 ? "已检查：能打开，公式没有错误" : "已检查：能打开");
        return string.Join(" · ", parts);
    }

    /// <summary>检查没过时交给模型的话：错在哪、还能重做几次；次数用完就别再做文件了。</summary>
    public static string ForModelAfterFail(string fileName, IReadOnlyList<string> problems, int attempts)
    {
        var what = $"《{fileName}》检查没过，没有交给用户：\n- " + string.Join("\n- ", problems);
        return attempts < MaxAttempts
            ? what + "\n照上面说的改正后重新运行代码生成，改到检查通过为止。"
            : what + $"\n已经试了 {MaxAttempts} 次都没过，不要再做这个文件了：在回答里用表格或文字给出内容，并告诉用户文件没做成、原因是什么。";
    }
}
