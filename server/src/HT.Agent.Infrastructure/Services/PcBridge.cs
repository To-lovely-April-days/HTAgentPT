using System.Collections.Concurrent;

namespace HT.Agent.Infrastructure.Services;

/// <summary>「电脑助手」里服务器和桌面端之间的桥。服务器要桌面端做一件事（截屏、点一下、问用户同不同意）时，
/// 先在这里挂一个号，再把这件事随回答流发给网页；网页一收到先回一声「收到了」（POST /api/pc/seen），
/// 让桌面端做完，再把结果连同这个号送回来（POST /api/pc/reply），等着的那一头就接着往下走。
/// 分两段等，是为了分清两种情况：一声「收到了」都没有，是那台电脑联系不上了；收到了但迟迟没有结果，是那一步做得慢。
/// 只在内存里：服务器重启，正在做的这一件事就断了（用户再说一遍）。号只认发起的那个人，别人送来的不理。</summary>
public sealed class PcBridge
{
    /// <summary>桌面端的回话。Ok：做成了（确认时是「同意」）。Image：截屏（JPEG）。Moved：用户自己动了鼠标，这一步没做。Text：用户打的字（回答问题时）。</summary>
    public record Reply(bool Ok, string? Error = null, byte[]? Image = null, bool Moved = false, string? Text = null);

    /// <summary>等到了什么。Reply 不是空：有结果。Reply 是空、Seen 是真：那边收到了，但到时间还没做完。
    /// Reply 是空、Seen 是假：那边连「收到了」都没回。</summary>
    public record Waited(Reply? Reply, bool Seen);

    private sealed record Slot(Guid User, TaskCompletionSource<Reply> Done, TaskCompletionSource Seen);

    private readonly ConcurrentDictionary<string, Slot> waiting = new();
    private readonly ConcurrentDictionary<Guid, CancellationTokenSource> running = new();

    /// <summary>问答助手替用户操作电脑的那一段开始了：拿一个能单独喊停的令牌（用户在小窗口里点「停下」、按 Esc 时只停这一段，
    /// 回答接着写完）。outer 是整条回答的令牌，它取消这个也跟着取消。用完 Dispose。</summary>
    public CancellationTokenSource BeginRun(Guid user, CancellationToken outer)
    {
        var cts = CancellationTokenSource.CreateLinkedTokenSource(outer);
        running[user] = cts;
        return cts;
    }

    /// <summary>那一段结束了（做完、停了都要调）。</summary>
    public void EndRun(Guid user, CancellationTokenSource cts)
    {
        running.TryRemove(new KeyValuePair<Guid, CancellationTokenSource>(user, cts));
        cts.Dispose();
    }

    /// <summary>用户喊停电脑上的操作。这个人现在没有在操作返回 false。</summary>
    public bool Stop(Guid user)
    {
        if (!running.TryGetValue(user, out var cts)) return false;
        try { cts.Cancel(); } catch (ObjectDisposedException) { return false; }
        return true;
    }

    /// <summary>挂号并等回话。号在这个方法返回任务之前就挂好了，所以要先调它、再把事情发出去、最后 await。
    /// seenWithin：多久之内要听到「收到了」（或者直接来了结果）；给 null 就不分两段，只等 doneWithin（页面是旧的、不会回「收到了」时用）。
    /// doneWithin：听到「收到了」之后，再等多久要有结果。用户断开（ct）抛取消。</summary>
    public Task<Waited> ExpectAsync(Guid user, string id, TimeSpan? seenWithin, TimeSpan doneWithin, CancellationToken ct)
    {
        var slot = new Slot(user,
            new TaskCompletionSource<Reply>(TaskCreationOptions.RunContinuationsAsynchronously),
            new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously));
        waiting[id] = slot;
        return WaitAsync(id, slot, seenWithin, doneWithin, ct);
    }

    private async Task<Waited> WaitAsync(string id, Slot slot, TimeSpan? seenWithin, TimeSpan doneWithin, CancellationToken ct)
    {
        try
        {
            if (seenWithin is { } first)
            {
                try { await Task.WhenAny(slot.Done.Task, slot.Seen.Task).WaitAsync(first, ct); }
                catch (TimeoutException) { return new Waited(null, false); }
            }
            try { return new Waited(await slot.Done.Task.WaitAsync(doneWithin, ct), true); }
            catch (TimeoutException) { return new Waited(null, slot.Seen.Task.IsCompleted); }
        }
        finally { waiting.TryRemove(id, out _); }
    }

    /// <summary>桌面端说「这件事收到了，正在做」。没有这个号或不是发起的那个人，返回 false。</summary>
    public bool MarkSeen(Guid user, string id)
    {
        if (!waiting.TryGetValue(id, out var w) || w.User != user) return false;
        w.Seen.TrySetResult();
        return true;
    }

    /// <summary>桌面端送回话来了。没有这个号（超时了、已经答过）或不是发起的那个人，返回 false。</summary>
    public bool Answer(Guid user, string id, Reply reply)
        => waiting.TryGetValue(id, out var w) && w.User == user && w.Done.TrySetResult(reply);
}
