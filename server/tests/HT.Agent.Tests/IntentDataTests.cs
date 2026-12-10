using HT.Agent.Application.Logic;

namespace HT.Agent.Tests;

/// <summary>意图识别小模型的训练例子：从存下的回答里读出怎么处理、用了哪些工具。</summary>
public class IntentDataTests
{
    [Fact]
    public void 读出用了哪些工具_思考和翻技能不算()
    {
        var l = IntentData.From("{\"kind\":\"assistant\",\"steps\":[{\"tool\":\"think\"},{\"tool\":\"use_skill\"},{\"tool\":\"search_documents\"},{\"tool\":\"calculate\"},{\"tool\":\"search_documents\"}]}")!;
        Assert.Equal("tools", l.Route);
        Assert.Equal(["search_documents", "calculate"], l.Tools);
    }

    [Fact]
    public void 怎么处理_文献任务_先问_多步_直接答()
    {
        Assert.Equal("lit_task", IntentData.From("{\"kind\":\"assistant\",\"steps\":[],\"artifacts\":[{\"kind\":\"lit_offer\"}]}")!.Route);
        Assert.Equal("ask", IntentData.From("{\"kind\":\"assistant\",\"steps\":[],\"ask\":{\"question\":\"多大\"}}")!.Route);
        Assert.Equal("plan", IntentData.From("{\"kind\":\"assistant\",\"steps\":[{\"tool\":\"calculate\"}],\"plan\":{\"items\":[{\"title\":\"算\"}]}}")!.Route);
        Assert.Equal("direct", IntentData.From("{\"kind\":\"assistant\",\"steps\":[{\"tool\":\"think\"}]}")!.Route);
    }

    [Fact]
    public void 中断的和别的模式不要()
    {
        Assert.Null(IntentData.From("{\"kind\":\"assistant\",\"interrupted\":true,\"steps\":[]}"));
        Assert.Null(IntentData.From("{\"kind\":\"table\"}"));
        Assert.Null(IntentData.From(null));
    }
}
