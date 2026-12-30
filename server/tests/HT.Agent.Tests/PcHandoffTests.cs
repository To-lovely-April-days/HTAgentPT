using System.Text.Json;
using HT.Agent.Application.Abstractions;
using HT.Agent.Application.Logic;
using HT.Agent.Infrastructure.Services;
using Microsoft.Extensions.Logging.Abstractions;
using Xunit;

namespace HT.Agent.Tests;

/// <summary>问答助手把「要在这台电脑上办的那几步」交给电脑助手：先问允不允许、存文件收窗口、一步一步做、做完还原、结果交回。
/// 「页面」是替身：收到事件照脚本回话。</summary>
public class PcHandoffTests
{
    private static readonly Guid User = PcAgentTests.User;
    private const string Click = "{\"say\":\"点微信里的「郭鹏飞」\",\"action\":\"click\",\"x\":300,\"y\":400}";
    private const string Click2 = "{\"say\":\"把文件拖进聊天框\",\"action\":\"click\",\"x\":600,\"y\":700}";
    private const string Done = "{\"say\":\"做完了\",\"action\":\"done\",\"text\":\"文件已经发给郭鹏飞\"}";

    [Fact]
    public async Task 用户允许_存文件收窗口_做完还原_结果交回()
    {
        var page = new Page();
        var vision = new PcAgentTests.ScriptedVision([Click, Click2, Done]);
        var r = await RunAsync(page, vision, files: [new PcHandoff.LocalFile("骑车.html", null, "<html></html>")]);

        Assert.True(r.Ok);
        Assert.True(r.Allowed);
        Assert.Equal(new[] { "pc_allow", "pc_start" }, page.Kinds.Take(2));
        Assert.Equal("pc_end", page.Kinds[^1]);
        Assert.Contains("pc_need", page.Kinds);
        Assert.Contains("pc_step", page.Kinds);
        Assert.Equal(new[] { "骑车.html" }, page.Saved);
        Assert.Contains("电脑上的操作做完了：文件已经发给郭鹏飞", r.ForModel);
        Assert.Contains("点微信里的「郭鹏飞」；把文件拖进聊天框", r.ForModel);
        Assert.Contains("「下载」文件夹里：骑车.html", vision.Prompts[0]);        // 电脑助手知道文件存在哪
        Assert.DoesNotContain(page.Kinds, k => k is "need" or "step" or "end");   // 电脑助手自己的事件名不直接漏进问答的流里
    }

    [Fact]
    public async Task 用户不允许_什么都不动()
    {
        var page = new Page { Allow = false };
        var r = await RunAsync(page, new PcAgentTests.ScriptedVision([Done]));
        Assert.False(r.Ok);
        Assert.False(r.Allowed);
        Assert.Equal(new[] { "pc_allow" }, page.Kinds);
        Assert.Contains("用户没有允许", r.ForModel);
        Assert.Equal(0, page.Shots);
    }

    [Fact]
    public async Task 这次回答里同意过_不再问()
    {
        var page = new Page();
        var r = await RunAsync(page, new PcAgentTests.ScriptedVision([Done]), alreadyAllowed: true);
        Assert.True(r.Ok);
        Assert.DoesNotContain("pc_allow", page.Kinds);
        Assert.Equal("pc_start", page.Kinds[0]);
    }

    [Fact]
    public async Task 允许提示没人理_说联系不上_不动电脑()
    {
        var page = new Page { Dead = true };
        var r = await RunAsync(page, new PcAgentTests.ScriptedVision([Done]));
        Assert.False(r.Ok);
        Assert.False(r.Allowed);
        Assert.Contains("联系不上", r.ForModel);
        Assert.Equal(new[] { "pc_allow" }, page.Kinds);
    }

    [Fact]
    public async Task 文件没存下来_不开始_窗口还原()
    {
        var page = new Page { SaveFails = true };
        var r = await RunAsync(page, new PcAgentTests.ScriptedVision([Done]), files: [new PcHandoff.LocalFile("a.xlsx", "/api/chat/made-files/1", null)]);
        Assert.False(r.Ok);
        Assert.True(r.Allowed);                                   // 允许是给了的，下次不用再问
        Assert.Contains("文件没能存到这台电脑上", r.ForModel);
        Assert.Equal(new[] { "pc_allow", "pc_start", "pc_end" }, page.Kinds);
        Assert.Equal(0, page.Shots);
    }

    [Fact]
    public async Task 中途喊停_只停这一段_照实交回()
    {
        var page = new Page { StopAtAct = 2 };
        var r = await RunAsync(page, new PcAgentTests.ScriptedVision([Click, Click2, Click, Done]));
        Assert.False(r.Ok);
        Assert.Contains("电脑上的操作没有做完：用户让停下了", r.ForModel);
        Assert.Contains("点微信里的「郭鹏飞」", r.ForModel);       // 停之前做成的那一步还在
        Assert.Contains("不要说成做完了", r.ForModel);
        Assert.Equal("pc_end", page.Kinds[^1]);
        Assert.False(page.Bridge.Stop(User));                     // 这一段已经结束，再喊停没有东西可停
    }

    [Fact]
    public void 交回的话_没做完要照实说_步骤多了只列最后的()
    {
        var steps = Enumerable.Range(1, 40).Select(i => $"第{i}步").ToList();
        var text = PcRules.HandoffOutcome(false, "「点确定」连着做了 3 次都没有变化，我先停下。", steps);
        Assert.StartsWith("电脑上的操作没有做完：", text);
        Assert.Contains("共 40 步，只列最后 30 步", text);
        Assert.DoesNotContain("第10步；", text);
        Assert.Contains("第40步", text);
        Assert.Contains("不要说成做完了", text);
        Assert.Contains("告诉用户做成了什么", PcRules.HandoffOutcome(true, "发好了", []));
        Assert.Equal("打开记事本", PcRules.HandoffTask(" 打开记事本 ", []));
    }

    [Fact]
    public void 认得出把服务器上的工作区当成了这台电脑()
    {
        // 用户贴的那一次：文件只写在服务器的 out/ 里，就让电脑助手去这台电脑上找
        Assert.Equal(new[] { "醍醐在洱海旁边开跑车.html" },
            PcRules.WorkspaceFilesIn("请把工作区输出目录里刚生成的文件 out/醍醐在洱海旁边开跑车.html 复制到桌面，再用浏览器打开"));
        Assert.Equal(new[] { "a.html", "报价单.xlsx" }, PcRules.WorkspaceFilesIn("把out/a.html和 out\\报价单.xlsx 发给他，out/a.html 再打开看一眼"));
        Assert.Empty(PcRules.WorkspaceFilesIn("把桌面上的 报价单.xlsx 通过微信发给郭鹏飞"));       // 用户自己电脑上的文件不算
        Assert.Empty(PcRules.WorkspaceFilesIn("打开 layout/index.html"));                          // 别的文件夹名字里带 out 不算

        Assert.Equal("醍醐.html", PcRules.BareFileName(" out/醍醐.html "));
        Assert.Equal("报价单.xlsx", PcRules.BareFileName("《报价单.xlsx》"));
        Assert.Equal("a.html", PcRules.BareFileName("out\\a.html"));

        var task = PcRules.HandoffTask("把 out/醍醐.html 用浏览器打开", ["醍醐.html"]);
        Assert.Contains("「下载」文件夹里：醍醐.html", task);
        Assert.Contains("这台电脑上没有 out 这个文件夹", task);
    }

    private static async Task<PcHandoff.Result> RunAsync(Page page, PcAgentTests.ScriptedVision vision,
        IReadOnlyList<PcHandoff.LocalFile>? files = null, bool alreadyAllowed = false)
    {
        var bridge = page.Bridge;
        var fast = TimeSpan.FromMilliseconds(400);
        var agent = new PcAgentService(vision, bridge, new PcMemory(), new PcAgentTests.FakeUser(), new NoAudit(), new PcAgentTests.NoConfig(), NullLogger<PcAgentService>.Instance)
        {
            SeenWithin = fast, ShotWithin = fast, ActWithin = fast, Pause = (_, _) => Task.CompletedTask,
        };
        var handoff = new PcHandoff(agent, bridge, new PcAgentTests.FakeUser()) { SeenWithin = fast, AllowWithin = fast, StartWithin = fast };
        return await handoff.RunAsync("把做好的页面通过微信发给郭鹏飞", files ?? [], alreadyAllowed, ev => { page.On(ev); return Task.CompletedTask; }, default);
    }

    /// <summary>页面的替身。</summary>
    private sealed class Page
    {
        public readonly PcBridge Bridge = new();
        public bool Allow = true;          // 「允许吗」点的是允许
        public bool Dead;                  // 页面什么都不回
        public bool SaveFails;             // 文件存不下来
        public int StopAtAct;              // 第几次动手时用户喊停
        public int Shots, Acts;
        public readonly List<string> Kinds = [];
        public readonly List<string> Saved = [];

        public void On(QaEvent ev)
        {
            Kinds.Add(ev.Kind);
            if (Dead || ev.Kind is "pc_step" or "pc_end") return;
            var p = JsonSerializer.SerializeToElement(ev.Payload);
            var id = p.GetProperty("id").GetString()!;
            Bridge.MarkSeen(User, id);
            switch (ev.Kind)
            {
                case "pc_allow": Bridge.Answer(User, id, new PcBridge.Reply(Allow)); break;
                case "pc_start":
                    if (SaveFails) { Bridge.Answer(User, id, new PcBridge.Reply(false, "文件没能存到这台电脑上")); break; }
                    Saved.AddRange(p.GetProperty("files").EnumerateArray().Select(f => f.GetProperty("name").GetString()!));
                    Bridge.Answer(User, id, new PcBridge.Reply(true));
                    break;
                case "pc_need":
                    if (p.GetProperty("op").GetString() == "shot") { Shots++; Bridge.Answer(User, id, new PcBridge.Reply(true, Image: [1, 2, 3])); break; }
                    if (++Acts == StopAtAct) { Bridge.Stop(User); break; }
                    Bridge.Answer(User, id, new PcBridge.Reply(true));
                    break;
            }
        }
    }

    private sealed class NoAudit : IAuditWriter
    {
        public Task WriteAsync(AuditEntry entry, CancellationToken ct = default) => Task.CompletedTask;
    }
}
