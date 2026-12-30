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
    private static readonly Guid User = Guid.NewGuid();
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

    private sealed record End(bool Ok, string Text, int Steps);

    private static Task<End> RunAsync(FakePage page, string[] replies) => RunAsync(page, new ScriptedVision(replies));

    private static async Task<End> RunAsync(FakePage page, ScriptedVision vision, int? maxSteps = null)
    {
        var bridge = new PcBridge();
        page.Bridge = bridge;
        var agent = new PcAgentService(vision, bridge, new FakeUser(), page, new NoConfig(maxSteps), NullLogger<PcAgentService>.Instance)
        {
            SeenWithin = TimeSpan.FromMilliseconds(300), ShotWithin = TimeSpan.FromMilliseconds(300), ActWithin = TimeSpan.FromMilliseconds(300),
            Pause = (_, _) => Task.CompletedTask,
        };
        End? end = null;
        await agent.RunAsync("写一段代码", page.Acks, ev =>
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
            var n = ++Acts;
            if (DeadFromAct > 0 && n >= DeadFromAct) return;
            if (Acks) Bridge.MarkSeen(User, id);
            if (SilentFromAct > 0 && n >= SilentFromAct) return;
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

    private sealed class ScriptedVision(string[] replies) : IVisionClient
    {
        public readonly List<string> Prompts = [];
        public Task<string> DescribeAsync(byte[] image, string contentType, string instruction, CancellationToken ct = default)
        {
            Prompts.Add(instruction);
            return Task.FromResult(replies[Math.Min(Prompts.Count - 1, replies.Length - 1)]);
        }
    }

    private sealed class FakeUser : ICurrentUser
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

    private sealed class NoConfig(int? maxSteps = null) : IRuntimeConfig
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
