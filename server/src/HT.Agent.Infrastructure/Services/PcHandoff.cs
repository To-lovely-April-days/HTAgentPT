using System.Text.Json;
using HT.Agent.Application.Abstractions;
using HT.Agent.Application.Logic;

namespace HT.Agent.Infrastructure.Services;

/// <summary>问答助手把「要在这台电脑上办的那几步」交给电脑助手去做（2026-12-30 用户提的：在桌面端的普通对话里说「通过微信发给某某」，
/// 助手应该知道自己就在这台电脑上、能去操作，而不是回一句「平台没有微信工具」）。
/// 顺序：先在对话里问用户允不允许（一次回答里同意过就不再问）→ 页面把要用的文件存到这台电脑的「下载」文件夹、把主窗口收成小窗口
/// → 电脑助手照常一步一步做（PcAgentService，发送、删除这类照旧每次再问）→ 做完页面把窗口还原，结果交回问答助手接着写回答。
/// 随问答的那条流发出去的事件：pc_allow（问允不允许）、pc_start（开始：存文件、收窗口）、pc_need / pc_step（电脑助手的每一步）、pc_end（结束：还原窗口）。
/// 页面的回话走 /api/pc/reply，和电脑助手是同一座桥。用户在小窗口里喊停只停这一段（/api/pc/stop），回答接着写完。</summary>
public sealed class PcHandoff(PcAgentService agent, PcBridge bridge, ICurrentUser me)
{
    /// <summary>等页面多久（测试里调短）。SeenWithin：多久要听到「收到了」；AllowWithin：等用户点允许；StartWithin：等页面存好文件、收好窗口。</summary>
    public TimeSpan SeenWithin { get; init; } = TimeSpan.FromSeconds(PcRules.SeenSeconds);
    public TimeSpan AllowWithin { get; init; } = TimeSpan.FromMinutes(5);
    public TimeSpan StartWithin { get; init; } = TimeSpan.FromSeconds(90);

    /// <summary>要先存到这台电脑上的文件：Url 是助手做的文件的下载地址，Text 是助手直接写的文本（HTML、txt 这类），两个给一个。</summary>
    public record LocalFile(string Name, string? Url, string? Text);

    /// <summary>Asked：这次有没有问过用户（问了才算数）。Allowed：用户同意了。ForModel：交回问答助手的话。Short：步骤上显示的一句。</summary>
    public record Result(bool Ok, bool Allowed, string ForModel, string Short);

    public Task<bool> AvailableAsync(CancellationToken ct) => agent.EnabledAsync(ct);

    public async Task<Result> RunAsync(string task, IReadOnlyList<LocalFile> files, bool alreadyAllowed, Func<QaEvent, Task> emit, CancellationToken ct)
    {
        const string gone = "这台电脑上的 RTQEN 桌面端联系不上（窗口可能被关了，或者网络断了），电脑上的这一步没有做。";
        var names = files.Select(f => f.Name).ToList();

        // 1. 先问用户允不允许
        if (!alreadyAllowed)
        {
            var id = Guid.NewGuid().ToString("N");
            var wait = bridge.ExpectAsync(me.UserId, id, SeenWithin, AllowWithin, ct);
            await emit(new QaEvent("pc_allow", new { id, text = PcRules.Clip(task, 400), files = names }));
            var got = await wait;
            if (got.Reply is null)
                return new Result(false, false, got.Seen ? "等了 5 分钟，用户没有回答允不允许操作这台电脑，这一步没有做。在回答里告诉用户：要做的话再说一声。" : gone, got.Seen ? "没等到回答" : "联系不上");
            if (!got.Reply.Ok)
                return new Result(false, false, "用户没有允许操作这台电脑，这一步没有做。不要再试；在回答里把这一步怎么做告诉用户，请他自己做。", "用户没允许");
        }

        // 2. 页面把文件存到这台电脑上、把主窗口收成小窗口
        var startId = Guid.NewGuid().ToString("N");
        var starting = bridge.ExpectAsync(me.UserId, startId, SeenWithin, StartWithin, ct);
        await emit(new QaEvent("pc_start", new { id = startId, task = PcRules.Clip(task, 400), files = files.Select(f => new { name = f.Name, url = f.Url, text = f.Text }).ToList() }));
        var started = await starting;
        if (started.Reply is null)
        {
            await EndAsync(false, "没有开始");
            return new Result(false, true, started.Seen ? "这台电脑没准备好（文件没存下来，或者窗口没收起来），电脑上的这一步没有做。" : gone, "没开始");
        }
        if (!started.Reply.Ok)
        {
            await EndAsync(false, "没有开始");
            return new Result(false, true, $"电脑上的这一步没有开始：{PcRules.Clip(started.Reply.Error ?? "这台电脑没准备好", 200)}", "没开始");
        }

        // 3. 电脑助手一步一步做。用户在小窗口里喊停只停这一段
        var ok = false;
        var text = "";
        var steps = new List<string>();
        var stop = bridge.BeginRun(me.UserId, ct);
        try
        {
            await agent.RunAsync(PcRules.HandoffTask(task, names), acks: true, async ev =>
            {
                switch (ev.Kind)
                {
                    case "need": await emit(new QaEvent("pc_need", ev.Payload)); break;
                    case "step":
                        await emit(new QaEvent("pc_step", ev.Payload));
                        var s = JsonSerializer.SerializeToElement(ev.Payload);
                        if (s.TryGetProperty("state", out var st) && st.GetString() is "done" or "failed" or "skipped")
                            steps.Add((s.TryGetProperty("say", out var say) ? say.GetString() ?? "" : "") + (st.GetString() switch { "failed" => "（没做成）", "skipped" => "（没有做）", _ => "" }));
                        break;
                    case "end":
                        var e = JsonSerializer.SerializeToElement(ev.Payload);
                        ok = e.TryGetProperty("ok", out var o) && o.GetBoolean();
                        text = e.TryGetProperty("text", out var t) ? t.GetString() ?? "" : "";
                        break;
                }
            }, stop.Token);
        }
        catch (OperationCanceledException) when (!ct.IsCancellationRequested)
        {
            ok = false;
            text = "用户让停下了。";
        }
        finally { bridge.EndRun(me.UserId, stop); }
        if (text.Length == 0) text = ok ? "做完了。" : "没做完。";
        await EndAsync(ok, text);
        return new Result(ok, true, PcRules.HandoffOutcome(ok, text, steps), ok ? "做完了" : "没做完");

        async Task EndAsync(bool good, string say)
        {
            try { await emit(new QaEvent("pc_end", new { ok = good, text = say })); }
            catch (OperationCanceledException) { }
        }
    }
}
