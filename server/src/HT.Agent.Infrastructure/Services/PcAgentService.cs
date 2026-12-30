using HT.Agent.Application.Abstractions;
using HT.Agent.Application.Logic;
using HT.Agent.Domain;
using Microsoft.Extensions.Logging;

namespace HT.Agent.Infrastructure.Services;

/// <summary>「电脑助手」：用户在桌面端的小窗口里说一件事，这里一步一步替他在那台电脑上做。
/// 每一步：让桌面端截屏 → 模型看着截图决定下一步（PcRules）→ 桌面端照做 → 再截屏。
/// 发送、删除、提交这类先问用户；密码不代填；用户自己动了鼠标就停。
/// 什么时候停：事情没做完就接着做，不数步数；卡住了才停——同一步原地打转、两个动作来回做、连着几步都没做成。步数上限只是兜底（默认 200）。
/// 记性：这个人前几件事说了什么、做到哪、为什么停，下一句话进来时带给模型（PcMemory），「继续」「就行」这种话才听得懂。
/// 截屏只在这一步里用，不存。这条线和问答的助手是分开的：不查资料、不记进对话，只管操作。
/// 等桌面端回话分两段（PcBridge）：一声「收到了」都没有是那台电脑联系不上了，收到了迟迟没结果是那一步做得慢，两种情况说两句不同的话。
/// 一长段字切成小段交给桌面端打（PcRules.TypeChunks），不让一步拖过等的时间。</summary>
public sealed class PcAgentService(IVisionClient vision, PcBridge bridge, PcMemory memory, ICurrentUser me, IAuditWriter audit, IRuntimeConfig config, ILogger<PcAgentService> logger)
{
    /// <summary>等那台电脑多久（平时用 PcRules 里定的；测试里调短）。SeenWithin：多久要听到「收到了」；ShotWithin、ActWithin：收到之后截屏、动手最多等多久。</summary>
    public TimeSpan SeenWithin { get; init; } = TimeSpan.FromSeconds(PcRules.SeenSeconds);
    public TimeSpan ShotWithin { get; init; } = TimeSpan.FromSeconds(PcRules.ShotSeconds);
    public TimeSpan ActWithin { get; init; } = TimeSpan.FromSeconds(PcRules.ActSeconds);
    /// <summary>步和步之间歇一下（等界面反应过来）。测试里换成不歇。</summary>
    public Func<int, CancellationToken, Task> Pause { get; init; } = (ms, ct) => Task.Delay(ms, ct);

    /// <summary>后台有没有开（pc.enabled，默认开）。</summary>
    public async Task<bool> EnabledAsync(CancellationToken ct)
        => !(await config.GetStringAsync(ConfigKeys.PcEnabled, "on", ct)).Trim().Equals("off", StringComparison.OrdinalIgnoreCase);

    /// <summary>做一件事，过程随 emit 发出去：
    /// need（要桌面端做的：op = shot 截屏 / act 动手 / confirm 问同不同意 / ask 问一句话，都带 id，做完用这个 id 回话）、
    /// step（第几步、在干什么、状态 doing / done / skipped / failed）、end（结束：ok、text 一句话、steps 做了几步）。
    /// acks：页面会不会对每个 need 先回一声「收到了」（新页面会；服务器刚更新、页面还是旧的那一会儿不会，那时分不清慢和掉线，照旧只等一段）。</summary>
    public async Task RunAsync(string task, bool acks, Func<QaEvent, Task> emit, CancellationToken ct)
    {
        var maxSteps = Math.Clamp(await config.GetIntAsync(ConfigKeys.PcMaxSteps, PcRules.DefaultMaxSteps, ct), 5, 1000);
        var history = new List<string>();
        var past = memory.Recall(me.UserId);        // 之前让它做过的事：这句话可能是接着那些说的
        var done = 0;
        var outcome = "断开了";
        var why = "cut";        // 为什么停的（记进审计，排查用）：cut 是用户停了或连接断了
        var ok = false;
        var loops = 0;
        var clock = System.Diagnostics.Stopwatch.StartNew();

        async Task<PcBridge.Waited> NeedAsync(object what, string id, TimeSpan within)
        {
            var wait = bridge.ExpectAsync(me.UserId, id, acks ? SeenWithin : null, within, ct);
            await emit(new QaEvent("need", what));
            return await wait;
        }
        async Task EndAsync(bool good, string code, string text)
        {
            ok = good;
            why = code;
            outcome = text;
            await emit(new QaEvent("end", new { ok = good, text, steps = done }));
        }
        // 那台电脑连「收到了」都没回：联系不上了。页面是旧的（不会回「收到了」）时分不清，照原来的说法
        Task GoneAsync() => EndAsync(false, "gone", acks
            ? "联系不上这台电脑上的小窗口了（可能是网络断了、登录过期了，或者小窗口被关了），我先停下。重新打开 RTQEN 再试。"
            : "桌面端没有回应，我先停下。");
        Task StepAsync(int n, string say, string state) => emit(new QaEvent("step", new { n, say, state }));

        try
        {
            string? lastSig = null;
            var lastSay = "";
            var sigs = new List<string>();
            var same = 0;
            var bad = 0;
            var failed = 0;     // 连着几步没做成
            // 用户刚同意过的那一类动作（发送 / 删除……）和这个同意还管几步。同意以后不马上照旧图去做：用户点小窗口的时候，
            // 键盘焦点到了小窗口上、目标软件里弹出来的菜单也可能收回去了，照旧图做会按空、点空（2026-12-30 用户反映「点了同意，操作就做不成」）。
            // 所以同意后先重新看一眼屏幕，模型再出这一步时直接做、不再问第二遍
            string? okRisk = null;
            var okLeft = 0;
            // 这一步没做成：记一笔；连着太多步都这样就是卡住了，停下（返回 true）
            async Task<bool> StuckAsync()
            {
                if (++failed < PcRules.MaxFailedInARow) return false;
                await EndAsync(false, "stalled", $"连着 {failed} 步都没做成，我先停下。你看一下屏幕上是什么情况。");
                return true;
            }
            for (var n = 1; ; n++)
            {
                loops = n;
                if (okLeft > 0 && --okLeft == 0) okRisk = null;
                if (n > maxSteps)
                {
                    await EndAsync(false, "max_steps", $"已经连着做了 {maxSteps} 步还没做完，我先停下。你看一下屏幕上做到哪了，要接着做就说一声「继续」。");
                    return;
                }
                // 1. 截屏。那边回了「没截成」先再截两次，偶尔一次截不到不让整件事停
                PcBridge.Reply shot;
                for (var attempt = 1; ; attempt++)
                {
                    var shotId = Guid.NewGuid().ToString("N");
                    var got = await NeedAsync(new { id = shotId, op = "shot" }, shotId, ShotWithin);
                    if (got.Reply is null)
                    {
                        if (!got.Seen) await GoneAsync();
                        else await EndAsync(false, "shot_slow", $"这台电脑截屏等了 {(int)ShotWithin.TotalSeconds} 秒还没截出来（电脑可能卡住了），我先停下。等它缓过来再说一遍。");
                        return;
                    }
                    if (got.Reply.Ok && got.Reply.Image is not null) { shot = got.Reply; break; }
                    if (attempt >= PcRules.ShotTries)
                    {
                        await EndAsync(false, "shot_failed", "截不到这台电脑的屏幕" + (got.Reply.Error is { Length: > 0 } err ? "：" + PcRules.Clip(err, 100) : "") + "。");
                        return;
                    }
                    await Pause(1000, ct);
                }
                // 2. 模型看着截图决定下一步
                string reply;
                try { reply = await vision.AskAsync(shot.Image, "image/jpeg", PcRules.Rules, PcRules.StepPrompt(task, history, past: past), PcRules.ReplyTokens, ct); }
                catch (VisionUnavailableException ex)
                {
                    logger.LogWarning("电脑助手：模型看不了图：{Error}", ex.Message);
                    await EndAsync(false, "no_vision", "模型现在看不了图，做不了电脑上的操作。请告诉管理员。");
                    return;
                }
                catch (Exception ex) when (ex is HttpRequestException or TaskCanceledException && !ct.IsCancellationRequested)
                {
                    logger.LogWarning(ex, "电脑助手：模型服务出错");
                    await EndAsync(false, "model_down", "模型服务现在连不上，先停下。过一会儿再试。");
                    return;
                }
                var step = PcRules.Parse(reply);
                if (step is null)
                {
                    logger.LogWarning("电脑助手：模型的回话读不懂：{Reply}", PcRules.Clip(reply, 200));
                    if (++bad >= PcRules.MaxBadInARow)
                    {
                        await EndAsync(false, "bad_reply", "模型这一步的回话读不懂，我先停下。换个说法再试一次。");
                        return;
                    }
                    history.Add(PcRules.LooksCut(reply)
                        ? "（这一步的回话太长，写到一半被截断了，没有执行。要打的字多就分几步打，一步少打一点；只输出一行 JSON）"
                        : "（这一步的回话格式不对，没有执行。只输出一行 JSON）");
                    continue;
                }
                bad = 0;
                // 原地打转：同一步连着做，就是点了没反应还在点
                var sig = PcRules.Signature(step);
                same = sig == lastSig ? same + 1 : 1;
                lastSig = sig;
                if (same >= PcRules.MaxSameInARow && step.Kind is not ("done" or "fail" or "ask"))
                {
                    await EndAsync(false, "same_step", $"「{step.Say}」连着做了 {same} 次都没有变化，我先停下。你看一下屏幕上是什么情况。");
                    return;
                }
                // 两个动作来回做（点开、报错、关掉、再点开……）：来回两遍先提醒它换办法，四遍还这样就停
                sigs.Add(sig);
                if (step.Kind is not ("done" or "fail" or "ask") && PcRules.BackAndForth(sigs) is var run and > 0)
                {
                    if (run >= PcRules.MaxBackAndForth * 2)
                    {
                        await EndAsync(false, "back_forth", $"「{lastSay}」和「{step.Say}」来回做了 {run / 2} 遍都没有进展，我先停下。你看一下屏幕上是什么情况。");
                        return;
                    }
                    if (run == PcRules.NudgeRounds * 2)
                        history.Add($"（注意：「{lastSay}」和「{step.Say}」这两步在来回重复，结果一直一样。别再重复，换个办法；想不出别的办法就用 fail 说清楚卡在哪）");
                }
                lastSay = step.Say;

                switch (step.Kind)
                {
                    case "done":
                        await EndAsync(true, "done", step.Text.Length > 0 ? step.Text : "做完了。");
                        return;
                    case "fail":
                        await EndAsync(false, "fail", step.Text.Length > 0 ? step.Text : "这件事我做不了。");
                        return;
                    case "ask":
                    {
                        var askId = Guid.NewGuid().ToString("N");
                        await StepAsync(n, step.Say, "doing");
                        var asked = await NeedAsync(new { id = askId, op = "ask", text = step.Text }, askId, TimeSpan.FromSeconds(300));
                        if (asked.Reply is not { } answer)
                        {
                            if (acks && !asked.Seen) await GoneAsync();
                            else await EndAsync(false, "ask_timeout", "等了 5 分钟没有回答，我先停下。");
                            return;
                        }
                        history.Add($"问用户：{step.Text} → 用户回答：{PcRules.Clip((answer.Text ?? "").Trim(), 300)}（用户刚在小窗口里打过字，键盘焦点可能不在原来的软件上：接下来要按键、打字的话，先点一下要操作的地方）");
                        await StepAsync(n, step.Say, "done");
                        done++;
                        failed = 0;
                        continue;
                    }
                    case "wait":
                        await StepAsync(n, step.Say, "doing");
                        await Pause(1500, ct);
                        history.Add(step.Say);
                        await StepAsync(n, step.Say, "done");
                        done++;
                        continue;
                }

                // 3. 要动手的：点、打字、按键、滚动
                if (PcRules.IsSecretTyping(step))
                {
                    history.Add($"{step.Say} → 没有做：密码、验证码这类不替用户填，用 ask 请用户自己填");
                    await StepAsync(n, step.Say, "skipped");
                    if (await StuckAsync()) return;
                    continue;
                }
                var confirmed = false;
                if (PcRules.RiskOf(step) is { } risk && risk == okRisk)
                {
                    // 这一类动作用户刚同意过、屏幕也重新看过了：直接做，同意用掉
                    confirmed = true;
                    okRisk = null;
                    okLeft = 0;
                }
                else if (PcRules.RiskOf(step) is { } ask)
                {
                    var confirmId = Guid.NewGuid().ToString("N");
                    await StepAsync(n, step.Say, "doing");
                    var agreed = await NeedAsync(new { id = confirmId, op = "confirm", text = step.Say }, confirmId, TimeSpan.FromSeconds(120));
                    if (agreed.Reply is not { } yes)
                    {
                        if (acks && !agreed.Seen) await GoneAsync();
                        else await EndAsync(false, "confirm_timeout", $"「{step.Say}」要你同意才做，等了 2 分钟没有回应，我先停下。");
                        return;
                    }
                    if (!yes.Ok)
                    {
                        history.Add($"{step.Say} → 用户没同意，没有做");
                        await StepAsync(n, step.Say, "skipped");
                        if (await StuckAsync()) return;
                        continue;
                    }
                    okRisk = ask;
                    okLeft = PcRules.ApprovalSteps;
                    history.Add($"{step.Say} → 用户同意了，但还没有做。用户刚点过小窗口，键盘焦点可能不在原来的软件上，弹出来的菜单、对话框也可能收回去了："
                        + "看现在的屏幕，把这一步再出一遍（不会再问用户）；要按键、打字的，先点一下要操作的地方；东西不见了就先把它重新弄出来。");
                    await StepAsync(n, step.Say + "（你同意了，我重新看一眼屏幕再做）", "done");
                    continue;
                }
                await StepAsync(n, step.Say, "doing");
                // 打字切成小段，一段一段交过去：桌面端是一个字一个字打的，一长段一次交过去要打半分钟，等不到回话；
                // 分开以后每段两三秒回一次话，用户动鼠标、按 Esc 也能在段和段之间停下
                var parts = step.Kind == "type" ? PcRules.TypeChunks(step.Text) : [step.Text];
                var keys = step.Kind == "key" && PcRules.NormalizeKeys(step.Keys) is { } ks ? string.Join("+", ks) : "";
                PcBridge.Reply? acted = null;
                var typed = 0;
                for (var i = 0; i < parts.Count; i++)
                {
                    var actId = Guid.NewGuid().ToString("N");
                    var got = await NeedAsync(new
                    {
                        id = actId, op = "act", kind = step.Kind, x = step.X, y = step.Y, text = parts[i], keys,
                        direction = step.Direction, amount = step.Amount, enter = step.Enter && i == parts.Count - 1,
                    }, actId, ActWithin);
                    if (got.Reply is null)
                    {
                        await StepAsync(n, step.Say, "failed");
                        if (!got.Seen) await GoneAsync();
                        else await EndAsync(false, "act_slow", $"「{step.Say}」这一步等了 {(int)ActWithin.TotalSeconds} 秒，这台电脑还没做完，我先停下。屏幕上可能还在动，等它停了你看一下做到哪了。");
                        return;
                    }
                    acted = got.Reply;
                    if (acted.Moved || !acted.Ok) break;
                    typed += parts[i].Length;
                }
                if (acted is null) continue;        // 不会到这里：至少有一段
                if (acted.Moved)
                {
                    await StepAsync(n, step.Say, "skipped");
                    await EndAsync(false, "user_moved", "你动了鼠标，我先停下了。要接着做就说一声「继续」。");
                    return;
                }
                if (!acted.Ok)
                {
                    history.Add($"{step.Say} → {(typed > 0 ? $"只打出了前 {typed} 个字，后面的" : "")}没做成：{PcRules.Clip(acted.Error ?? "桌面端没做成", 100)}");
                    await StepAsync(n, step.Say, "failed");
                    if (await StuckAsync()) return;
                    continue;
                }
                history.Add(step.Say + (confirmed ? "（用户同意了）" : ""));
                await StepAsync(n, step.Say, "done");
                done++;
                failed = 0;
                // 等界面反应过来再截下一张
                await Pause(step.Kind is "type" ? 300 : 800, ct);
            }
        }
        finally
        {
            memory.Remember(me.UserId, PcRules.Summarize(task, history, why == "cut" ? "没做完就停了（用户点了停下，或者连接断了）" : outcome));
            // 留一条记录：谁、让它做什么、做了哪几步、结果（截屏不留）
            await audit.WriteAsync(new AuditEntry("pc.run", ok ? AuditResult.Success : AuditResult.Failed, UserId: me.UserId, Username: me.Username, CompanyId: me.CompanyId,
                Detail: new { task = PcRules.Clip(task, 300), steps = history.TakeLast(60).ToList(), outcome = PcRules.Clip(outcome, 300), why, loops, done, remembered = past.Count, seconds = (int)clock.Elapsed.TotalSeconds }, Ip: me.Ip), CancellationToken.None);
        }
    }
}
