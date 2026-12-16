using System.Text.Json;
using HT.Agent.Application.Logic;

namespace HT.Agent.Tests;

/// <summary>试用反馈修的几处：导出只留正文、说做了文件其实没做、Excel 排版问题。</summary>
public class FeedbackFixTests
{
    private const string Answer = """
        文件已重新生成（上方可下载），内容和上一版一致：

        - 标题 + 商务信息 + 10 行明细
        - 公式自动重算：每行金额 = 数量 × 单价

        如果这版还有显示问题，把具体哪一行告诉我；要按某台设备填入真实配置和价格也可以直接说。
        """;

    [Fact]
    public void 导出时去掉结尾问用户的话和指向界面的说明()
    {
        var clean = ExportText.Clean(Answer);
        Assert.DoesNotContain("告诉我", clean);
        Assert.DoesNotContain("上方可下载", clean);
        Assert.StartsWith("文件已重新生成，内容和上一版一致：", clean);
        Assert.Contains("公式自动重算", clean);
    }

    [Fact]
    public void 正文只有一段时不删_表格和标题不当收尾话()
    {
        Assert.Equal("如果压力超过 10 MPa，要按 GB/T 150 做分析设计。", ExportText.Clean("如果压力超过 10 MPa，要按 GB/T 150 做分析设计。"));
        Assert.False(ExportText.IsFollowUp("| 项目 | 如需调整 |"));
        Assert.False(ExportText.IsFollowUp("## 如有疑问的处理"));
        Assert.True(ExportText.IsFollowUp("需要我再按客户的工况调整吗？"));
    }

    [Fact]
    public void 文档标题用回答自己的标题_没有就不加()
    {
        Assert.Equal("50L 反应釜选型", ExportText.Heading("# 50L 反应釜选型\n\n正文"));
        Assert.Null(ExportText.Heading("正文第一段"));
    }

    [Theory]
    [InlineData("帮我重新生成一下文件", "文件已重新生成（上方可下载），内容和上一版一致", true)]
    [InlineData("做一个报价单模板", "报价单做好了，包含 10 行明细", true)]
    [InlineData("把税率改成 9%", "已经改好了报价单，税率改成 9%", true)]
    [InlineData("这个报价单的税率是多少", "上方报价单里税率是 13%", false)]
    [InlineData("帮我做一个报价单", "做报价单之前，想确认一下客户名称", false)]
    [InlineData("接着做没做完的步骤：重写最终回答，如实列交付物", "连续流混酸硝化装置 PID 已出图，设计说明文件在生成中。", true)]
    [InlineData("帮我做一份报价单", "报价单正在生成，稍后发给你", true)]
    public void 认出说做好了文件的回答(string q, string a, bool expected) => Assert.Equal(expected, TaskFlow.ClaimsFile(q, a));

    [Theory]
    [InlineData("帮我生成一个硝化反应的PID流程图", "下面按「间歇釜式硝化（混酸滴加到反应釜）」这一最常见形式出一张示意 PID，含加料泵、反应釜", true)]
    [InlineData("画一个加氢反应的工艺流程图", "流程如下图，反应器出口经冷却器进分离罐", true)]
    [InlineData("PID流程图里FV是什么意思", "FV 是流量调节阀，下面这张图里……", false)]
    [InlineData("帮我生成一个硝化反应的PID流程图", "做 PID 之前想确认一下：是间歇釜式还是连续管式？", false)]
    public void 认出说出图了的回答(string q, string a, bool expected) => Assert.Equal(expected, TaskFlow.ClaimsDiagram(q, a));

    [Fact]
    public void 要画图的问题自动走标准档()
    {
        Assert.Equal(ThinkLevel.Standard, ThinkLevels.Auto("帮我生成一个硝化反应的PID流程图", false).Level);
        Assert.Equal(ThinkLevel.Fast, ThinkLevels.Auto("你好", false).Level);
    }

    [Fact]
    public void Excel排版问题_还有重做次数就先改_最后一次照样交()
    {
        var info = JsonDocument.Parse("""{"sheets":1,"layout":["报价单!D4「联系人/电话」比格子宽"]}""").RootElement;
        Assert.Single(MadeFiles.LayoutIssues(info));
        Assert.Empty(MadeFiles.LayoutIssues(JsonDocument.Parse("""{"sheets":1}""").RootElement));
        Assert.True(MadeFiles.FixLayoutFirst(0));
        Assert.True(MadeFiles.FixLayoutFirst(1));
        Assert.False(MadeFiles.FixLayoutFirst(MadeFiles.MaxAttempts - 1));
    }

    [Theory]
    [InlineData("image.png", null, "image/png")]
    [InlineData("现场照片.JPG", "application/octet-stream", "image/jpeg")]
    [InlineData("截图.webp", "image/webp", "image/webp")]
    public void 图片能当附件传_类型按扩展名补(string name, string? type, string expected)
    {
        Assert.True(HT.Agent.Application.Abstractions.AttachmentLimits.IsImage(name));
        Assert.Contains(System.IO.Path.GetExtension(name).ToLowerInvariant(), HT.Agent.Application.Abstractions.AttachmentLimits.Extensions);
        Assert.Equal(expected, HT.Agent.Application.Abstractions.AttachmentLimits.ImageType(name, type));
    }

    [Fact]
    public void 文档不当图片()
    {
        Assert.False(HT.Agent.Application.Abstractions.AttachmentLimits.IsImage("方案.docx"));
        Assert.False(HT.Agent.Application.Abstractions.AttachmentLimits.IsImage("图纸.dwg"));
    }
}
