using System.Text.Json;
using System.Text.Json.Nodes;
using HT.Agent.Application.Abstractions;
using HT.Agent.Application.Logic;
using HT.Agent.Infrastructure.Clients;
using HT.Agent.Infrastructure.Services;

namespace HT.Agent.Tests;

/// <summary>回答卡片边写边显示：半截 JSON 截到整行、卡片草稿、流里的工具参数报出去、回合循环收草稿。</summary>
public class StreamingCardTests
{
    [Fact]
    public void 半截JSON截到最后一整行_补上括号()
    {
        var s = "{\"kind\":\"deviation\",\"title\":\"偏离表\",\"data\":{\"rows\":[{\"item\":\"设计压力\",\"req\":\"10 MPa\"},{\"item\":\"设计温";
        var n = PartialJson.Parse(s, 3)!.AsObject();
        Assert.Equal("deviation", n["kind"]!.GetValue<string>());
        Assert.Equal("偏离表", n["title"]!.GetValue<string>());
        var rows = n["data"]!["rows"]!.AsArray();
        Assert.Single(rows);
        Assert.Equal("10 MPa", rows[0]!["req"]!.GetValue<string>());
    }

    [Fact]
    public void 一行里只写了一半格子的不出来()
    {
        // 第二行写了 item、还没写 req：maxDepth=3 时行里的逗号不截，这一行整个不要
        var s = "{\"kind\":\"deviation\",\"data\":{\"rows\":[{\"item\":\"a\",\"req\":\"1\"},{\"item\":\"b\",\"re";
        var rows = PartialJson.Parse(s, 3)!["data"]!["rows"]!.AsArray();
        Assert.Single(rows);
    }

    [Fact]
    public void 写完整的照常解析_写错的返回空()
    {
        Assert.Equal(2, PartialJson.Parse("{\"a\":[1,2]}", 1)!["a"]!.AsArray().Count);
        Assert.Null(PartialJson.Parse("", 3));
        Assert.Null(PartialJson.Parse("}{", 3));
        // 字符串里的括号、逗号、转义引号不算
        var n = PartialJson.Parse("{\"t\":\"a,b]}\\\"c\",\"x\":", 1)!;
        Assert.Equal("a,b]}\"c", n["t"]!.GetValue<string>());
    }

    [Fact]
    public void 卡片草稿_表格一行一行_图先占位()
    {
        var table = Json(AssistantService.CardDraft("c1", "show_table",
            "{\"title\":\"比价\",\"kind\":\"matrix\",\"columns\":[{\"label\":\"供应商\"},{\"label\":\"单价\",\"type\":\"money\"}],\"rows\":[[\"甲\",\"10\"],[\"乙\",\"1"));
        Assert.Equal("table", table["kind"]!.GetValue<string>());
        Assert.Equal("matrix", table["style"]!.GetValue<string>());
        Assert.Single(table["rows"]!.AsArray());
        Assert.True(table["partial"]!.GetValue<bool>());
        Assert.Equal("c1", table["draft"]!.GetValue<string>());

        var dev = Json(AssistantService.CardDraft("c2", "show_block",
            "{\"kind\":\"deviation\",\"title\":\"偏离\",\"data\":{\"rows\":[{\"item\":\"a\"},{\"item\":\"b\"},{\"ite"));
        Assert.False(dev["pending"]!.GetValue<bool>());
        Assert.Equal(2, dev["data"]!["rows"]!.AsArray().Count);

        // 画一半没法看的图（工艺流程图这类）：只出「正在画」的框，不带数据
        var pfd = Json(AssistantService.CardDraft("c3", "show_block", "{\"kind\":\"pfd\",\"title\":\"釜\",\"data\":{\"nodes\":[{\"id\":\"R1\"},"));
        Assert.True(pfd["pending"]!.GetValue<bool>());
        Assert.Null(pfd["data"]);

        // 管道仪表图从 2026-12-17 起不在这一类里：设备一台一台写完就发，右边画图栏跟着长出来
        var pid = Json(AssistantService.CardDraft("c7", "show_block", "{\"kind\":\"pid\",\"title\":\"釜\",\"data\":{\"equipment\":[{\"tag\":\"R-101\"},{\"ta"));
        Assert.False(pid["pending"]!.GetValue<bool>());
        Assert.Single(pid["data"]!["equipment"]!.AsArray());

        // 还认不出是什么卡片：不发
        Assert.Null(AssistantService.CardDraft("c4", "show_block", "{\"ki"));
        Assert.Null(AssistantService.CardDraft("c5", "show_block", "{\"kind\":\"nope\",\"data\":{}}"));
        Assert.Null(AssistantService.CardDraft("c6", "show_table", "{\"title\":\"x\",\"columns\":["));
    }

    [Fact]
    public void 流里带用量_边写边报的和只在最后报的都读得到()
    {
        // 边写边报：每一片都带 usage，写出来的数一路往上涨
        var acc = new OpenAiToolChatClient.StreamAccumulator();
        acc.Feed("{\"choices\":[{\"delta\":{\"reasoning\":\"想\"}}],\"usage\":{\"prompt_tokens\":900,\"completion_tokens\":12,\"total_tokens\":912}}");
        Assert.Equal(12, acc.CompletionTokens);
        acc.Feed("{\"choices\":[{\"delta\":{\"content\":\"答\"},\"finish_reason\":\"stop\"}],\"usage\":{\"prompt_tokens\":900,\"completion_tokens\":57,\"total_tokens\":957}}");
        // 末尾那一片 choices 是空的，只有用量
        acc.Feed("{\"choices\":[],\"usage\":{\"prompt_tokens\":900,\"completion_tokens\":58,\"total_tokens\":958}}");
        var r = acc.Result();
        Assert.Equal("答", r.Content);
        Assert.Equal(900, r.PromptTokens);
        Assert.Equal(58, r.CompletionTokens);

        // 不报用量的模型服务：是 0，不出错
        var none = new OpenAiToolChatClient.StreamAccumulator();
        none.Feed("{\"choices\":[{\"delta\":{\"content\":\"答\"}}],\"usage\":null}");
        Assert.Equal(0, none.Result().CompletionTokens);
        // 用量里的数不是数字（有的服务先给 null）：当没报，正文照收，不能把整轮带断
        Assert.Equal("好", none.Feed("{\"choices\":[{\"delta\":{\"content\":\"好\"}}],\"usage\":{\"prompt_tokens\":null,\"completion_tokens\":\"3\"}}"));
        Assert.Equal(0, none.Result().CompletionTokens);
    }

    [Fact]
    public void 流里的工具参数一段段报出来_编号认第一次给的()
    {
        var acc = new OpenAiToolChatClient.StreamAccumulator();
        acc.Feed("{\"choices\":[{\"delta\":{\"tool_calls\":[{\"index\":0,\"id\":\"tool-a\",\"function\":{\"name\":\"show_block\",\"arguments\":\"{\\\"kind\\\":\"}}]}}]}");
        var first = acc.TakeTouched();
        Assert.Single(first);
        Assert.Equal(("tool-a", "show_block", "{\"kind\":"), first[0]);
        Assert.Empty(acc.TakeTouched());   // 没有新内容就不再报

        // 后面的分片又带了个不同的编号：不换（边写边显示的草稿已经用上了第一个）
        acc.Feed("{\"choices\":[{\"delta\":{\"tool_calls\":[{\"index\":0,\"id\":\"tool-b\",\"function\":{\"arguments\":\"\\\"steps\\\"}\"}}]}}]}");
        var second = acc.TakeTouched();
        Assert.Equal("tool-a", second[0].Id);
        Assert.Equal("{\"kind\":\"steps\"}", second[0].Args);
        Assert.Equal("tool-a", acc.Result().ToolCalls[0].Id);
    }

    [Fact]
    public void 模型服务没给编号_补一个_最后执行时还是它()
    {
        var acc = new OpenAiToolChatClient.StreamAccumulator();
        acc.Feed("{\"choices\":[{\"delta\":{\"tool_calls\":[{\"index\":0,\"function\":{\"name\":\"show_table\",\"arguments\":\"{\"}}]}}]}");
        var id = acc.TakeTouched()[0].Id;
        Assert.StartsWith("call_", id);
        Assert.Equal(id, acc.Result().ToolCalls[0].Id);
    }

    private sealed class DraftingModel : IToolChatClient
    {
        public int Calls;
        public Task<ToolRoundResult> RunRoundAsync(IReadOnlyList<AgentMessage> messages, IReadOnlyList<ToolSpec> tools,
            ToolRoundOptions options, Func<string, Task>? onText, CancellationToken ct = default)
            => Calls++ == 0 ? Draft(options) : Task.FromResult(new ToolRoundResult("答好了", [], "stop"));

        private static async Task<ToolRoundResult> Draft(ToolRoundOptions options)
        {
            if (options.OnToolDraft is { } d) await d("c1", "show_block", "{\"kind\":\"steps\",\"data\":{\"items\":[{\"t\":\"a\"},");
            return new ToolRoundResult("", [new ToolCall("c1", "show_block", "{\"kind\":\"steps\",\"data\":{\"items\":[]}}")], "tool_calls");
        }
    }

    [Fact]
    public async Task 回合循环把草稿报出去_工具执行完收掉()
    {
        var events = new List<QaEvent>();
        var drafts = new List<string>();
        var model = new DraftingModel();
        var loop = new AssistantLoop(model, new AssistantLoopOptions(OnToolDraft: (id, tool, _) => { drafts.Add($"{id}:{tool}"); return Task.CompletedTask; }));
        var r = await loop.RunAsync([new("user", "q")], [new("show_block", "组件", new { })],
            (_, _) => Task.FromResult(new ToolOutcome("已显示", "已显示", "回答组件", "", null)),
            e => { events.Add(e); return Task.CompletedTask; }, CancellationToken.None);

        Assert.Equal("答好了", r.Answer);
        Assert.Equal(new[] { "c1:show_block" }, drafts);
        var settle = events.Single(e => e.Kind == "artifact_settle");
        Assert.Equal("c1", JsonSerializer.SerializeToNode(settle.Payload)!["draft"]!.GetValue<string>());
    }

    private static JsonObject Json(object? o) => JsonSerializer.SerializeToNode(o)!.AsObject();
}
