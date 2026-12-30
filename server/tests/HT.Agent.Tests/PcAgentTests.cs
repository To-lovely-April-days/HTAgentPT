using System.Text.Json;
using HT.Agent.Application.Abstractions;
using HT.Agent.Application.Logic;
using HT.Agent.Domain;
using HT.Agent.Infrastructure.Services;
using Microsoft.Extensions.Logging.Abstractions;
using Xunit;

namespace HT.Agent.Tests;

/// <summary>电脑助手等桌面端回话的那一段：分清「联系不上」和「做得慢」；一长段字分小段打；截屏偶尔一次没成不让整件事停。
/// 这里的「页面」是个替身：收到 need 就照脚本回话，不动真的键鼠。</summary>
public class PcAgentTests
{
    internal static readonly Guid User = Guid.NewGuid();
    private static readonly TimeSpan Short = TimeSpan.FromMilliseconds(150);

    // ---- 桥 ----

    [Fact]
    public async Task 一声收到都没有_算联系不上()
    {
        var bridge = new PcBridge();
        var got = await bridge.ExpectAsync(User, "a", Short, TimeSpan.FromSeconds(30), default);
        Assert.Null(got.Reply);
        Assert.False(got.Seen);
    }

    [Fact]
    public async Task 收到了但迟迟没结果_算做得慢()
    {
        var bridge = new PcBridge();
        var wait = bridge.ExpectAsync(User, "a", TimeSpan.FromSeconds(30), Short, default);
        Assert.True(bridge.MarkSeen(User, "a"));
        var got = await wait;
        Assert.Null(got.Reply);
        Assert.True(got.Seen);
    }

    [Fact]
    public async Task 收到以后在时间内回话_拿到结果()
    {
        var bridge = new PcBridge();
        var wait = bridge.ExpectAsync(User, "a", Short, TimeSpan.FromSeconds(30), default);
        bridge.MarkSeen(User, "a");
        await Task.Delay(300);                      // 过了「收到了」的期限，但已经收到，接着等结果
        Assert.True(bridge.Answer(User, "a", new PcBridge.Reply(true)));
        Assert.True((await wait).Reply!.Ok);
        Assert.False(bridge.Answer(User, "a", new PcBridge.Reply(true)));   // 号已经用掉
    }

    [Fact]
    public async Task 没回收到直接来了结果_也算数()
    {
        var bridge = new PcBridge();
        var wait = bridge.ExpectAsync(User, "a", TimeSpan.FromSeconds(30), TimeSpan.FromSeconds(30), default);
        bridge.Answer(User, "a", new PcBridge.Reply(true, Text: "好"));
        Assert.Equal("好", (await wait).Reply!.Text);
    }

    [Fact]
    public async Task 别人送来的不理()
    {
        var bridge = new PcBridge();
        var wait = bridge.ExpectAsync(User, "a", Short, Short, default);
        Assert.False(bridge.MarkSeen(Guid.NewGuid(), "a"));
        Assert.False(bridge.Answer(Guid.NewGuid(), "a", new PcBridge.Reply(true)));
        Assert.False((await wait).Seen);
    }

    [Fact]
    public async Task 旧页面不回收到_只等一段()
    {
        var bridge = new PcBridge();
        var wait = bridge.ExpectAsync(User, "a", null, TimeSpan.FromSeconds(30), default);
        await Task.Delay(300);
        bridge.Answer(User, "a", new PcBridge.Reply(true));
        Assert.True((await wait).Reply!.Ok);
    }

    // ---- 主循环 ----

    private const string Done = "{\"say\":\"做完了\",\"action\":\"done\",\"text\":\"写好了\"}";

    private static string TypeStep(string text, bool enter = false)
        => JsonSerializer.Serialize(new { say = "写代码", action = "type", text, enter });

    [Fact]
    public async Task 一长段字分小段打_连起来和原文一样_回车只在最后()
    {
        var code = string.Join("\n", Enumerable.Range(1, 40).Select(i => $"    print('第 {i} 行，这一行故意写得长一点，好让整段超过一次能打的字数')"));
        var page = new FakePage();
        var end = await RunAsync(page, [TypeStep(code, enter: true), Done]);

        Assert.True(end.Ok);
        Assert.True(page.Typed.Count > 3);
        Assert.All(page.Typed, t => Assert.True(t.Text.Length <= PcRules.TypeChunk));
        Assert.Equal(code, string.Concat(page.Typed.Select(t => t.Text)));
        Assert.All(page.Typed.SkipLast(1), t => Assert.False(t.Enter));
        Assert.True(page.Typed[^1].Enter);
        Assert.Equal("done", page.Audit!.Value.Why);
    }

    [Fact]
    public async Task 打到一半桌面端做得慢_说的是慢_不是联系不上()
    {
        var page = new FakePage { SilentFromAct = 2 };         // 第 2 段起收到了但不回结果
        var end = await RunAsync(page, [TypeStep(new string('a', 500)), Done]);

        Assert.False(end.Ok);
        Assert.Contains("还没做完", end.Text);
        Assert.DoesNotContain("联系不上", end.Text);
        Assert.Equal("act_slow", page.Audit!.Value.Why);
    }

    [Fact]
    public async Task 桌面端一声不吭_说的是联系不上()
    {
        var page = new FakePage { DeadFromAct = 1 };           // 动手这一步连「收到了」都不回
        var end = await RunAsync(page, [TypeStep("你好"), Done]);

        Assert.False(end.Ok);
        Assert.Contains("联系不上", end.Text);
        Assert.Equal("gone", page.Audit!.Value.Why);
    }

    [Fact]
    public async Task 截屏偶尔一次没成_再截_不停()
    {
        var page = new FakePage { ShotFailures = 2 };
        var end = await RunAsync(page, [Done]);
        Assert.True(end.Ok);
        Assert.Equal(3, page.Shots);
    }

    [Fact]
    public async Task 截屏一直不成_停下并说原因()
    {
        var page = new FakePage { ShotFailures = 99 };
        var end = await RunAsync(page, [Done]);
        Assert.False(end.Ok);
        Assert.Contains("截不到这台电脑的屏幕：系统不让截", end.Text);
        Assert.Equal(PcRules.ShotTries, page.Shots);
    }

    [Fact]
    public async Task 一步没做成_告诉模型_接着做()
    {
        var page = new FakePage { FailAct = 1 };
        var vision = new ScriptedVision([TypeStep("你好"), Done]);
        var end = await RunAsync(page, vision);
        Assert.True(end.Ok);
        Assert.Contains("没做成", vision.Prompts[1]);          // 第二轮交给模型的话里带着上一步没成
    }

    [Fact]
    public async Task 旧页面不回收到_照样做得完()
    {
        var page = new FakePage { Acks = false };
        var end = await RunAsync(page, [TypeStep("你好"), Done]);
        Assert.True(end.Ok);
    }

    // ---- 什么时候停：没做完就接着做，卡住了才停，步数只是兜底 ----

    /// <summary>一串各不相同的点击（挨着的两步不在同一处，不算原地打转）。</summary>
    private static IEnumerable<string> Clicks(int count)
        => Enumerable.Range(1, count).Select(i => JsonSerializer.Serialize(new { say = $"点第 {i} 处", action = "click", x = i * 137 % 1000, y = i * 61 % 1000 }));

    [Fact]
    public async Task 过了三十步没做完_接着做到做完()
    {
        var page = new FakePage();
        var end = await RunAsync(page, [.. Clicks(80), Done]);
        Assert.True(end.Ok);
        Assert.Equal(80, end.Steps);
        Assert.Equal(200, PcRules.DefaultMaxSteps);
    }

    [Fact]
    public async Task 连着五步都没做成_停下()
    {
        var page = new FakePage { FailWhen = _ => true };
        var end = await RunAsync(page, [.. Clicks(80), Done]);
        Assert.False(end.Ok);
        Assert.Contains("连着 5 步都没做成", end.Text);
        Assert.Equal(5, page.Acts);
        Assert.Equal("stalled", page.Audit!.Value.Why);
    }

    [Fact]
    public async Task 中间做成一步_没做成的重新数()
    {
        var page = new FakePage { FailWhen = n => n % 5 != 0 };     // 每五步里前四步没成、第五步成了
        var end = await RunAsync(page, [.. Clicks(20), Done]);
        Assert.True(end.Ok);
        Assert.Equal(4, end.Steps);
    }

    [Fact]
    public async Task 同一步原地打转_照旧三次就停()
    {
        var same = JsonSerializer.Serialize(new { say = "点「保存」按钮", action = "click", x = 500, y = 500 });
        var end = await RunAsync(new FakePage(), [same, same, same, same, Done]);
        Assert.False(end.Ok);
        Assert.Contains("连着做了 3 次", end.Text);
    }

    [Fact]
    public async Task 一直做不完_到兜底的步数停下()
    {
        var page = new FakePage();
        var end = await RunAsync(page, new ScriptedVision([.. Clicks(80)]), maxSteps: 12);
        Assert.False(end.Ok);
        Assert.Contains("已经连着做了 12 步还没做完", end.Text);
        Assert.Equal("max_steps", page.Audit!.Value.Why);
    }

    [Fact]
    public async Task 两个动作来回做_先提醒换办法_四遍还这样就停()
    {
        var open = JsonSerializer.Serialize(new { say = "点「确定」打开 HTML 文件", action = "click", x = 400, y = 600 });
        var close = JsonSerializer.Serialize(new { say = "点「确定」关闭报错", action = "click", x = 520, y = 540 });
        var page = new FakePage();
        var vision = new ScriptedVision([.. Enumerable.Range(0, 20).Select(i => i % 2 == 0 ? open : close)]);
        var end = await RunAsync(page, vision);

        Assert.False(end.Ok);
        Assert.Contains("来回做了 4 遍都没有进展", end.Text);
        Assert.Contains("点「确定」打开 HTML 文件", end.Text);
        Assert.Equal(7, page.Acts);                                  // 第 8 步没有再做
        Assert.Equal("back_forth", page.Audit!.Value.Why);
        Assert.DoesNotContain("来回重复", vision.Prompts[3]);        // 来回两遍之前不提醒
        Assert.Contains("这两步在来回重复", vision.Prompts[4]);      // 来回满两遍，下一轮交给模型的话里有提醒
    }

    // ---- 同意以后：重新看一眼屏幕再做，不再问第二遍 ----

    private static string Step(string say, string action, object? extra = null)
    {
        var o = JsonSerializer.SerializeToNode(extra ?? new { })!.AsObject();
        o["say"] = say; o["action"] = action;
        return o.ToJsonString();
    }

    [Fact]
    public async Task 同意以后_先重新看屏幕_再出这一步时直接做_不问第二遍()
    {
        var send = Step("点「发送」按钮", "click", new { x = 800, y = 900 });
        var page = new FakePage();
        var vision = new ScriptedVision([send, send, Done]);
        var end = await RunAsync(page, vision);

        Assert.True(end.Ok);
        Assert.Equal(new[] { "点「发送」按钮" }, page.Confirms);     // 只问了一遍
        Assert.Equal(1, page.Acts);                                 // 只点了一次：同意那一下没有照旧图去点
        Assert.Equal(3, page.Shots);                                // 同意以后又截了一张才做
        Assert.Contains("用户同意了，但还没有做", vision.Prompts[1]);
        Assert.Contains("先点一下要操作的地方", vision.Prompts[1]);
    }

    [Fact]
    public async Task 同意以后换个说法的同一件事_也不再问_中间可以先点一下()
    {
        var page = new FakePage();
        var end = await RunAsync(page, [
            Step("按回车发送消息", "key", new { keys = "enter" }),             // 问 → 同意 → 不做，重新看屏幕
            Step("点一下聊天输入框", "click", new { x = 500, y = 800 }),       // 先把焦点点回去
            Step("点「发送」按钮", "click", new { x = 900, y = 850 }),         // 还是发送：不再问
            Done]);
        Assert.True(end.Ok);
        Assert.Single(page.Confirms);
        Assert.Equal(2, page.Acts);
    }

    [Fact]
    public async Task 同意的是发送_接下来要删除_重新问()
    {
        var page = new FakePage();
        var end = await RunAsync(page, [
            Step("点「发送」按钮", "click", new { x = 800, y = 900 }),
            Step("点「删除」", "click", new { x = 300, y = 300 }),
            Step("点「删除」", "click", new { x = 300, y = 300 }),
            Done]);
        Assert.True(end.Ok);
        Assert.Equal(new[] { "点「发送」按钮", "点「删除」" }, page.Confirms);
    }

    [Fact]
    public async Task 同意只管接下来几步_隔久了要重新问()
    {
        var send = Step("点「发送」按钮", "click", new { x = 800, y = 900 });
        var page = new FakePage();
        var end = await RunAsync(page, [send, .. Clicks(PcRules.ApprovalSteps), send, send, Done]);
        Assert.True(end.Ok);
        Assert.Equal(2, page.Confirms.Count);
    }

    [Fact]
    public async Task 不同意_照旧不做()
    {
        var page = new FakePage { Agree = false };
        var end = await RunAsync(page, [Step("点「发送」按钮", "click", new { x = 800, y = 900 }), Done]);
        Assert.True(end.Ok);
        Assert.Equal(0, page.Acts);
    }

    // ---- 记性：前一件事说了什么、做到哪、为什么停，下一句话要带上 ----

    [Fact]
    public async Task 下一句话带着前一件事_说了什么_做了什么_结果怎样()
    {
        var memory = new PcMemory();
        var first = new ScriptedVision([.. Clicks(3), "{\"action\":\"done\",\"text\":\"写好了，存在 D:\\\\MaxChemic\\\\a.html\"}"]);
        Assert.True((await RunAsync(new FakePage(), first, memory: memory, task: "在 VS Code 里写一个 HTML")).Ok);
        Assert.DoesNotContain("用户现在说：", first.Prompts[0]);     // 第一件事前面什么都没有（规矩里提到「之前做过的事」不算）
        Assert.Contains("用户要做的事：在 VS Code 里写一个 HTML", first.Prompts[0]);

        var second = new ScriptedVision([Done]);
        await RunAsync(new FakePage(), second, memory: memory, task: "继续");
        var prompt = second.Prompts[0];
        Assert.Contains("之前做过的事（同一个用户刚才让你做的", prompt);
        Assert.Contains("用户说：在 VS Code 里写一个 HTML", prompt);
        Assert.Contains("点第 3 处", prompt);
        Assert.Contains("结果：写好了，存在 D:\\MaxChemic\\a.html", prompt);
        Assert.Contains("用户现在说：继续", prompt);

        var third = new ScriptedVision([Done]);                      // 第三句话：前两件都带着，从早到晚
        await RunAsync(new FakePage(), third, memory: memory, task: "就行");
        Assert.True(third.Prompts[0].IndexOf("【1】用户说：在 VS Code 里写一个 HTML", StringComparison.Ordinal)
            < third.Prompts[0].IndexOf("【2】用户说：继续", StringComparison.Ordinal));
    }

    [Fact]
    public async Task 被用户停下的那件事_也记着_并说明是停在哪()
    {
        var memory = new PcMemory();
        await RunAsync(new FakePage { MoveAt = 3 }, new ScriptedVision([.. Clicks(10)]), memory: memory, task: "把文件发给郭鹏飞");
        var next = new ScriptedVision([Done]);
        await RunAsync(new FakePage(), next, memory: memory, task: "文件夹少了一层");
        Assert.Contains("用户说：把文件发给郭鹏飞", next.Prompts[0]);
        Assert.Contains("结果：你动了鼠标，我先停下了", next.Prompts[0]);
        Assert.Contains("点第 2 处", next.Prompts[0]);
    }

    [Fact]
    public void 记性_只记自己的_只留最近四件_两小时以前的不带()
    {
        var now = DateTimeOffset.UtcNow;
        var memory = new PcMemory { Now = () => now };
        var other = Guid.NewGuid();
        for (var i = 1; i <= 6; i++) memory.Remember(User, new PcRules.Past($"第 {i} 件", [], "做完了", 0));
        Assert.Equal(new[] { "第 3 件", "第 4 件", "第 5 件", "第 6 件" }, memory.Recall(User).Select(p => p.Task));
        Assert.Empty(memory.Recall(other));

        now += TimeSpan.FromHours(1.5);
        memory.Remember(User, new PcRules.Past("后来的一件", [], "做完了", 0));
        now += TimeSpan.FromHours(1);
        Assert.Equal(new[] { "后来的一件" }, memory.Recall(User).Select(p => p.Task));
        now += TimeSpan.FromHours(3);
        Assert.Empty(memory.Recall(User));
    }

    private sealed record End(bool Ok, string Text, int Steps);

    private static Task<End> RunAsync(FakePage page, string[] replies) => RunAsync(page, new ScriptedVision(replies));

    private static async Task<End> RunAsync(FakePage page, ScriptedVision vision, int? maxSteps = null, PcMemory? memory = null, string task = "写一段代码")
    {
        var bridge = new PcBridge();
        page.Bridge = bridge;
        var agent = new PcAgentService(vision, bridge, memory ?? new PcMemory(), new FakeUser(), page, new NoConfig(maxSteps), NullLogger<PcAgentService>.Instance)
        {
            SeenWithin = TimeSpan.FromMilliseconds(300), ShotWithin = TimeSpan.FromMilliseconds(300), ActWithin = TimeSpan.FromMilliseconds(300),
            Pause = (_, _) => Task.CompletedTask,
        };
        End? end = null;
        await agent.RunAsync(task, page.Acks, ev =>
        {
            var p = JsonSerializer.SerializeToElement(ev.Payload);
            if (ev.Kind == "need") page.OnNeed(p);
            if (ev.Kind == "end") end = new End(p.GetProperty("ok").GetBoolean(), p.GetProperty("text").GetString() ?? "", p.GetProperty("steps").GetInt32());
            return Task.CompletedTask;
        }, default);
        Assert.NotNull(end);
        return end!;
    }

    /// <summary>页面的替身：收到要做的事就回话。也兼着收审计，看最后记了什么。</summary>
    private sealed class FakePage : IAuditWriter
    {
        public PcBridge Bridge = null!;
        public bool Acks = true;
        public int ShotFailures;                 // 头几次截屏回「没成」
        public int SilentFromAct;                // 第几次动手起：收到了，但不回结果
        public int DeadFromAct;                  // 第几次动手起：连「收到了」都不回
        public int FailAct;                      // 第几次动手回「没做成」
        public Func<int, bool>? FailWhen;        // 第 n 次动手回不回「没做成」
        public int MoveAt;                       // 第几次动手时回「用户动了鼠标」
        public bool Agree = true;                // 问同不同意时点的是同意
        public readonly List<string> Confirms = [];   // 问过用户同不同意的那几步
        public int Shots, Acts;
        public readonly List<(string Text, bool Enter)> Typed = [];
        public (string Why, string Outcome)? Audit;

        public void OnNeed(JsonElement p)
        {
            var id = p.GetProperty("id").GetString()!;
            var op = p.GetProperty("op").GetString();
            if (op == "shot")
            {
                if (Acks) Bridge.MarkSeen(User, id);
                Bridge.Answer(User, id, ++Shots <= ShotFailures ? new PcBridge.Reply(false, "系统不让截") : new PcBridge.Reply(true, Image: [1, 2, 3]));
                return;
            }
            if (op == "confirm")
            {
                Confirms.Add(p.GetProperty("text").GetString() ?? "");
                if (Acks) Bridge.MarkSeen(User, id);
                Bridge.Answer(User, id, new PcBridge.Reply(Agree));
                return;
            }
            var n = ++Acts;
            if (DeadFromAct > 0 && n >= DeadFromAct) return;
            if (Acks) Bridge.MarkSeen(User, id);
            if (SilentFromAct > 0 && n >= SilentFromAct) return;
            if (n == MoveAt) { Bridge.Answer(User, id, new PcBridge.Reply(false, Moved: true)); return; }
            if (n == FailAct || FailWhen?.Invoke(n) == true) { Bridge.Answer(User, id, new PcBridge.Reply(false, "窗口不让输入")); return; }
            Typed.Add((p.GetProperty("text").GetString() ?? "", p.GetProperty("enter").GetBoolean()));
            Bridge.Answer(User, id, new PcBridge.Reply(true));
        }

        public Task WriteAsync(AuditEntry entry, CancellationToken ct = default)
        {
            var d = JsonSerializer.SerializeToElement(entry.Detail);
            Audit = (d.GetProperty("why").GetString() ?? "", d.GetProperty("outcome").GetString() ?? "");
            return Task.CompletedTask;
        }
    }

    internal sealed class ScriptedVision(string[] replies) : IVisionClient
    {
        public readonly List<string> Prompts = [];
        public Task<string> DescribeAsync(byte[] image, string contentType, string instruction, CancellationToken ct = default)
        {
            Prompts.Add(instruction);
            return Task.FromResult(replies[Math.Min(Prompts.Count - 1, replies.Length - 1)]);
        }
    }

    internal sealed class FakeUser : ICurrentUser
    {
        public Guid UserId => User;
        public string Username => "测试";
        public string RoleCode => "staff";
        public Guid CompanyId => Guid.Empty;
        public Guid SessionId => Guid.Empty;
        public IReadOnlySet<Classification> Classifications { get; } = new HashSet<Classification>();
        public IReadOnlySet<string> Permissions { get; } = new HashSet<string>();
        public string? CustomerNo => null;
        public string? Ip => null;
        public string? TerminalId => null;
        public bool IsAuthenticated => true;
    }

    internal sealed class NoConfig(int? maxSteps = null) : IRuntimeConfig
    {
        public Task<string?> GetAsync(string key, CancellationToken ct = default) => Task.FromResult<string?>(null);
        public Task<int> GetIntAsync(string key, int fallback, CancellationToken ct = default)
            => Task.FromResult(key == ConfigKeys.PcMaxSteps && maxSteps is { } m ? m : fallback);
        public Task<double> GetDoubleAsync(string key, double fallback, CancellationToken ct = default) => Task.FromResult(fallback);
        public Task<string> GetStringAsync(string key, string fallback, CancellationToken ct = default) => Task.FromResult(fallback);
        public Task SetAsync(string key, string value, Guid? updatedBy, CancellationToken ct = default) => Task.CompletedTask;
        public Task<IReadOnlyDictionary<string, string>> GetAllAsync(CancellationToken ct = default)
            => Task.FromResult<IReadOnlyDictionary<string, string>>(new Dictionary<string, string>());
    }
}
