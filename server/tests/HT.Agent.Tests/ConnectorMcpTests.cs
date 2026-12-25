using System.Text.Json.Nodes;
using HT.Agent.Infrastructure.Clients;
using Xunit;

namespace HT.Agent.Tests;

/// <summary>钉钉、ERP 的 MCP 接入：消息格式、ERP 演示数据的查找、口令。钉钉那部分要连钉钉或数据库，这里不测。</summary>
public class ConnectorMcpTests
{
    private static readonly ConnectorMcpServer Server = new(null!, null!);

    private static JsonObject Call(string tool, JsonObject args) => new()
    {
        ["jsonrpc"] = "2.0", ["id"] = 7, ["method"] = "tools/call",
        ["params"] = new JsonObject { ["name"] = tool, ["arguments"] = args },
    };

    private static async Task<JsonNode?> Erp(string? keyword)
    {
        var reply = await Server.HandleAsync("erp", Call("query_material_price", new JsonObject { ["keyword"] = keyword }), CancellationToken.None);
        Assert.NotNull(reply);
        Assert.Equal(7, reply!["id"]!.GetValue<int>());
        return ConnectorMcpClient.Unwrap(reply.ToJsonString());
    }

    [Fact]
    public async Task Erp_finds_materials_by_all_keywords_and_marks_demo()
    {
        var r = await Erp("316L 板材");
        Assert.True(r!["demo"]!.GetValue<bool>());
        Assert.True(r["matched"]!.GetValue<bool>());
        var items = r["items"]!.AsArray();
        Assert.Equal(2, items.Count);
        Assert.All(items, it => Assert.Equal("不锈钢板", it!["name"]!.ToString()));
        Assert.Contains("演示数据", r["source"]!.ToString());
    }

    [Fact]
    public async Task Erp_ignores_filler_words_in_the_question()
    {
        var r = await Erp("ERP里哈氏合金的价格");
        var items = r!["items"]!.AsArray();
        Assert.Single(items);
        Assert.Equal("M-10110", items[0]!["code"]!.ToString());
    }

    [Fact]
    public async Task Erp_lists_everything_when_nothing_matches_or_no_keyword()
    {
        var none = await Erp("碳纤维");
        Assert.False(none!["matched"]!.GetValue<bool>());
        var all = await Erp(null);
        Assert.True(all!["matched"]!.GetValue<bool>());
        Assert.Equal(all["items"]!.AsArray().Count, none["items"]!.AsArray().Count);
    }

    [Fact]
    public async Task Lists_tools_and_answers_protocol_messages()
    {
        var list = await Server.HandleAsync("erp", new JsonObject { ["jsonrpc"] = "2.0", ["id"] = 1, ["method"] = "tools/list" }, CancellationToken.None);
        Assert.Equal("query_material_price", list!["result"]!["tools"]![0]!["name"]!.ToString());
        var ding = await Server.HandleAsync("dingtalk", new JsonObject { ["jsonrpc"] = "2.0", ["id"] = 2, ["method"] = "tools/list" }, CancellationToken.None);
        Assert.Equal("list_positions", ding!["result"]!["tools"]![0]!["name"]!.ToString());
        var init = await Server.HandleAsync("erp", new JsonObject { ["jsonrpc"] = "2.0", ["id"] = 3, ["method"] = "initialize" }, CancellationToken.None);
        Assert.NotNull(init!["result"]!["capabilities"]!["tools"]);
        // 通知没有 id，不用回
        Assert.Null(await Server.HandleAsync("erp", new JsonObject { ["jsonrpc"] = "2.0", ["method"] = "notifications/initialized" }, CancellationToken.None));
        var unknown = await Server.HandleAsync("erp", new JsonObject { ["jsonrpc"] = "2.0", ["id"] = 4, ["method"] = "resources/list" }, CancellationToken.None);
        Assert.Equal(-32601, unknown!["error"]!["code"]!.GetValue<int>());
    }

    [Fact]
    public async Task Unknown_tool_is_an_error_the_client_reports()
    {
        var reply = await Server.HandleAsync("erp", Call("delete_everything", new JsonObject()), CancellationToken.None);
        Assert.Throws<ConnectorMcpClient.ConnectorException>(() => ConnectorMcpClient.Unwrap(reply!.ToJsonString()));
    }

    [Fact]
    public void Secret_only_matches_itself()
    {
        var a = new ConnectorMcpSecret();
        var b = new ConnectorMcpSecret();
        Assert.True(a.Matches(a.Value));
        Assert.False(a.Matches(b.Value));
        Assert.False(a.Matches(""));
        Assert.False(a.Matches(null));
        Assert.Equal(64, a.Value.Length);
    }
}
