using System.Text.Json;
using HT.Agent.Application.Abstractions;
using HT.Agent.Application.Logic;
using HT.Agent.Infrastructure.Clients;

namespace HT.Agent.Tests;

public class UnitCalcTests
{
    [Theory]
    [InlineData("1+2*3", 7)]
    [InlineData("(1+2)*3", 9)]
    [InlineData("2^3^2", 512)]
    [InlineData("-3+5", 2)]
    [InlineData("sqrt(16)+round(2.345, 2)", 6.35)]
    [InlineData("3.14*0.25^2/4", 0.0490625)]
    [InlineData("（2+3）×4", 20)]
    public void Evaluates(string expr, double expected) => Assert.Equal(expected, UnitCalc.Evaluate(expr), 6);

    [Fact]
    public void Rejects_garbage() => Assert.Throws<FormatException>(() => UnitCalc.Evaluate("2+rm -rf"));

    [Theory]
    [InlineData(3, "mbar", "Pa", 300)]
    [InlineData(2, "MPa", "bar", 20)]
    [InlineData(1, "atm", "kPa", 101.325)]
    [InlineData(50, "℃", "K", 323.15)]
    [InlineData(212, "°F", "C", 100)]
    [InlineData(20, "L/h", "m3/h", 0.02)]
    [InlineData(1, "m3/h", "L/min", 16.6666667)]
    [InlineData(100, "cP", "Pa·s", 0.1)]
    public void Converts(double v, string from, string to, double expected) => Assert.Equal(expected, UnitCalc.Convert(v, from, to), 5);

    [Fact]
    public void Refuses_mixed_dimensions() => Assert.Throws<FormatException>(() => UnitCalc.Convert(1, "MPa", "L"));
}

public class CitationCheckTests
{
    private static Dictionary<int, EvidenceItem> Ev(params (int N, string Text)[] xs)
        => xs.ToDictionary(x => x.N, x => new EvidenceItem(x.N, "doc", "协议", x.Text));

    [Fact]
    public void Collects_cited_numbers_in_all_styles()
        => Assert.Equal([1, 2, 3, 5], CitationCheck.Cited("A[1][2]，B[3,5]。C[1]").OrderBy(x => x));

    [Fact]
    public void Verifies_numbers_against_cited_text_only()
    {
        var ev = Ev((1, "高压聚合釜：设计压力 3.0 MPa，设计温度 320℃，容积 20L"), (2, "磁力耦合密封，转速 0–500 rpm"));
        var answer = "聚合釜设计压力 3 MPa、设计温度 320℃[1]。转速最高 600 rpm[2]。客户要 5L 的。";
        var r = CitationCheck.Verify(answer, ev, []);
        Assert.Equal(3, r.Checked);
        Assert.Equal(2, r.Verified);
        Assert.Single(r.Issues);
        Assert.Equal("600 rpm", r.Issues[0].Value);
    }

    [Fact]
    public void Ranges_need_both_ends_and_computed_values_count()
    {
        var ev = Ev((4, "合同金额 18.2 万元；合同金额 25.8 万元"));
        var r1 = CitationCheck.Verify("成交在 18–26 万元[4]。", ev, []);
        Assert.Single(r1.Issues);
        var r2 = CitationCheck.Verify("2 MPa 折合 20 bar[4]。", ev, [2, 20]);
        Assert.Empty(r2.Issues);
    }

    [Fact]
    public void Reports_citations_without_evidence()
        => Assert.Equal([9], CitationCheck.Verify("见 [9]。", Ev((1, "x")), []).MissingRefs);

    [Fact]
    public void Trailing_citation_after_punctuation_stays_with_its_sentence()
    {
        var s = CitationCheck.Sentences("设计压力 3.0 MPa。[1] 转速 500 rpm。[2]").ToList();
        Assert.Equal(2, s.Count);
        Assert.Contains("[1]", s[0]);
    }

    [Fact]
    public void Highlights_the_sentence_that_supports_the_answer()
    {
        var chunk = "本装置由成盐釜和聚合釜组成。聚合釜设计压力 3.0 MPa，设计温度 320℃。配套冷凝器一台。";
        var hl = CitationCheck.Highlights(chunk, ["聚合釜设计压力 3.0 MPa、设计温度 320℃[1]。"]);
        Assert.NotEmpty(hl);
        Assert.Contains("3.0 MPa", chunk.Substring(hl[0].Start, hl[0].Length));
    }
}

public class ToolCallParsingTests
{
    [Fact]
    public void Parses_hermes_style()
    {
        var p = ToolCallTextParser.Parse("好的<tool_call>{\"name\":\"search_documents\",\"arguments\":{\"query\":\"尼龙66\"}}</tool_call>");
        Assert.Single(p.Calls);
        Assert.Equal("search_documents", p.Calls[0].Name);
        Assert.Contains("尼龙66", p.Calls[0].ArgumentsJson);
        Assert.Equal("好的", p.Rest);
    }

    [Fact]
    public void Parses_qwen_xml_style()
    {
        var p = ToolCallTextParser.Parse("<tool_call>\n<function=convert_unit>\n<parameter=value>\n3\n</parameter>\n<parameter=from>mbar</parameter>\n<parameter=to>Pa</parameter>\n</function>\n</tool_call>");
        Assert.Single(p.Calls);
        using var doc = JsonDocument.Parse(p.Calls[0].ArgumentsJson);
        Assert.Equal(3, doc.RootElement.GetProperty("value").GetDouble());
        Assert.Equal("mbar", doc.RootElement.GetProperty("from").GetString());
    }

    [Fact]
    public void Stream_accumulator_rebuilds_split_tool_calls()
    {
        var acc = new OpenAiToolChatClient.StreamAccumulator();
        acc.Feed("""{"choices":[{"delta":{"tool_calls":[{"index":0,"id":"c1","function":{"name":"search_","arguments":"{\"que"}}]}}]}""");
        acc.Feed("""{"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"name":"documents","arguments":"ry\":\"釜\"}"}}]}}]}""");
        Assert.Equal("你好", acc.Feed("""{"choices":[{"delta":{"content":"你好"}}]}"""));
        var r = acc.Result();
        Assert.Equal("你好", r.Content);
        Assert.Single(r.ToolCalls);
        Assert.Equal("search_documents", r.ToolCalls[0].Name);
        Assert.Equal("{\"query\":\"釜\"}", r.ToolCalls[0].ArgumentsJson);
    }
}

public class AssistantLoopTests
{
    private sealed class ScriptedModel(params ToolRoundResult[] rounds) : IToolChatClient
    {
        public int Calls;
        public readonly List<ToolRoundOptions> Seen = [];
        public async Task<ToolRoundResult> RunRoundAsync(IReadOnlyList<AgentMessage> messages, IReadOnlyList<ToolSpec> tools,
            ToolRoundOptions options, Func<string, Task>? onText, CancellationToken ct = default)
        {
            Seen.Add(options);
            var r = rounds[Math.Min(Calls++, rounds.Length - 1)];
            if (onText is not null && r.Content.Length > 0) await onText(r.Content);
            return r;
        }
    }

    private static readonly IReadOnlyList<ToolSpec> Tools = [new("search_documents", "搜", new { })];

    [Fact]
    public async Task 回答写到长度上限_系统让它接着写_拼成完整回答()
    {
        var model = new ScriptedModel(
            new ToolRoundResult("第一段，", [], "length"),
            new ToolRoundResult("第二段。", [], "stop"));
        var msgs = new List<AgentMessage> { new("user", "q") };
        var r = await new AssistantLoop(model, new AssistantLoopOptions()).RunAsync(msgs, Tools,
            (_, _) => Task.FromResult(new ToolOutcome("x", "x", "搜索资料", "", null)),
            _ => Task.CompletedTask, CancellationToken.None);

        Assert.Equal("第一段，第二段。", r.Answer);
        Assert.False(r.Truncated);
        Assert.Contains(msgs, m => m.Role == "user" && m.Content is { } c && c.Contains("接着上面没写完"));
        // 第一轮照常想；接着写的那一轮不再想一遍，额度全给正文
        Assert.True(model.Seen[0].Think);
        Assert.False(model.Seen[1].Think);
    }

    private sealed class CountingModel(params (int[] Running, ToolRoundResult Result)[] rounds) : IToolChatClient
    {
        private int _i;
        public async Task<ToolRoundResult> RunRoundAsync(IReadOnlyList<AgentMessage> messages, IReadOnlyList<ToolSpec> tools,
            ToolRoundOptions options, Func<string, Task>? onText, CancellationToken ct = default)
        {
            var (running, result) = rounds[Math.Min(_i++, rounds.Length - 1)];
            foreach (var n in running) if (options.OnTokens is { } t) await t(n);
            return result;
        }
    }

    [Fact]
    public async Task 写了多少个token_一轮轮往上加_报的是新增的数()
    {
        // 第一轮去查资料（写到 40、120 个 token），第二轮写回答（写到 30、300 个）：一共 420
        var model = new CountingModel(
            ([40, 120], new ToolRoundResult("", [new ToolCall("c1", "search_documents", "{}")], "tool_calls", CompletionTokens: 120)),
            ([30, 300, 300], new ToolRoundResult("答案。", [], "stop", CompletionTokens: 300)));
        var told = new List<int>();
        var r = await new AssistantLoop(model, new AssistantLoopOptions(OnTokens: n => { told.Add(n); return Task.CompletedTask; })).RunAsync(
            new List<AgentMessage> { new("user", "q") }, Tools,
            (_, _) => Task.FromResult(new ToolOutcome("x", "x", "搜索资料", "", null)),
            _ => Task.CompletedTask, CancellationToken.None);

        Assert.Equal("答案。", r.Answer);
        Assert.Equal([40, 80, 30, 270], told);   // 每次报的是比上一次多出来的；同一个数再报一遍不算
        Assert.Equal(420, told.Sum());
    }

    [Fact]
    public async Task 思考把额度用光_正文一个字没写_关掉思考重来()
    {
        var model = new ScriptedModel(
            new ToolRoundResult("<think>想了很多", [], "length", Reasoning: "想了很多"),
            new ToolRoundResult("压力容器按 GB/T 150 设计。", [], "stop"));
        var r = await new AssistantLoop(model, new AssistantLoopOptions(Think: true)).RunAsync([new("user", "q")], Tools,
            (_, _) => Task.FromResult(new ToolOutcome("x", "x", "搜索资料", "", null)),
            _ => Task.CompletedTask, CancellationToken.None);

        Assert.Equal("压力容器按 GB/T 150 设计。", r.Answer);
        Assert.False(r.Truncated);
        Assert.True(model.Seen[0].Think);
        Assert.False(model.Seen[1].Think);
        Assert.True(model.Seen[1].AllowTools);   // 重来不占工具轮数
    }

    [Fact]
    public async Task 查了很多资料上下文快满_先把早先的结果换成短版_给回答留出余量()
    {
        var model = new ScriptedModel(
            new ToolRoundResult("", [new ToolCall("c1", "search_documents", "{}")], "tool_calls"),
            new ToolRoundResult("答案", [], "stop"));
        var o = new AssistantLoopOptions(MaxTokens: 6000, ContextTokens: 8192);
        await new AssistantLoop(model, o).RunAsync([new("user", "q")], Tools,
            (_, _) => Task.FromResult(new ToolOutcome(new string('段', 9000), "短版", "搜索资料", "", null)),
            _ => Task.CompletedTask, CancellationToken.None);

        // 不换短版：9000 字约 7000 token，回答只剩一千出头；换了短版至少留上下文的四分之一
        Assert.True(model.Seen[1].MaxTokens >= 8192 / 4, $"回答上限 {model.Seen[1].MaxTokens}");
    }

    [Fact]
    public async Task 每轮工具做完存一次进度_写最终回答那轮不存()
    {
        var model = new ScriptedModel(
            new ToolRoundResult("", [new ToolCall("c1", "search_documents", "{}")], "tool_calls"),
            new ToolRoundResult("", [new ToolCall("c2", "search_documents", "{}")], "tool_calls"),
            new ToolRoundResult("答案", [], "stop"));
        var msgs = new List<AgentMessage> { new("user", "q") };
        var saves = new List<int>();
        await new AssistantLoop(model, new AssistantLoopOptions()).RunAsync(msgs, Tools,
            (_, _) => Task.FromResult(new ToolOutcome("结果", "结果", "搜索资料", "", null)),
            _ => Task.CompletedTask, CancellationToken.None,
            afterTools: () => { saves.Add(msgs.Count); return Task.CompletedTask; });

        // 每次存的时候，这轮的工具结果已经写回对话（续上时不会出现「调了工具没结果」）
        Assert.Equal([3, 5], saves);
        Assert.Equal("tool", msgs[2].Role);
    }

    [Fact]
    public void 认出模型服务报的超出上下文_取出上限和实际输入长度()
    {
        var e = ContextOverflowException.TryParse("{\"error\":{\"message\":\"This model's maximum context length is 32768 tokens. However, you requested 256 output tokens and your prompt contains at least 32513 input tokens, for a total of at least 32769 tokens.\"}}");
        Assert.NotNull(e);
        Assert.Equal(32768, e!.ContextTokens);
        Assert.Equal(32513, e.PromptTokens);
        Assert.Null(ContextOverflowException.TryParse("{\"error\":{\"message\":\"invalid tool schema\"}}"));
    }

    private sealed class OverflowOnce(int contextTokens, int promptTokens, string answer) : IToolChatClient
    {
        public int Calls;
        public readonly List<int> SentChars = [];
        public Task<ToolRoundResult> RunRoundAsync(IReadOnlyList<AgentMessage> messages, IReadOnlyList<ToolSpec> tools,
            ToolRoundOptions options, Func<string, Task>? onText, CancellationToken ct = default)
        {
            SentChars.Add(messages.Sum(m => m.Content?.Length ?? 0));
            if (Calls++ == 0) throw new ContextOverflowException("超出", contextTokens, promptTokens);
            return Task.FromResult(new ToolRoundResult(answer, [], "stop"));
        }
    }

    [Fact]
    public async Task 模型服务说放不下_按实际长度重估_压短了再发一次()
    {
        // 历史里有一段很长的工具结果（没有短版）：按 1.3 字一个 token 粗估放得下，模型服务说超了
        var msgs = new List<AgentMessage>
        {
            new("system", "s"), new("user", "q0"),
            new("assistant", "", [new ToolCall("c1", "search_documents", "{}")]), new("tool", new string('表', 26000), ToolCallId: "c1"),
            new("assistant", new string('答', 8000)), new("user", "补上缺的"),
        };
        var model = new OverflowOnce(32768, 32513, "补好了");
        var r = await new AssistantLoop(model, new AssistantLoopOptions(MaxTokens: 32768, ContextTokens: 32768)).RunAsync(msgs, Tools,
            (_, _) => Task.FromResult(new ToolOutcome("x", "x", "搜索资料", "", null)),
            _ => Task.CompletedTask, CancellationToken.None);

        Assert.Equal("补好了", r.Answer);
        Assert.Equal(2, model.Calls);
        // 按实际比例（32513 token 对应第一次发的字数）留出回答余量：第二次明显更短，工具结果只留开头
        Assert.True(model.SentChars[1] < model.SentChars[0] - 5000, $"第一次 {model.SentChars[0]} 字，第二次 {model.SentChars[1]} 字");
        Assert.Contains("已省略", msgs[3].Content);
        Assert.Equal("补上缺的", msgs[^1].Content);   // 最后一句用户的话不动
        Assert.Equal("s", msgs[0].Content);
    }

    [Fact]
    public async Task 一直放不下_试两次就报错_不无限重试()
    {
        var model = new AlwaysOverflow();
        await Assert.ThrowsAsync<ContextOverflowException>(() => new AssistantLoop(model, new AssistantLoopOptions(ContextTokens: 8192))
            .RunAsync([new("user", "q")], Tools, (_, _) => Task.FromResult(new ToolOutcome("x", "x", "搜索资料", "", null)),
                _ => Task.CompletedTask, CancellationToken.None));
        Assert.Equal(3, model.Calls);
    }

    /// <summary>vLLM 的报法：输入长度只给下限（上限 − 这次要的回答长度 + 1）。第一次说放不下，之后正常答。</summary>
    private sealed class OverflowAtLeast : IToolChatClient
    {
        public readonly List<int> Asked = [];
        public Task<ToolRoundResult> RunRoundAsync(IReadOnlyList<AgentMessage> messages, IReadOnlyList<ToolSpec> tools,
            ToolRoundOptions options, Func<string, Task>? onText, CancellationToken ct = default)
        {
            Asked.Add(options.MaxTokens);
            if (Asked.Count == 1) throw new ContextOverflowException("超出", 32768, 32768 - options.MaxTokens + 1);
            return Task.FromResult(new ToolRoundResult("好了", [], "stop"));
        }
    }

    [Fact]
    public async Task 模型服务报的输入长度只是下限_回答长度减半再发()
    {
        // 2026-12-11 线上：要了 27137 个 token 的回答，模型服务说输入「至少 5632」——正好是上限减回答长度加一，拿它重估等于没估
        var model = new OverflowAtLeast();
        var r = await new AssistantLoop(model, new AssistantLoopOptions(MaxTokens: 32768, ContextTokens: 32768))
            .RunAsync([new("system", new string('字', 7000)), new("user", "我们公司的入职流程")], Tools,
                (_, _) => Task.FromResult(new ToolOutcome("x", "x", "搜索资料", "", null)), _ => Task.CompletedTask, CancellationToken.None);

        Assert.Equal("好了", r.Answer);
        Assert.Equal(2, model.Asked.Count);
        Assert.Equal(model.Asked[0] / 2, model.Asked[1]);
    }

    [Fact]
    public void 回答上限留出余量_粗估差一点也不会刚好顶满上下文()
    {
        var msgs = new List<AgentMessage> { new("system", new string('字', 7000)), new("user", "问题") };
        var o = new AssistantLoopOptions(MaxTokens: 32768, ContextTokens: 32768);
        var est = AssistantLoop.EstimateTokens(AssistantLoop.PromptChars(msgs, 0));
        Assert.True(AssistantLoop.RoundMaxTokens(msgs, 0, o) + est <= 32768 - 1024);
    }

    private sealed class AlwaysOverflow : IToolChatClient
    {
        public int Calls;
        public Task<ToolRoundResult> RunRoundAsync(IReadOnlyList<AgentMessage> messages, IReadOnlyList<ToolSpec> tools,
            ToolRoundOptions options, Func<string, Task>? onText, CancellationToken ct = default)
        {
            Calls++;
            throw new ContextOverflowException("超出", 8192, 9000);
        }
    }

    /// <summary>整理要点的请求（不带工具）回 summary，正常的一轮回 answer；可选按「一个字一个 token」准确计数。</summary>
    private sealed class SummaryModel(string summary, string answer, bool countTokens = false) : IToolChatClient, ITokenCounter
    {
        public readonly List<ToolRoundOptions> Seen = [];
        public int Summaries, Counts;
        public Task<ToolRoundResult> RunRoundAsync(IReadOnlyList<AgentMessage> messages, IReadOnlyList<ToolSpec> tools,
            ToolRoundOptions options, Func<string, Task>? onText, CancellationToken ct = default)
        {
            if (tools.Count == 0 && !options.AllowTools) { Summaries++; return Task.FromResult(new ToolRoundResult(summary, [], "stop")); }
            Seen.Add(options);
            return Task.FromResult(new ToolRoundResult(answer, [], "stop"));
        }
        public Task<TokenCount?> CountAsync(IReadOnlyList<AgentMessage> messages, IReadOnlyList<ToolSpec> tools, bool think, CancellationToken ct = default)
        {
            Counts++;
            return Task.FromResult(countTokens ? new TokenCount(messages.Sum(m => m.Content?.Length ?? 0), false, 0) : null);
        }
    }

    private static List<AgentMessage> Crowded(int toolChars) =>
    [
        new("system", "s"), new("user", "50L 反应釜壁厚怎么算"),
        new("assistant", "", [new ToolCall("c1", "search_documents", "{}")]), new("tool", "[1] GB/T 150 " + new string('原', toolChars), ToolCallId: "c1"),
        new("assistant", "", [new ToolCall("c2", "search_documents", "{}")]), new("tool", "[2] 许用应力 137 MPa", ToolCallId: "c2"),
    ];

    [Fact]
    public async Task 放不下时先让模型把早先查到的整理成要点_最近一轮的结果不动()
    {
        var summary = "设计压力 0.6 MPa，内径 1500 mm，按 GB/T 150.3 公式 5-1 算筒体厚度 [1]。" + new string('要', 120);
        var model = new SummaryModel(summary, "壁厚 3.29 mm [1][2]");
        var msgs = Crowded(12000);
        var r = await new AssistantLoop(model, new AssistantLoopOptions(MaxTokens: 8192, ContextTokens: 8192)).RunAsync(msgs, Tools,
            (_, _) => Task.FromResult(new ToolOutcome("x", "x", "搜索资料", "", null)), _ => Task.CompletedTask, CancellationToken.None);

        Assert.Equal(1, model.Summaries);
        Assert.StartsWith("（前面几步查到的要点", msgs[3].Content);
        Assert.Contains("[1]", msgs[3].Content);
        Assert.Equal("[2] 许用应力 137 MPa", msgs[5].Content);   // 最近一轮的结果原样留着
        Assert.Equal("c1", msgs[3].ToolCallId);                  // 工具调用和结果的对应不动
        Assert.Contains(r.Steps, x => x.Tool == "compact" && x.Status == "done");
        Assert.Equal("壁厚 3.29 mm [1][2]", r.Answer);
    }

    [Fact]
    public async Task 整理没成_退回只留每段开头_照样能答()
    {
        var model = new SummaryModel("", "答案");
        var msgs = Crowded(12000);
        var r = await new AssistantLoop(model, new AssistantLoopOptions(MaxTokens: 8192, ContextTokens: 8192)).RunAsync(msgs, Tools,
            (_, _) => Task.FromResult(new ToolOutcome("x", "x", "搜索资料", "", null)), _ => Task.CompletedTask, CancellationToken.None);

        Assert.Contains("已省略", msgs[3].Content);
        Assert.Contains(r.Steps, x => x.Tool == "compact" && x.Status == "error");
        Assert.Equal("答案", r.Answer);
    }

    [Fact]
    public async Task 快满时按模型服务准确算的token数定回答上限()
    {
        // 准确数：一个字一个 token（比粗估的 1.3 字一个多），回答上限要跟着收
        var exact = new SummaryModel("", "答", countTokens: true);
        await new AssistantLoop(exact, new AssistantLoopOptions(MaxTokens: 8192, ContextTokens: 8192)).RunAsync(Crowded(4500), Tools,
            (_, _) => Task.FromResult(new ToolOutcome("x", "x", "搜索资料", "", null)), _ => Task.CompletedTask, CancellationToken.None);
        var rough = new SummaryModel("", "答");
        await new AssistantLoop(rough, new AssistantLoopOptions(MaxTokens: 8192, ContextTokens: 8192)).RunAsync(Crowded(4500), Tools,
            (_, _) => Task.FromResult(new ToolOutcome("x", "x", "搜索资料", "", null)), _ => Task.CompletedTask, CancellationToken.None);

        Assert.True(exact.Counts > 0);
        Assert.True(exact.Seen[0].MaxTokens < rough.Seen[0].MaxTokens - 800, $"准确 {exact.Seen[0].MaxTokens}，粗估 {rough.Seen[0].MaxTokens}");
        Assert.True(exact.Seen[0].MaxTokens <= 8192 - 4500 - 30);
    }

    [Fact]
    public void 能整理的只有早先的内容()
    {
        var msgs = Crowded(1000);
        msgs.Insert(2, new AgentMessage("assistant", new string('旧', 2000)));   // 早先写过的长回答
        var list = AssistantLoop.Compactable(msgs);
        Assert.Equal([2, 4], list);   // 系统提示词(0)、最后一句用户的话(1)、最近一轮(5、6)不动
    }

    [Fact]
    public async Task 接着写最多两次_还没写完就标写到一半()
    {
        var model = new ScriptedModel(new ToolRoundResult("又一段", [], "length"));
        var r = await new AssistantLoop(model, new AssistantLoopOptions()).RunAsync([new("user", "q")], Tools,
            (_, _) => Task.FromResult(new ToolOutcome("x", "x", "搜索资料", "", null)),
            _ => Task.CompletedTask, CancellationToken.None);

        Assert.Equal("又一段又一段又一段", r.Answer);
        Assert.True(r.Truncated);
        Assert.Equal(3, model.Calls);
    }

    [Fact]
    public async Task 接着写了一半又去调工具_前面写的不算进最后的回答()
    {
        var model = new ScriptedModel(
            new ToolRoundResult("写了一半", [], "length"),
            new ToolRoundResult("", [new ToolCall("c1", "search_documents", "{}")], "tool_calls"),
            new ToolRoundResult("完整回答。", [], "stop"));
        var r = await new AssistantLoop(model, new AssistantLoopOptions()).RunAsync([new("user", "q")], Tools,
            (_, _) => Task.FromResult(new ToolOutcome("x", "x", "搜索资料", "", null)),
            _ => Task.CompletedTask, CancellationToken.None);

        Assert.Equal("完整回答。", r.Answer);
    }

    [Fact]
    public async Task 同一个工具连着三次没结果_提醒别再换说法重试()
    {
        var model = new ScriptedModel(
            new ToolRoundResult("", [new ToolCall("c1", "search_documents", "{}")], "tool_calls"),
            new ToolRoundResult("", [new ToolCall("c2", "search_documents", "{}")], "tool_calls"),
            new ToolRoundResult("", [new ToolCall("c3", "search_documents", "{}")], "tool_calls"),
            new ToolRoundResult("用已有的答。", [], "stop"));
        var msgs = new List<AgentMessage> { new("user", "q") };
        await new AssistantLoop(model, new AssistantLoopOptions()).RunAsync(msgs, Tools,
            (_, _) => Task.FromResult(new ToolOutcome("没搜到", "没搜到", "搜索资料", "", "没搜到", Empty: true)),
            _ => Task.CompletedTask, CancellationToken.None);

        var tools = msgs.Where(m => m.Role == "tool").Select(m => m.Content ?? "").ToList();
        Assert.Equal(3, tools.Count);
        Assert.DoesNotContain("连着", tools[1]);
        Assert.Contains("连着 3 次没有结果", tools[2]);
    }

    [Fact]
    public async Task 轮数用完_最后一轮先交代还有哪几步没做()
    {
        var model = new ScriptedModel(
            new ToolRoundResult("", [new ToolCall("c1", "search_documents", "{}")], "tool_calls"),
            new ToolRoundResult("先交代已经查到的。", [], "stop"));
        var msgs = new List<AgentMessage> { new("user", "q") };
        var r = await new AssistantLoop(model, new AssistantLoopOptions(MaxRounds: 1)).RunAsync(msgs, Tools,
            (_, _) => Task.FromResult(new ToolOutcome("x", "x", "搜索资料", "", null)),
            _ => Task.CompletedTask, CancellationToken.None,
            limitHint: () => "轮数用完了，还没做的：做 PPT");

        Assert.True(r.HitRoundLimit);
        Assert.False(model.Seen[1].AllowTools);
        Assert.Equal("轮数用完了，还没做的：做 PPT", msgs.Last(m => m.Role == "user").Content);
    }

    [Fact]
    public async Task 每轮工具做完_有提醒就附在最后一个工具结果后面()
    {
        var model = new ScriptedModel(
            new ToolRoundResult("", [new ToolCall("c1", "search_documents", "{}")], "tool_calls"),
            new ToolRoundResult("好。", [], "stop"));
        var msgs = new List<AgentMessage> { new("user", "q") };
        await new AssistantLoop(model, new AssistantLoopOptions()).RunAsync(msgs, Tools,
            (_, _) => Task.FromResult(new ToolOutcome("结果", "结果", "搜索资料", "", null)),
            _ => Task.CompletedTask, CancellationToken.None,
            progressHint: calls => calls.Count == 1 ? "够用就进下一步" : null);

        Assert.Equal("结果\n（够用就进下一步）", msgs.Single(m => m.Role == "tool").Content);
    }

    [Fact]
    public async Task 工具参数写到长度上限被截断_放宽一倍重来_不执行半截的()
    {
        var model = new ScriptedModel(
            new ToolRoundResult("", [new ToolCall("c1", "search_documents", "{\"query\":\"写到一半")], "length"),
            new ToolRoundResult("", [new ToolCall("c2", "search_documents", "{\"query\":\"釜\"}")], "tool_calls"),
            new ToolRoundResult("好了。", [], "stop"));
        var ran = new List<string>();
        var r = await new AssistantLoop(model, new AssistantLoopOptions(MaxTokens: 6000)).RunAsync(
            [new("user", "q")], Tools,
            (call, _) => { ran.Add(call.Id); return Task.FromResult(new ToolOutcome("x", "x", "搜索资料", "", null)); },
            _ => Task.CompletedTask, CancellationToken.None);

        Assert.Equal(["c2"], ran);                        // 半截的那次没执行
        Assert.Equal(12000, model.Seen[1].MaxTokens);     // 重来的那轮长度放宽一倍
        Assert.Equal(6000, model.Seen[2].MaxTokens);      // 之后恢复
        Assert.Equal("好了。", r.Answer);
    }

    [Fact]
    public async Task 放宽了还截断_告诉模型拆短再写()
    {
        var model = new ScriptedModel(
            new ToolRoundResult("", [new ToolCall("c1", "search_documents", "{\"query\":\"半截")], "length"),
            new ToolRoundResult("", [new ToolCall("c2", "search_documents", "{\"query\":\"还是半截")], "length"),
            new ToolRoundResult("先给精简版。", [], "stop"));
        var msgs = new List<AgentMessage> { new("user", "q") };
        var ran = 0;
        var r = await new AssistantLoop(model, new AssistantLoopOptions()).RunAsync(msgs, Tools,
            (_, _) => { ran++; return Task.FromResult(new ToolOutcome("x", "x", "搜索资料", "", null)); },
            _ => Task.CompletedTask, CancellationToken.None);

        Assert.Equal(0, ran);
        Assert.Contains(msgs, m => m.Role == "tool" && m.Content is { } c && c.Contains("截断") && c.Contains("拆短"));
        Assert.Equal("error", Assert.Single(r.Steps).Status);
    }

    [Fact]
    public async Task 上下文不够放宽不了_关掉思考重来一遍_还截断就告诉模型_再截断就不给工具直接答()
    {
        // 知道上下文多大、回答上限本来就是「剩下的全给」：放宽一倍也多不出来
        var cut = new ToolRoundResult("", [new ToolCall("c", "show_block", "{\"kind\":\"pid\",\"data\":{\"equipment\":[")], "length");
        var model = new ScriptedModel(cut, cut, cut, new ToolRoundResult("图太大，分两部分出。", [], "stop"));
        var msgs = new List<AgentMessage> { new("user", "画一张 PID") };
        var ran = 0;
        var r = await new AssistantLoop(model, new AssistantLoopOptions(MaxTokens: 8192, ContextTokens: 8192)).RunAsync(msgs, Tools,
            (_, _) => { ran++; return Task.FromResult(new ToolOutcome("x", "x", "回答卡片", "", null)); },
            _ => Task.CompletedTask, CancellationToken.None);

        Assert.Equal(0, ran);                              // 半截的都没执行
        Assert.Equal(4, model.Calls);                      // 重来一遍、告诉两次、最后直接答：不会一直重写
        Assert.True(model.Seen[0].Think);
        Assert.False(model.Seen[1].Think);                 // 重来的那遍关掉思考，额度全给内容
        Assert.True(model.Seen[2].AllowTools);
        Assert.False(model.Seen[3].AllowTools);            // 拆过还写不完：不再给工具
        Assert.Equal("图太大，分两部分出。", r.Answer);
        // 半截的参数不留在对话里；给画图的话是「分成几张」，不是讲怎么分段写代码
        Assert.All(msgs.Where(m => m.ToolCalls is not null).SelectMany(m => m.ToolCalls!), c => Assert.Equal("{}", c.ArgumentsJson));
        Assert.Contains(msgs, m => m.Role == "tool" && m.Content!.Contains("分成几张"));
    }

    [Fact]
    public void 早先的大块工具参数换成一句话_每个工具最近一次的留着()
    {
        var big = new string('x', 3000);
        var msgs = new List<AgentMessage>
        {
            new("user", "q"),
            new("assistant", "", [new ToolCall("a", "show_block", "{\"v\":\"" + big + "1\"}"), new ToolCall("b", "plan", "{}")]),
            new("tool", "已显示", ToolCallId: "a"),
            new("tool", "ok", ToolCallId: "b"),
            new("assistant", "", [new ToolCall("c", "run_python", "{\"code\":\"" + big + "\"}")]),
            new("tool", "ok", ToolCallId: "c"),
            new("assistant", "", [new ToolCall("d", "show_block", "{\"v\":\"" + big + "2\"}")]),
            new("tool", "已显示", ToolCallId: "d"),
        };
        Assert.Equal(1, AssistantLoop.TrimOldCallArgs(msgs));
        Assert.Contains("_omitted", msgs[1].ToolCalls![0].ArgumentsJson);     // 更早的那张图换掉了
        System.Text.Json.JsonDocument.Parse(msgs[1].ToolCalls![0].ArgumentsJson).Dispose();   // 换下来的还是合法 JSON
        Assert.Equal("{}", msgs[1].ToolCalls![1].ArgumentsJson);             // 小的不动
        Assert.Contains(big, msgs[4].ToolCalls![0].ArgumentsJson);           // 代码只有这一次，留着
        Assert.Contains(big + "2", msgs[6].ToolCalls![0].ArgumentsJson);     // 最近一张图留着（改图要在它上面改）
        Assert.Equal(0, AssistantLoop.TrimOldCallArgs(msgs));                // 再跑一遍不会再动
    }

    [Fact]
    public async Task Runs_tools_until_the_model_answers()
    {
        var model = new ScriptedModel(
            new ToolRoundResult("我先查一下", [new ToolCall("c1", "search_documents", "{\"query\":\"釜\"}")], "tool_calls"),
            new ToolRoundResult("做过，设计压力 3 MPa[1]。", [], "stop"));
        var events = new List<QaEvent>();
        var msgs = new List<AgentMessage> { new("system", "s"), new("user", "q") };
        var r = await new AssistantLoop(model, new AssistantLoopOptions()).RunAsync(msgs, Tools,
            (call, _) => Task.FromResult(new ToolOutcome("[1] 设计压力 3 MPa", "[1]", "搜索资料", "釜", "找到 1 段")),
            e => { events.Add(e); return Task.CompletedTask; }, CancellationToken.None);

        Assert.Equal("做过，设计压力 3 MPa[1]。", r.Answer);
        Assert.Equal(2, r.Rounds);
        Assert.Single(r.Steps);
        // 先说的「我先查一下」被清掉，过程有 running 和 done 两条
        Assert.Contains(events, e => e.Kind == "replace");
        Assert.Equal(2, events.Count(e => e.Kind == "step"));
        Assert.Contains(msgs, m => m.Role == "tool" && m.ToolCallId == "c1");
    }

    [Fact]
    public async Task Forces_an_answer_after_the_round_limit()
    {
        var model = new ScriptedModel(
            new ToolRoundResult("", [new ToolCall("c1", "search_documents", "{}")], "tool_calls"),
            new ToolRoundResult("", [new ToolCall("c2", "search_documents", "{}")], "tool_calls"),
            new ToolRoundResult("只能先说到这", [], "stop"));
        var r = await new AssistantLoop(model, new AssistantLoopOptions(MaxRounds: 2)).RunAsync(
            [new("user", "q")], Tools,
            (_, _) => Task.FromResult(new ToolOutcome("x", "x", "搜索资料", "", null)),
            _ => Task.CompletedTask, CancellationToken.None);
        Assert.Equal("只能先说到这", r.Answer);
        Assert.False(model.Seen[2].AllowTools);
        Assert.True(r.HitRoundLimit);
    }

    [Fact]
    public async Task Unfinished_plan_nudges_the_model_to_keep_going()
    {
        // 模型做完第一步就说「接下来我将……」想收尾：提醒它一次，它接着调工具做完，再回答
        var model = new ScriptedModel(
            new ToolRoundResult("", [new ToolCall("c1", "search_documents", "{}")], "tool_calls"),
            new ToolRoundResult("接下来我将列大纲。", [], "stop"),
            new ToolRoundResult("", [new ToolCall("c2", "search_documents", "{}")], "tool_calls"),
            new ToolRoundResult("都做完了。", [], "stop"));
        var left = 2;
        var msgs = new List<AgentMessage> { new("user", "q") };
        var r = await new AssistantLoop(model, new AssistantLoopOptions()).RunAsync(msgs, Tools,
            (_, _) => { left--; return Task.FromResult(new ToolOutcome("x", "x", "搜索资料", "", null)); },
            _ => Task.CompletedTask, CancellationToken.None,
            continueHint: () => left > 0 ? "还有没做完的" : null);
        Assert.Equal("都做完了。", r.Answer);
        Assert.Equal(2, r.Steps.Count);
        Assert.Contains(msgs, m => m.Role == "user" && m.Content == "还有没做完的");
    }

    [Theory]
    [InlineData("""{"object":"list","data":[{"id":"Qwen/Qwen3.8-27B","max_model_len":32768}]}""", 32768)]
    [InlineData("""{"data":[{"id":"deepseek-chat"}]}""", null)]
    [InlineData("""{"error":"x"}""", null)]
    public void Reads_max_model_len_from_models_list(string json, int? expected)
    {
        using var doc = System.Text.Json.JsonDocument.Parse(json);
        Assert.Equal(expected, HT.Agent.Infrastructure.Services.ModelContextProbe.MaxModelLen(doc.RootElement));
    }

    [Theory]
    [InlineData("<html><title>WTS-WAF拦截详情</title><body><h1>出现该页面的原因：</h1><p>1.你的请求是黑客攻击</p></body></html>", true)]
    [InlineData("<html><title>反应釜选型</title><body><p>高压反应釜由釜体、搅拌、加热组成，防火墙一词与此无关。</p></body></html>", false)]
    public void Recognizes_waf_block_pages(string html, bool blocked)
        => Assert.Equal(blocked, HT.Agent.Infrastructure.Clients.WebFetcher.BlockPage(html));

    [Fact]
    public void Finds_site_icons_in_page_head()
    {
        const string html = """
            <head><link rel="apple-touch-icon" href="/apple.png"><link rel="mask-icon" href="/m.svg">
            <link rel='shortcut icon' href='/img/fav.ico?v=2'><link href="/i.svg" rel="icon" type="image/svg+xml">
            <link rel="stylesheet" href="/a.css"><link rel=icon href=data:image/png;base64,xx></head>
            """;
        Assert.Equal(["/img/fav.ico?v=2", "/apple.png"], HT.Agent.Infrastructure.Clients.WebFetcher.IconLinks(html));
    }

    [Fact]
    public void Plugin_switches_map_to_tool_names()
    {
        var off = HT.Agent.Infrastructure.Services.AssistantService.OffTools(["web", "browser", "nope"]);
        Assert.Contains("web_search", off);
        Assert.Contains("fetch_url", off);
        Assert.Contains("browser_act", off);
        Assert.Contains("browser", off);
        Assert.DoesNotContain("search_documents", off);
        Assert.Empty(HT.Agent.Infrastructure.Services.AssistantService.OffTools(null));
    }

    [Theory]
    [InlineData(new byte[] { 0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A }, "image/png")]
    [InlineData(new byte[] { 0, 0, 1, 0, 1, 0 }, "image/x-icon")]
    [InlineData(new byte[] { 0xFF, 0xD8, 0xFF, 0xE0 }, "image/jpeg")]
    [InlineData(new byte[] { (byte)'<', (byte)'h', (byte)'t', (byte)'m', (byte)'l' }, null)]
    public void Sniffs_icon_format_from_bytes(byte[] bytes, string? type)
        => Assert.Equal(type, HT.Agent.Infrastructure.Clients.WebFetcher.SniffImage(bytes));

    [Fact]
    public async Task 提醒了接着做却原地不动_不再提醒()
    {
        // 计划没做完就想收尾：提醒一次。它没去做（没调工具）又来收尾：再提醒也没用，照它写的交
        var model = new ScriptedModel(
            new ToolRoundResult("a", [], "stop"), new ToolRoundResult("b", [], "stop"), new ToolRoundResult("c", [], "stop"));
        var r = await new AssistantLoop(model, new AssistantLoopOptions()).RunAsync([new("user", "q")], Tools,
            (_, _) => Task.FromResult(new ToolOutcome("x", "x", "", "", null)), _ => Task.CompletedTask, CancellationToken.None,
            continueHint: () => "还有");
        Assert.Equal("b", r.Answer);
        Assert.Equal(2, r.Rounds);
    }

    [Fact]
    public async Task 提醒了真去做了_下次没做完再停还会提醒()
    {
        // 做不做完由计划定，不按固定次数掐：每次提醒后它都真去做了（调了工具），再停就再提醒；直到提醒了它不动为止
        ToolRoundResult Call(string id) => new("", [new ToolCall(id, "search_documents", "{}")], "tool_calls");
        var model = new ScriptedModel(
            new ToolRoundResult("a", [], "stop"), Call("c1"),
            new ToolRoundResult("b", [], "stop"), Call("c2"),
            new ToolRoundResult("c", [], "stop"), Call("c3"),
            new ToolRoundResult("d", [], "stop"), new ToolRoundResult("e", [], "stop"));
        var left = true;
        var r = await new AssistantLoop(model, new AssistantLoopOptions(MaxRounds: 12)).RunAsync([new("user", "q")], Tools,
            (_, _) => Task.FromResult(new ToolOutcome("x", "x", "", "", null)), _ => Task.CompletedTask, CancellationToken.None,
            continueHint: () => left ? "还有" : null);
        // 提醒了 4 次（原来最多 2 次）；第 4 次提醒后它没动，照它写的交
        Assert.Equal("e", r.Answer);
        Assert.Equal(8, r.Rounds);
        Assert.True(AssistantLoop.MaxNudges >= 4);
    }

    [Fact]
    public async Task Tool_errors_go_back_to_the_model_instead_of_failing()
    {
        var model = new ScriptedModel(
            new ToolRoundResult("", [new ToolCall("c1", "search_documents", "{}")], "tool_calls"),
            new ToolRoundResult("没查到", [], "stop"));
        var msgs = new List<AgentMessage> { new("user", "q") };
        var r = await new AssistantLoop(model, new AssistantLoopOptions()).RunAsync(msgs, Tools,
            (_, _) => throw new InvalidOperationException("库挂了"), _ => Task.CompletedTask, CancellationToken.None);
        Assert.Equal("没查到", r.Answer);
        Assert.Equal("error", r.Steps[0].Status);
        Assert.Contains("库挂了", msgs.Last(m => m.Role == "tool").Content);
    }

    [Fact]
    public void Shrinks_oldest_tool_results_first()
    {
        var msgs = new List<AgentMessage> { new("system", "s"), new("tool", new string('a', 100)), new("tool", new string('b', 100)) };
        var compacts = new Dictionary<int, string> { [1] = "A", [2] = "B" };
        AssistantLoop.Shrink(msgs, compacts, 120);
        Assert.Equal("A", msgs[1].Content);
        Assert.Equal(new string('b', 100), msgs[2].Content);
    }
}
