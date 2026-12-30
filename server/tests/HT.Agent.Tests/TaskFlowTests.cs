using System.Text.Json;
using HT.Agent.Application.Abstractions;
using HT.Agent.Application.Logic;

namespace HT.Agent.Tests;

/// <summary>助手做事的固定流程：开工前判断、交付前自查和收尾——解析模型交回的 JSON。</summary>
public class TaskFlowTests
{
    static readonly DateTimeOffset T0 = new(2026, 11, 24, 8, 0, 0, TimeSpan.Zero);

    [Fact]
    public void 多步任务_列出步骤_包在代码块里也认得_模型多写的假设不收()
    {
        var t = TaskFlow.ParseTriage("""
            <think>{先想想}</think>好的：
            ```json
            {"mode":"task","steps":["查我司实验室反应釜型号参数","查竞品公开资料","整理对比表","做 PPT"],
             "assumptions":["按 250mL 规格对比","按内部汇报风格"],"blocking":[]}
            ```
            """);
        Assert.True(t.Task);
        Assert.Equal(4, t.Steps.Count);
        // 用户：「开工前定的假设 不是我的要求 这可以删了吧」——不再让模型定假设；它照老样子多写了一栏也不收
        Assert.DoesNotContain("assumptions", TaskFlow.TriagePrompt("做文件"));
        Assert.DoesNotContain("假设", TaskFlow.TriagePrompt("做文件"));
        Assert.Empty(t.Blocking);
    }

    [Fact]
    public void 只有一步的不算多步任务_看不懂的当直接答()
    {
        Assert.False(TaskFlow.ParseTriage("""{"mode":"task","steps":["回答"]}""").Task);
        Assert.False(TaskFlow.ParseTriage("这个问题直接回答就行").Task);
        Assert.False(TaskFlow.ParseTriage("").Task);
    }

    [Fact]
    public void 非问不可的问题_选项不够两个的不要_最多四个()
    {
        var t = TaskFlow.ParseTriage("""
            {"mode":"direct","steps":[],"assumptions":[],"blocking":[
              {"question":"是哪个项目？","options":[{"label":"HT-2024-018","detail":"50L 加氢釜"},{"label":"HT-2025-003"}]},
              {"question":"只有一个选项","options":[{"label":"甲"}]},
              {"question":"要哪种格式？","options":["Word","PDF"],"multiple":true}]}
            """);
        Assert.Equal(2, t.Blocking.Count);
        Assert.Equal("50L 加氢釜", t.Blocking[0].Options[0].Detail);
        Assert.True(t.Blocking[1].Multiple);
        Assert.Equal(["Word", "PDF"], t.Blocking[1].Options.Select(o => o.Label));
    }

    [Fact]
    public void 列好的计划交给助手时写明步骤_不用再问_不带系统替用户定的假设()
    {
        var plan = new TaskPlan();
        plan.Seed(["查资料", "做 PPT"], T0);
        var note = TaskFlow.PlanNote(plan);
        Assert.Contains("1. 查资料（现在做这步）", note);
        Assert.DoesNotContain("假设", note);
        Assert.Contains("不要停下来问用户", note);
        Assert.Equal("now", plan.Items[0].Status);
        Assert.Equal("todo", plan.Items[1].Status);
        Assert.True(plan.Seeded);
    }

    [Fact]
    public void 自查结果_缺口和收尾卡_按钮不够两个就不给()
    {
        var r = TaskFlow.ParseReview("""
            {"problems":["要 PPT 但没有做出文件"],"assumptions":["按 250mL 规格"],"left":["竞品价格没查到"],
             "question":"要换成深色风格吗？","options":["换成深色风格","可以了"]}
            """);
        Assert.Equal(["要 PPT 但没有做出文件"], r.Problems);
        Assert.Equal("要换成深色风格吗？", r.Ask);
        Assert.Equal(2, r.Options.Count);
        Assert.True(r.HasCard);
        // 检查员不再整理「按什么假设做的」，也不拿假设当要求去查
        Assert.DoesNotContain("假设", TaskFlow.ReviewPrompt);
        Assert.DoesNotContain("assumptions", TaskFlow.ReviewPrompt);

        var one = TaskFlow.ParseReview("""{"problems":[],"question":"还要别的吗？","options":["可以了"]}""");
        Assert.Empty(one.Options);
        Assert.Empty(TaskFlow.ParseReview("坏了").Problems);
    }

    [Fact]
    public void 还没做的清单_同一件事只留一条()
    {
        // 用户截图里的四条：检查员列的两条，加上系统补进来的两条，说的是同两件事
        var left = new[]
        {
            "未完成 FIC-101 / FFIC-102 与 XV-101～XV-104 在最终图中的视觉完整性核对",
            "未交付 DXF 或 draw.io 版本文件",
        };
        var still = new[]
        {
            "计划中的核对步骤未完成：FIC-101 / FFIC-102 与 XV-101～XV-104 是否在最终图中完整标出仍未独立核对，不能确认已补齐重叠问题",
            "计划中的“交付文件并重写完整最终回答”未完成，本轮仅生成了 PDF，未重新交付 DXF 或 draw.io 文件",
        };
        Assert.Equal(left, TaskFlow.MergeLeft(left, still));

        // 不是一回事的照样并进来；一字不差的、空的不要；最多 5 条
        var merged = TaskFlow.MergeLeft(["没查到 2024 版标准的原文"], ["回答写到一半停了，没写完", "没查到 2024 版标准的原文", " "]);
        Assert.Equal(["没查到 2024 版标准的原文", "回答写到一半停了，没写完"], merged);
        Assert.Equal(5, TaskFlow.MergeLeft(["甲方的工况没给", "乙烯的物性没查到", "管口方位没定", "保温厚度是估的", "报价按去年的", "交期没问"], []).Count);
    }

    [Fact]
    public void 交给自查的内容_有计划状态和系统查出的问题_长回答留头尾()
    {
        var plan = new TaskPlan();
        plan.Seed(["查资料", "做 PPT"], T0);
        var answer = new string('甲', 5000) + new string('乙', 3000);
        var input = TaskFlow.ReviewInput("对比竞品做 PPT", plan, answer, [], ["计划里没做完的步骤：做 PPT"]);
        Assert.Contains("- 做 PPT：没开始", input);
        Assert.Contains("做出的文件：没有", input);
        Assert.Contains("系统查出来的问题：计划里没做完的步骤：做 PPT", input);
        Assert.Contains("（中间略）", input);
        Assert.EndsWith(new string('乙', 2000), input);
        Assert.DoesNotContain("假设", input);
    }

    [Fact]
    public void 计划能存档恢复_停下来问完接着做()
    {
        var plan = new TaskPlan();
        plan.Seed(["查资料", "整理", "做 PPT"], T0);
        plan.OnStep("s1", "web_search");
        var json = JsonSerializer.Serialize(plan.ToSnap());
        var back = new TaskPlan();
        back.Restore(JsonSerializer.Deserialize<TaskPlan.Snap>(json));
        Assert.Equal(["查资料", "整理", "做 PPT"], back.Items.Select(i => i.Title));
        Assert.Equal(["s1"], back.Items[0].Steps);
        Assert.True(back.Seeded);
        // 早先存的现场里还带着一栏「假设」：照样读得回来，那一栏不管
        var old = new TaskPlan();
        old.Restore(JsonSerializer.Deserialize<TaskPlan.Snap>("""{"Items":[{"Title":"查资料","Status":"now","Note":null,"Started":null,"Ended":null,"Steps":["s1"]}],"Assumptions":["按内部风格"],"Revisions":0,"Reasons":[],"Started":null,"Seeded":true}"""));
        Assert.Equal(["查资料"], old.Items.Select(i => i.Title));
        Assert.True(old.Seeded);
        Assert.DoesNotContain("assumptions", JsonSerializer.Serialize(old.State()));
        Assert.Null(new TaskPlan().ToSnap());
    }

    [Fact]
    public void 接着做时_中间断着的那段不算进用时()
    {
        // 真事：第 2 步做到一半卡住，一百多分钟后「接着做」，这一步显示用了 100:56，比整条回答的用时 03:55 还长
        var plan = new TaskPlan();
        plan.Seed(["查路线", "查条件", "汇总"], T0);
        plan.Update(System.Text.Json.Nodes.JsonNode.Parse("""[{"title":"查路线","status":"done"},{"title":"查条件","status":"now"},{"title":"汇总","status":"todo"}]""")!.AsArray(), null, T0.AddSeconds(22));
        // 第 2 步做了 60 秒时存的档；之后断了 100 分钟才接上
        var json = JsonSerializer.Serialize(plan.ToSnap(T0.AddSeconds(82)));
        var resumedAt = T0.AddSeconds(82).AddMinutes(100);
        var back = new TaskPlan();
        back.Restore(JsonSerializer.Deserialize<TaskPlan.Snap>(json), resumedAt);
        Assert.Equal(resumedAt.AddSeconds(-60), back.Items[1].Started);      // 正在做的那一步：只算做过的 60 秒
        Assert.Equal(resumedAt.AddSeconds(-82), back.Started);               // 整张计划：只算做过的 82 秒
        Assert.Equal(T0, back.Items[0].Started);                             // 做完的步骤不动
        Assert.Equal(T0.AddSeconds(22), back.Items[0].Ended);
        Assert.Null(back.Items[2].Started);                                  // 没开始的还是没开始
        // 早先存的现场没记做了多久：正在做的那一步从接上的那一刻算起，整张计划的开始时间不动
        var old = new TaskPlan();
        old.Restore(JsonSerializer.Deserialize<TaskPlan.Snap>("""{"Items":[{"Title":"查条件","Status":"now","Note":null,"Started":"2026-12-30T05:16:47+00:00","Ended":null,"Steps":["s9"]}],"Revisions":0,"Reasons":[],"Started":"2026-12-30T05:16:29+00:00","Seeded":true}"""), resumedAt);
        Assert.Equal(resumedAt, old.Items[0].Started);
        Assert.Equal(DateTimeOffset.Parse("2026-12-30T05:16:29+00:00"), old.Started);
    }

    [Fact]
    public void 接着做的那几段_步骤编号加上第几段_不和前一段撞号()
    {
        Assert.Equal("s", HT.Agent.Infrastructure.Services.AssistantService.StepPrefix(0, "s"));     // 头一段照旧
        Assert.Equal("r1s", HT.Agent.Infrastructure.Services.AssistantService.StepPrefix(1, "s"));   // 接着做的那一段
        Assert.Equal("r2f", HT.Agent.Infrastructure.Services.AssistantService.StepPrefix(2, "f"));   // 再接一次、自查后补的那一遍
        // 现场里记着这是第几段；早先存的现场没有这一项，当头一段
        var st = new HT.Agent.Infrastructure.Services.AssistantService.RunState([], new(), new(), [], [], 1, null, 2);
        Assert.Equal(2, JsonSerializer.Deserialize<HT.Agent.Infrastructure.Services.AssistantService.RunState>(JsonSerializer.Serialize(st))!.Segment);
        Assert.Equal(0, JsonSerializer.Deserialize<HT.Agent.Infrastructure.Services.AssistantService.RunState>("""{"Evidence":[],"Keys":{},"DocRefs":{},"Computed":[],"Searches":[],"NextN":1}""")!.Segment);
    }

    [Theory]
    [InlineData("接着做：从中断的地方继续", true)]
    [InlineData("继续", true)]
    [InlineData("（接着做）", true)]
    [InlineData("Continue please", true)]
    [InlineData("压力容器怎么设计", false)]
    [InlineData("我想接着问一下封头", false)]
    public void 只有说接着做才从存下的进度续上(string q, bool expected) => Assert.Equal(expected, TaskFlow.WantsResume(q));

    [Fact]
    public void 续上时告诉助手前面查到的直接用()
    {
        var note = TaskFlow.ResumeNote("接着做");
        Assert.Contains("不要重新查", note);
        Assert.EndsWith("用户说：接着做", note);
    }

    [Fact]
    public void 存下的进度能原样读回_工具调用和结果都在()
    {
        var json = new System.Text.Json.JsonSerializerOptions(System.Text.Json.JsonSerializerDefaults.Web);
        var plan = new TaskPlan();
        plan.Seed(["查标准", "算厚度"], DateTimeOffset.UtcNow);
        var cp = new HT.Agent.Infrastructure.Services.AssistantService.Checkpoint(
            [new("system", "s"), new("user", "q"), new("assistant", "", [new ToolCall("c1", "search_documents", "{\"q\":\"GB/T 150\"}")]), new("tool", "[1] 原文", ToolCallId: "c1")],
            new([], new() { ["k"] = 1 }, new(), [3.29], ["GB/T 150"], 2, plan.ToSnap()));
        var back = System.Text.Json.JsonSerializer.Deserialize<HT.Agent.Infrastructure.Services.AssistantService.Checkpoint>(
            System.Text.Json.JsonSerializer.Serialize(cp, json), json)!;

        Assert.Equal(4, back.Messages.Count);
        Assert.Equal("search_documents", back.Messages[2].ToolCalls![0].Name);
        Assert.Equal("c1", back.Messages[3].ToolCallId);
        Assert.Equal(2, back.Run.NextN);
        var restored = new TaskPlan();
        restored.Restore(back.Run.Plan);
        Assert.Equal(["查标准", "算厚度"], restored.Items.Select(i => i.Title));
    }

    static StepRecord Step(string id, string tool, string status, string? result = null) => new(id, tool, tool, "", result, status, 1);

    [Fact]
    public void 做文件失败后改好重交做成了_自查时不算没做成()
    {
        // 服务器上「鲁西化工」那一问：第一次交 PPT 目录页缺标题被退回（s13），改好重交做出来了（s14）。
        // 原来自查还是被告知「做文件有 1 次没成功」，当成缺口让助手补，同一份 17 页的 PPT 又做了一遍
        Assert.Equal(0, TaskFlow.StillFailed([
            Step("s12", "plan", "done"), Step("s13", "make_ppt", "error", "内容有问题"), Step("s14", "make_ppt", "done", "17 页 · 检查通过"), Step("s15", "plan", "done")]));
        // 代码报错，改了重跑做成了：也不算
        Assert.Equal(0, TaskFlow.StillFailed([Step("s1", "run_python", "error", "出错了"), Step("s2", "run_python", "done", "1 个文件")]));
    }

    [Fact]
    public void 最后还是没做成的_照样报给自查()
    {
        // 失败以后再没做成：算
        Assert.Equal(1, TaskFlow.StillFailed([Step("s1", "make_ppt", "error", "内容有问题"), Step("s2", "search_documents", "done", "找到 6 段")]));
        // 先成了一次、后面又失败：后面那次算
        Assert.Equal(1, TaskFlow.StillFailed([Step("s1", "make_ppt", "done", "12 页"), Step("s2", "make_ppt", "error", "检查没过")]));
        // 代码没做成，PPT 做成了：是两件事，代码那次算
        Assert.Equal(1, TaskFlow.StillFailed([Step("s1", "run_python", "error", "出错了"), Step("s2", "make_ppt", "done", "12 页")]));
        // 后面那次只是「没有再运行」（代码一模一样被拦下）：不是做成了，前面的失败照样算
        Assert.Equal(2, TaskFlow.StillFailed([
            Step("s1", "run_python", "error", "出错了"), Step("s2", "run_python", "error", "出错了"), Step("s3", "run_python", "done", "和刚才的一样，没有再运行")]));
        // 别的工具出错不归这里管
        Assert.Equal(0, TaskFlow.StillFailed([Step("s1", "web_search", "error", "出错了")]));
    }
}
