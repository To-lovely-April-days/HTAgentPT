using HT.Agent.Application.Abstractions;
using HT.Agent.Application.Logic;
using HT.Agent.Domain;
using HT.Agent.Infrastructure.Clients;
using HT.Agent.Infrastructure.Services;

namespace HT.Agent.Tests;

public class ThinkLevelTests
{
    [Theory]
    [InlineData("30L 加氢釜怎么选型？", "standard")]
    [InlineData("帮我算一下夹套换热面积", "standard")]
    [InlineData("316L 和 C276 有什么区别", "standard")]
    [InlineData("售后电话多少", "fast")]
    [InlineData("把这句翻成英文：反应釜", "fast")]
    public void Auto_picks_by_question(string q, string expected)
    {
        var c = ThinkLevels.Resolve(null, "auto", true, true, q, false);
        Assert.True(c.Auto);
        Assert.Equal(expected, ThinkLevels.Code(c.Level));
    }

    [Fact]
    public void Auto_thinks_when_files_attached()
    {
        var c = ThinkLevels.Resolve("auto", "auto", true, true, "看看", true);
        Assert.Equal(ThinkLevel.Standard, c.Level);
        Assert.Equal("带了文件", c.Reason);
    }

    [Fact]
    public void Default_level_applies_when_nothing_picked()
    {
        // 默认档位是深度：输入框里没选，简单问题也按深度
        var c = ThinkLevels.Resolve(null, "deep", true, true, "售后电话多少", false);
        Assert.Equal(ThinkLevel.Deep, c.Level);
        Assert.False(c.Auto);
    }

    [Fact]
    public void Picking_auto_overrides_a_deep_default()
    {
        // 员工自己选了「自动」：按问题定，不再套默认的深度
        var c = ThinkLevels.Resolve("auto", "deep", true, true, "售后电话多少", false);
        Assert.Equal(ThinkLevel.Fast, c.Level);
        Assert.True(c.Auto);
        // 员工不能自己选时，写 auto 也不管用，还是后台的默认档位
        Assert.Equal(ThinkLevel.Deep, ThinkLevels.Resolve("auto", "deep", false, true, "售后电话多少", false).Level);
    }

    [Fact]
    public void Picked_level_is_used_as_is()
    {
        var c = ThinkLevels.Resolve("fast", "auto", true, true, "30L 加氢釜怎么选型？", false);
        Assert.Equal(ThinkLevel.Fast, c.Level);
        Assert.False(c.Auto);
        Assert.Null(c.Reason);
    }

    [Fact]
    public void Deep_falls_back_to_standard_without_32k_context()
    {
        var c = ThinkLevels.Resolve("deep", "auto", true, false, "选型", false);
        Assert.Equal(ThinkLevel.Standard, c.Level);
        Assert.Contains("32K", c.Reason);
    }

    [Fact]
    public void 极深_模型没有这一档就按深度_上下文不够按标准()
    {
        var c = ThinkLevels.Resolve("max", "auto", true, true, "选型", false, maxAvailable: true);
        Assert.Equal(ThinkLevel.Max, c.Level);
        Assert.Null(c.Reason);

        c = ThinkLevels.Resolve("max", "auto", true, true, "选型", false);
        Assert.Equal(ThinkLevel.Deep, c.Level);
        Assert.Contains("极深", c.Reason);

        c = ThinkLevels.Resolve("max", "auto", true, false, "选型", false, maxAvailable: false);
        Assert.Equal(ThinkLevel.Standard, c.Level);
        Assert.Contains("32K", c.Reason);

        Assert.Equal("max", ThinkLevels.Code(ThinkLevel.Max));
        Assert.Equal("极深", ThinkLevels.Label(ThinkLevel.Max));
        Assert.Equal(ThinkLevel.Max, ThinkLevels.Parse(" MAX "));
    }

    [Fact]
    public async Task 档位跟着模型走_Muse_Glimmer四档对它自带的四档强度_别的模型还是三档()
    {
        // Muse Glimmer：low / medium / high / xhigh 一一对应；后台以前给深度档存的 xhigh 不管用（深度是 high，xhigh 归极深）
        var g = await LevelConfig.LoadAsync(new MapConfig(new()
        {
            [ConfigKeys.ChatContextTokens] = "65536",
            [ConfigKeys.ChatModelName] = "meta-models/Muse-Glimmer-1.5-30B-NVFP4",
            [ConfigKeys.LevelDeepEffort] = "xhigh",
            [ConfigKeys.LevelFastEffort] = "off",
            [ConfigKeys.AssistantLevelDefault] = "max",
        }), CancellationToken.None);
        Assert.True(g.ModelLevels);
        Assert.True(g.MaxAvailable);
        Assert.Equal([ThinkLevel.Fast, ThinkLevel.Standard, ThinkLevel.Deep, ThinkLevel.Max], g.Shown);
        Assert.Equal(["low", "medium", "high", "xhigh"], g.Shown.Select(l => g.Levels[l].Effort));
        Assert.True(g.Levels[ThinkLevel.Fast].Think);   // 它没有「不思考」，最低档也想一点
        Assert.Equal(12, g.Levels[ThinkLevel.Max].MaxRounds);
        Assert.Equal("max", g.Default);

        // Qwen：三档，每档的强度照后台填的；默认档位存的是「极深」时按深度
        var q = await LevelConfig.LoadAsync(new MapConfig(new()
        {
            [ConfigKeys.ChatContextTokens] = "32768",
            [ConfigKeys.ChatModelName] = "Qwen/Qwen3.8-27B",
            [ConfigKeys.LevelStandardEffort] = "low",
            [ConfigKeys.AssistantLevelDefault] = "max",
        }), CancellationToken.None);
        Assert.False(q.ModelLevels);
        Assert.False(q.MaxAvailable);
        Assert.Equal([ThinkLevel.Fast, ThinkLevel.Standard, ThinkLevel.Deep], q.Shown);
        Assert.Equal(["off", "low", "xhigh"], q.Shown.Select(l => q.Levels[l].Effort));
        Assert.Equal("deep", q.Default);

        // 后台什么都没存过：默认是最高的那一档——带四档的模型是极深，别的模型是深度
        var g0 = await LevelConfig.LoadAsync(new MapConfig(new() { [ConfigKeys.ChatModelName] = "meta-models/Muse-Glimmer-1.5-30B-NVFP4" }), CancellationToken.None);
        Assert.Equal("max", g0.Default);
        var q0 = await LevelConfig.LoadAsync(new MapConfig(new() { [ConfigKeys.ChatModelName] = "Qwen/Qwen3.8-27B" }), CancellationToken.None);
        Assert.Equal("deep", q0.Default);
    }

    [Fact]
    public void Staff_choice_ignored_when_turned_off()
    {
        var c = ThinkLevels.Resolve("deep", "standard", false, true, "电话多少", false);
        Assert.Equal(ThinkLevel.Standard, c.Level);
        Assert.False(c.Auto);
    }

    [Fact]
    public void Describe_reads_naturally()
    {
        Assert.Equal("标准（自动：问题里有「选型」） · 想了 9 秒",
            ThinkLevels.Describe(new LevelChoice(ThinkLevel.Standard, true, "问题里有「选型」"), true, 9.2));
        Assert.Equal("快速 · 不思考，直接答", ThinkLevels.Describe(new LevelChoice(ThinkLevel.Fast, false, null), false, 0));
        Assert.Equal("深度 · 想了 41 秒", ThinkLevels.Describe(new LevelChoice(ThinkLevel.Deep, false, null), true, 41));
    }

    [Fact]
    public void Defaults_follow_official_sampling()
    {
        Assert.False(ThinkLevels.Default(ThinkLevel.Fast).Think);
        Assert.Equal("medium", ThinkLevels.Default(ThinkLevel.Standard).Effort);
        Assert.Equal("xhigh", ThinkLevels.Default(ThinkLevel.Deep).Effort);
        Assert.Equal(new Sampling(0.95, 20, 0), ThinkLevels.SamplingFor(true));
        Assert.Equal(new Sampling(0.8, 20, 1.5), ThinkLevels.SamplingFor(false));
    }

    [Fact]
    public void Round_max_tokens_stays_inside_context()
    {
        var msgs = new List<AgentMessage> { new("system", new string('字', 6500)), new("user", "问题") };
        var o = new AssistantLoopOptions(MaxTokens: 6000, ContextTokens: 8192);
        var t = AssistantLoop.RoundMaxTokens(msgs, 0, o);
        Assert.InRange(t, 256, 8192 - 5000);
        Assert.Equal(6000, AssistantLoop.RoundMaxTokens(msgs, 0, o with { ContextTokens = 0 }));
        Assert.Equal(6000, AssistantLoop.RoundMaxTokens(msgs, 0, o with { ContextTokens = 32768 }));
    }

    [Fact]
    public void Qwen_body_carries_effort_and_sampling()
    {
        var o = new ToolRoundOptions(true, true, 6000, 1.0, "medium", 0.95, 20, 0);
        var body = OpenAiToolChatClient.BuildBody("Qwen/Qwen3.8-27B", [new AgentMessage("user", "hi")], [], o, qwen: true);
        Assert.Equal("medium", body["chat_template_kwargs"]!["reasoning_effort"]!.GetValue<string>());
        Assert.True(body["chat_template_kwargs"]!["enable_thinking"]!.GetValue<bool>());
        Assert.Equal(20, body["top_k"]!.GetValue<int>());
        Assert.Equal(0.95, body["top_p"]!.GetValue<double>());

        var off = OpenAiToolChatClient.BuildBody("Qwen/Qwen3.8-27B", [new AgentMessage("user", "hi")], [], o with { Think = false }, qwen: true);
        Assert.Null(off["chat_template_kwargs"]!["reasoning_effort"]);

        // 在线服务不带这些参数，免得被拒
        var ds = OpenAiToolChatClient.BuildBody("deepseek-chat", [new AgentMessage("user", "hi")], [], o, qwen: false);
        Assert.Null(ds["top_k"]);
        Assert.Null(ds["chat_template_kwargs"]!["reasoning_effort"]);
        // 用量：本地模型服务让它边写边报，在线服务不带这个参数
        Assert.Null(ds["stream_options"]);
        Assert.True(OpenAiToolChatClient.BuildBody("Qwen/Qwen3.8-27B", [new AgentMessage("user", "hi")], [], o, qwen: true)["stream_options"]!["continuous_usage_stats"]!.GetValue<bool>());
        Assert.True(OpenAiToolChatClient.BuildBody("meta-models/Muse-Glimmer-1.5-30B-NVFP4", [new AgentMessage("user", "hi")], [], o, qwen: false, glimmer: true)["stream_options"]!["include_usage"]!.GetValue<bool>());
        Assert.True(OpenAiToolChatClient.IsQwen("qwen-local", "x"));

        // Muse Glimmer：思考强度写在请求里，没有「不思考」（最低 low），不带 Qwen 的那些参数
        var g = OpenAiToolChatClient.BuildBody("meta-models/Muse-Glimmer-1.5-30B-NVFP4", [new AgentMessage("user", "hi")], [], o with { Effort = "xhigh", MaxTokens = 20000 }, qwen: false, glimmer: true);
        Assert.Equal("xhigh", g["reasoning_effort"]!.GetValue<string>());
        Assert.Null(g["chat_template_kwargs"]);
        Assert.Equal(64, g["top_k"]!.GetValue<int>());
        var gFast = OpenAiToolChatClient.BuildBody("meta-models/Muse-Glimmer-1.5-30B-NVFP4", [new AgentMessage("user", "hi")], [], o with { Think = false, PresencePenalty = 1.5 }, qwen: false, glimmer: true);
        Assert.Equal("low", gFast["reasoning_effort"]!.GetValue<string>());
        Assert.Null(gFast["presence_penalty"]);
        // 这一轮剩下的地方不够时自动少想一档（它想的也算在回答长度里）：够 16000 才用 xhigh，够 10000 用 high，够 4000 用 medium，再少就 low
        Assert.Equal("xhigh", OpenAiToolChatClient.GlimmerEffort("xhigh", 16000));
        Assert.Equal("high", OpenAiToolChatClient.GlimmerEffort("xhigh", 15999));
        Assert.Equal("medium", OpenAiToolChatClient.GlimmerEffort("xhigh", 9999));
        Assert.Equal("low", OpenAiToolChatClient.GlimmerEffort("xhigh", 3999));
        Assert.Equal("medium", OpenAiToolChatClient.GlimmerEffort("medium", 30000));   // 只往下降，不往上加
        Assert.Equal("low", OpenAiToolChatClient.GlimmerEffort(null, 30000));
        var gTight = OpenAiToolChatClient.BuildBody("meta-models/Muse-Glimmer-1.5-30B-NVFP4", [new AgentMessage("user", "hi")], [], o with { Effort = "xhigh", MaxTokens = 6000 }, qwen: false, glimmer: true);
        Assert.Equal("medium", gTight["reasoning_effort"]!.GetValue<string>());
        // 「不思考、短回答」的快速调用（自查、开工前判断）：它最低档也要想，回答上限小的多留 1500；上限大的不动
        var gQuick = OpenAiToolChatClient.BuildBody("meta-models/Muse-Glimmer-1.5-30B-NVFP4", [new AgentMessage("user", "hi")], [], o with { Think = false, MaxTokens = 700 }, qwen: false, glimmer: true);
        Assert.Equal(2200, gQuick["max_tokens"]!.GetValue<int>());
        Assert.Equal("low", gQuick["reasoning_effort"]!.GetValue<string>());
        Assert.Equal(6000, gFast["max_tokens"]!.GetValue<int>());
        Assert.True(OpenAiToolChatClient.IsGlimmer("glimmer-local", "x"));
        Assert.True(OpenAiToolChatClient.IsGlimmer("", "meta-models/Muse-Glimmer-1.5-30B-NVFP4"));
        Assert.False(OpenAiToolChatClient.IsGlimmer("qwen-local", "Qwen/Qwen3.8-27B"));
        Assert.False(OpenAiToolChatClient.IsQwen("deepseek", "deepseek-chat"));
    }

    [Fact]
    public void Accumulator_keeps_reasoning_and_think_time()
    {
        var acc = new OpenAiToolChatClient.StreamAccumulator();
        acc.Feed("""{"choices":[{"delta":{"reasoning_content":"先看介质"}}]}""", 1.0);
        acc.Feed("""{"choices":[{"delta":{"reasoning":"，再看温度"}}]}""", 4.5);
        acc.Feed("""{"choices":[{"delta":{"content":"结论"},"finish_reason":"length"}]}""", 5.0);
        var r = acc.Result();
        Assert.Equal("先看介质，再看温度", r.Reasoning);
        Assert.Equal(4.5, r.ThinkSeconds);
        Assert.Equal("length", r.FinishReason);
        Assert.Equal("结论", r.Content);
    }

    [Fact]
    public async Task 回答最长默认不设限_按上下文给_填了数就按填的但不超过上下文()
    {
        var c = await LevelConfig.LoadAsync(new MapConfig(new() { [ConfigKeys.ChatContextTokens] = "32768" }), CancellationToken.None);
        Assert.Equal(32768, c.Levels[ThinkLevel.Standard].MaxTokens);
        Assert.Equal("medium", c.Levels[ThinkLevel.Standard].Effort);

        c = await LevelConfig.LoadAsync(new MapConfig(new()
        {
            [ConfigKeys.ChatContextTokens] = "32768",
            [ConfigKeys.LevelStandardMaxTokens] = "10000",
            [ConfigKeys.LevelDeepMaxTokens] = "100000",
        }), CancellationToken.None);
        Assert.Equal(10000, c.Levels[ThinkLevel.Standard].MaxTokens);
        Assert.Equal(32768, c.Levels[ThinkLevel.Deep].MaxTokens);

        // 上下文开得很大（Muse Glimmer 最多一百万）：没填「回答最长」时一轮最多 32768，免得写起来停不下；后台填了数的照填的
        c = await LevelConfig.LoadAsync(new MapConfig(new()
        {
            [ConfigKeys.ChatContextTokens] = "1048576",
            [ConfigKeys.LevelDeepMaxTokens] = "100000",
        }), CancellationToken.None);
        Assert.Equal(1048576, c.ContextTokens);
        Assert.True(c.DeepAvailable);
        Assert.Equal(ThinkLevels.RoundCap, c.Levels[ThinkLevel.Standard].MaxTokens);
        Assert.Equal(100000, c.Levels[ThinkLevel.Deep].MaxTokens);
    }

    private sealed class MapConfig(Dictionary<string, string> values) : IRuntimeConfig
    {
        public Task<string?> GetAsync(string key, CancellationToken ct = default) => Task.FromResult(values.GetValueOrDefault(key));
        public Task<int> GetIntAsync(string key, int fallback, CancellationToken ct = default)
            => Task.FromResult(values.TryGetValue(key, out var v) && int.TryParse(v, out var i) ? i : fallback);
        public Task<double> GetDoubleAsync(string key, double fallback, CancellationToken ct = default) => Task.FromResult(fallback);
        public Task<string> GetStringAsync(string key, string fallback, CancellationToken ct = default)
            => Task.FromResult(values.GetValueOrDefault(key) ?? fallback);
        public Task SetAsync(string key, string value, Guid? updatedBy, CancellationToken ct = default) => Task.CompletedTask;
        public Task<IReadOnlyDictionary<string, string>> GetAllAsync(CancellationToken ct = default)
            => Task.FromResult<IReadOnlyDictionary<string, string>>(values);
    }
}
