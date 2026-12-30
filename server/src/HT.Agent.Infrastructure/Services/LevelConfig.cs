using HT.Agent.Application.Abstractions;
using HT.Agent.Application.Logic;
using HT.Agent.Domain;

namespace HT.Agent.Infrastructure.Services;

/// <summary>后台设的思考档位：默认档位、员工能不能自己选、模型服务的上下文长度、三档各自的参数。</summary>
/// <summary>ModelLevels：档位是不是跟着模型自带的四档走（Muse Glimmer）。是的话多一个「极深」，每档的思考强度由模型定。</summary>
public record LevelConfig(string Default, bool UserChoice, int ContextTokens, IReadOnlyDictionary<ThinkLevel, LevelSettings> Levels, bool ModelLevels = false)
{
    /// <summary>上下文到 32K 才开放深度档。</summary>
    public bool DeepAvailable => ContextTokens >= ThinkLevels.DeepMinContext;

    /// <summary>「极深」：模型自带四档、上下文也够才有。</summary>
    public bool MaxAvailable => ModelLevels && DeepAvailable;

    /// <summary>输入框里列哪几档，从低到高（不含「自动」）。</summary>
    public IReadOnlyList<ThinkLevel> Shown => ModelLevels
        ? [ThinkLevel.Fast, ThinkLevel.Standard, ThinkLevel.Deep, ThinkLevel.Max]
        : [ThinkLevel.Fast, ThinkLevel.Standard, ThinkLevel.Deep];

    /// <summary>上下文长度：模型服务报了 max_model_len 就按它（这是实际值，后台填的数可能是旧的）；
    /// 报不出来（在线接口、服务没起来）才按后台填的，没填按 8192。</summary>
    public static async Task<LevelConfig> LoadAsync(IRuntimeConfig config, CancellationToken ct, ModelContextProbe? probe = null)
    {
        var set = Math.Max(0, await config.GetIntAsync(ConfigKeys.ChatContextTokens, 0, ct));
        var context = (probe is null ? null : await probe.DetectAsync(ct)) ?? (set > 0 ? set : 8192);
        // 档位跟着模型走：Muse Glimmer 自带 low / medium / high / xhigh 四档，四个档位和它们一一对应，后台填的「思考强度」不用
        var glimmer = ThinkLevels.IsGlimmer(await config.GetStringAsync(ConfigKeys.ChatProvider, "", ct), await config.GetStringAsync(ConfigKeys.ChatModelName, "", ct));
        var levels = new Dictionary<ThinkLevel, LevelSettings>();
        foreach (var (level, effort, rounds, tokens, temp) in new (ThinkLevel, string?, string, string, string)[]
        {
            (ThinkLevel.Fast, ConfigKeys.LevelFastEffort, ConfigKeys.LevelFastRounds, ConfigKeys.LevelFastMaxTokens, ConfigKeys.LevelFastTemperature),
            (ThinkLevel.Standard, ConfigKeys.LevelStandardEffort, ConfigKeys.LevelStandardRounds, ConfigKeys.LevelStandardMaxTokens, ConfigKeys.LevelStandardTemperature),
            (ThinkLevel.Deep, ConfigKeys.LevelDeepEffort, ConfigKeys.LevelDeepRounds, ConfigKeys.LevelDeepMaxTokens, ConfigKeys.LevelDeepTemperature),
            (ThinkLevel.Max, null, ConfigKeys.LevelMaxRounds, ConfigKeys.LevelMaxMaxTokens, ConfigKeys.LevelMaxTemperature),
        })
        {
            var d = ThinkLevels.Default(level);
            var e = glimmer ? ThinkLevels.GlimmerEffort(level)
                : effort is null ? d.Effort : (await config.GetStringAsync(effort, d.Effort, ct)).Trim().ToLowerInvariant();
            // 回答最长：0（默认）= 不另设上限，按上下文给（上下文很大时一轮最多 ThinkLevels.RoundCap）；每轮实际给多少还会按剩下的空间再收
            var max = await config.GetIntAsync(tokens, d.MaxTokens, ct);
            levels[level] = new LevelSettings(
                glimmer || ThinkLevels.Efforts.Contains(e) ? e : d.Effort,
                Math.Clamp(await config.GetIntAsync(rounds, d.MaxRounds, ct), 1, 16),
                max <= 0 ? Math.Min(context, ThinkLevels.RoundCap) : Math.Clamp(max, 512, context),
                Math.Clamp(await config.GetDoubleAsync(temp, d.Temperature, ct), 0, 2));
        }
        var def = (await config.GetStringAsync(ConfigKeys.AssistantLevelDefault, "deep", ct)).Trim().ToLowerInvariant();
        var choice = !(await config.GetStringAsync(ConfigKeys.AssistantLevelUserChoice, "true", ct)).Trim().Equals("false", StringComparison.OrdinalIgnoreCase);
        // 默认档位存的是「极深」、换回了没有这一档的模型：按深度
        if (def == "max" && !glimmer) def = "deep";
        return new LevelConfig(def, choice, context, levels, glimmer);
    }
}
