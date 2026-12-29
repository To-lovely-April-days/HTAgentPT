using System.Text.Json.Nodes;
using HT.Agent.Application.Logic;
using Xunit;

namespace HT.Agent.Tests;

public class PptDesignTests
{
    [Fact]
    public void Palette_is_picked_by_name_and_defaults_to_navy()
    {
        Assert.Equal("navy", PptDesign.PickPalette(null).Code);
        Assert.Equal("navy", PptDesign.PickPalette("随便写的").Code);
        Assert.Equal("indigo", PptDesign.PickPalette("靛蓝").Code);
        Assert.Equal("indigo", PptDesign.PickPalette("RTQEN 靛蓝").Code);
        Assert.Equal("graphite", PptDesign.PickPalette("石墨橙").Code);
        Assert.Equal("navy", PptDesign.PickPalette("深海蓝").Code);
        // 整份退回自带主题时要找得到对应的那一套
        Assert.All(PptDesign.Palettes, p => Assert.Contains(p.Theme, new[] { "indigo", "navy", "graphite" }));
    }

    [Fact]
    public void Plan_is_used_only_when_it_has_one_line_per_page()
    {
        Assert.Equal(new[] { "左边大标题", "数字卡片" }, PptDesign.ParsePlan("好的：\n[\"左边大标题\", \"数字卡片\"]\n", 2));
        Assert.Equal(new[] { "时间线" }, PptDesign.ParsePlan("[{\"layout\":\"时间线\"}]", 1));
        Assert.Null(PptDesign.ParsePlan("[\"只有一条\"]", 2));          // 条数对不上
        Assert.Null(PptDesign.ParsePlan("[\"\", \"空的不算\"]", 2));
        Assert.Null(PptDesign.ParsePlan("没有给出 JSON", 2));
        Assert.Null(PptDesign.ParsePlan("[不是合法的 JSON", 1));
    }

    [Fact]
    public void Content_page_prompt_keeps_title_and_footer_for_the_system()
    {
        var page = JsonNode.Parse("""{"type":"num","title":"主要参数","numbers":[{"value":"10 MPa","label":"设计压力"}]}""")!.AsObject();
        var text = PptDesign.PagePrompt(PptDesign.Palettes[0], page, 3, 8, "数字卡片横排");
        Assert.Contains("第 3 页，共 8 页", text);
        Assert.Contains("标题「主要参数」", text);
        Assert.Contains("你不要画", text);
        Assert.Contains("y 从 150 到 640", text);
        Assert.Contains("10 MPa", text);
        Assert.Contains("版式：数字卡片横排", text);
        Assert.Contains("#0F4C81", text);                               // 配色写给模型了
        Assert.DoesNotContain("\"type\"", text.Split("这一页的内容")[1]);   // type 不是要出现在页面上的字
    }

    [Fact]
    public void Cover_is_drawn_whole_and_photo_pages_ask_for_a_slot()
    {
        var cover = JsonNode.Parse("""{"type":"cover","title":"30 L 加氢釜方案","subtitle":"某公司"}""")!.AsObject();
        var text = PptDesign.PagePrompt(PptDesign.Palettes[1], cover, 1, 8, "左边大标题");
        Assert.Contains("整页由你画", text);
        Assert.DoesNotContain("y 从 150 到 640", text);

        var img = JsonNode.Parse("""{"type":"img","title":"现场","bullets":["运行两年"],"image":"in/img1.png"}""")!.AsObject();
        var withPhoto = PptDesign.PagePrompt(PptDesign.Palettes[0], img, 2, 8, "左边照片");
        Assert.Contains("id=\"photo\"", withPhoto);
        Assert.DoesNotContain("in/img1.png", withPhoto);                 // 文件路径不给模型
    }

    [Fact]
    public void Fix_prompt_carries_the_last_drawing_and_the_problems()
    {
        var text = PptDesign.FixPrompt("画这一页", "<svg>上次的</svg>", ["文字超出画布", "出现了给定文字里没有的数字：2023"]);
        Assert.StartsWith("画这一页", text);
        Assert.Contains("<svg>上次的</svg>", text);
        Assert.Contains("- 文字超出画布", text);
        Assert.Contains("2023", text);
        Assert.DoesNotContain("你上次画的是", PptDesign.FixPrompt("画这一页", null, ["这一页没有画出来"]));
    }

    [Fact]
    public void Problems_are_read_per_page_and_deck_level_ones_are_dropped()
    {
        var report = JsonNode.Parse("""{"built":false,"problems":{"0":["缺页"],"3":["超宽","重叠"],"5":[]}}""");
        var map = PptDesign.Problems(report);
        Assert.Single(map);
        Assert.Equal(2, map[3].Count);
        Assert.Empty(PptDesign.Problems(JsonNode.Parse("""{"built":true}""")));
    }

    [Fact]
    public void Report_says_which_pages_fell_back_to_the_fixed_layout()
    {
        var (forModel, checks) = PptDesign.Report(8, [5], 2, "深海蓝");
        Assert.Contains("第 5 页", forModel);
        Assert.Contains("8 页", checks);
        Assert.Contains("1 页用了固定版式", checks);
        Assert.Contains("2 页照检查结果改过", checks);
        var (clean, cleanChecks) = PptDesign.Report(8, [], 0, "靛蓝");
        Assert.DoesNotContain("固定版式", clean);
        Assert.Equal(3, cleanChecks.Count);
    }
}
