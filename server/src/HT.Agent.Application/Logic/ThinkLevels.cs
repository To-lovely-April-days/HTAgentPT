using System.Text.RegularExpressions;

namespace HT.Agent.Application.Logic;

/// <summary>Max（极深）只有自带四档思考强度的模型才有（现在是 Muse Glimmer）；别的模型最高到 Deep。</summary>
public enum ThinkLevel { Fast, Standard, Deep, Max }

/// <summary>一档的参数。Effort：off=不思考；low / medium / xhigh 是 Qwen3.8 自带的思考强度（档位的本体）。
/// MaxTokens：每轮回答（含思考）最多写多少；0=不另设上限，按上下文里剩下的给（模型官方建议的输出长度远大于上下文，压小了只会写到一半停）。</summary>
public record LevelSettings(string Effort, int MaxRounds, int MaxTokens, double Temperature)
{
    public bool Think => Effort != "off";
}

/// <summary>这次用哪一档、是不是系统自动选的、为什么。</summary>
public record LevelChoice(ThinkLevel Level, bool Auto, string? Reason);

/// <summary>采样参数：按「思考 / 不思考」照 Qwen 官方推荐带，温度另由每档自己定。</summary>
public record Sampling(double TopP, int TopK, double PresencePenalty);

/// <summary>思考档位：输入框里选「自动 / 快速 / 标准 / 深度」，模型自带四档思考强度的再多一个「极深」。
/// 不换模型，只是每次提问带的参数不同（思考开关和强度、最多查几轮、回答最长、温度）。
/// 档位跟着模型走（2026-12-30 用户定「做成和模型匹配的档位」）：Muse Glimmer 的四档和它的 low / medium / high / xhigh 一一对应，
/// 强度由模型定、后台不能改；Qwen 这类还是三档，每档用哪个强度在后台定。</summary>
public static class ThinkLevels
{
    /// <summary>深度档要的上下文（模型服务的 --max-model-len）。不够时深度按标准答。</summary>
    public const int DeepMinContext = 32768;

    /// <summary>「回答最长」没填时，一轮（想的加答的）最多给多少。上下文不大时轮不到它（按上下文里剩下的给）；
    /// 上下文开到几十万、上百万以后要有这个顶：不然模型万一写起来停不下，会一直写到把上下文填满，一轮就是几十分钟。
    /// 32768 个 token 约四万字，一张大图、一整份文档的参数也够；真要更长，后台「回答最长」里填数。</summary>
    public const int RoundCap = 32768;

    public static readonly string[] Efforts = ["off", "low", "medium", "xhigh"];

    public static string Code(ThinkLevel l) => l switch { ThinkLevel.Fast => "fast", ThinkLevel.Deep => "deep", ThinkLevel.Max => "max", _ => "standard" };
    public static string Label(ThinkLevel l) => l switch { ThinkLevel.Fast => "快速", ThinkLevel.Deep => "深度", ThinkLevel.Max => "极深", _ => "标准" };

    /// <summary>本地的 Muse Glimmer（按后台选的模型或模型名认）。</summary>
    public static bool IsGlimmer(string? provider, string? model)
        => (provider ?? "").Contains("glimmer", StringComparison.OrdinalIgnoreCase) || (model ?? "").Contains("glimmer", StringComparison.OrdinalIgnoreCase);

    /// <summary>Muse Glimmer 每一档用的思考强度：就是它自己的四档，从低到高。它没有「不思考」，最低是 low。</summary>
    public static string GlimmerEffort(ThinkLevel l) => l switch { ThinkLevel.Fast => "low", ThinkLevel.Deep => "high", ThinkLevel.Max => "xhigh", _ => "medium" };

    public static ThinkLevel? Parse(string? s) => (s ?? "").Trim().ToLowerInvariant() switch
    {
        "fast" => ThinkLevel.Fast,
        "standard" => ThinkLevel.Standard,
        "deep" => ThinkLevel.Deep,
        "max" => ThinkLevel.Max,
        _ => null
    };

    /// <summary>出厂默认值（后台可改）。</summary>
    public static LevelSettings Default(ThinkLevel l) => l switch
    {
        ThinkLevel.Fast => new("off", 3, 0, 0.7),
        ThinkLevel.Deep => new("xhigh", 10, 0, 1.0),
        ThinkLevel.Max => new("xhigh", 12, 0, 1.0),
        _ => new("medium", 6, 0, 1.0)
    };

    public static Sampling SamplingFor(bool think) => think ? new(0.95, 20, 0) : new(0.8, 20, 1.5);

    /// <summary>定这次用哪一档。requested：输入框里选的。空着 = 没选，按后台的默认档位（现在默认是极深，没有这一档的模型上是深度）；
    /// 写明 auto = 员工自己选了「自动」，就按问题自动定，不再套默认档位（不然默认是深度时选「自动」也还是深度）。
    /// 员工不能自己选时只看后台的默认档位。maxAvailable：这个模型有没有「极深」这一档，没有就按深度答。</summary>
    public static LevelChoice Resolve(string? requested, string? defaultLevel, bool userChoice, bool deepAvailable, string question, bool hasAttachments, bool maxAvailable = false)
    {
        var askedAuto = userChoice && (requested ?? "").Trim().Equals("auto", StringComparison.OrdinalIgnoreCase);
        var pick = askedAuto ? null : (userChoice ? Parse(requested) : null) ?? Parse(defaultLevel);
        LevelChoice c;
        if (pick is null)
        {
            var (level, reason) = Auto(question, hasAttachments);
            c = new LevelChoice(level, true, reason);
        }
        else c = new LevelChoice(pick.Value, false, null);
        if (c.Level is ThinkLevel.Deep or ThinkLevel.Max && !deepAvailable)
            c = new LevelChoice(ThinkLevel.Standard, c.Auto, "深度档要 32K 上下文，这次按标准答");
        else if (c.Level == ThinkLevel.Max && !maxAvailable)
            c = new LevelChoice(ThinkLevel.Deep, c.Auto, "现在的模型没有「极深」这一档，这次按深度答");
        return c;
    }

    private static readonly string[] Heavy =
    [
        "选型", "怎么选", "选哪", "推荐", "计算", "算一下", "核算", "校核", "多大", "对比", "比较", "区别",
        "方案", "设计", "标准", "规范", "为什么", "原因", "分析", "评估", "能不能用", "行不行", "故障", "报价", "技术协议", "偏离",
        "画", "流程图", "PID", "P&ID", "PFD", "图纸"
    ];

    /// <summary>自动：带了文件、问选型计算对比方案标准这类、要画图的、或者问题比较长的，先想一想（标准）；其余直接答（快速）。深度只能手动选。</summary>
    public static (ThinkLevel Level, string Reason) Auto(string question, bool hasAttachments)
    {
        if (hasAttachments) return (ThinkLevel.Standard, "带了文件");
        var q = question ?? "";
        var hit = Heavy.FirstOrDefault(q.Contains);
        if (hit is not null) return (ThinkLevel.Standard, $"问题里有「{hit}」");
        if (Regex.Replace(q, @"\s+", "").Length > 60) return (ThinkLevel.Standard, "问题比较长");
        return (ThinkLevel.Fast, "简单问题");
    }

    /// <summary>「查了几步」里思考那一行的说明，比如「标准（自动：问题里有「选型」）· 想了 9 秒」。</summary>
    public static string Describe(LevelChoice c, bool think, double seconds)
    {
        var head = Label(c.Level) + (c.Reason is null ? "" : c.Auto ? $"（自动：{c.Reason}）" : $"（{c.Reason}）");
        if (!think) return head + " · 不思考，直接答";
        return seconds >= 0.5 ? $"{head} · 想了 {Math.Round(seconds)} 秒" : head;
    }
}
