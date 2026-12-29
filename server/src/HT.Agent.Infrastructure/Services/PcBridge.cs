using System.Collections.Concurrent;

namespace HT.Agent.Infrastructure.Services;

/// <summary>「电脑助手」里服务器和桌面端之间的桥。服务器要桌面端做一件事（截屏、点一下、问用户同不同意）时，
/// 先在这里挂一个号，再把这件事随回答流发给网页；网页让桌面端做完，把结果连同这个号送回来（POST /api/pc/reply），等着的那一头就接着往下走。
/// 只在内存里：服务器重启，正在做的这一件事就断了（用户再说一遍）。号只认发起的那个人，别人送来的不理。</summary>
public sealed class PcBridge
{
    /// <summary>桌面端的回话。Ok：做成了（确认时是「同意」）。Image：截屏（JPEG）。Moved：用户自己动了鼠标，这一步没做。Text：用户打的字（回答问题时）。</summary>
    public record Reply(bool Ok, string? Error = null, byte[]? Image = null, bool Moved = false, string? Text = null);

    private readonly ConcurrentDictionary<string, (Guid User, TaskCompletionSource<Reply> Done)> waiting = new();

    /// <summary>挂号并等回话。号在这个方法返回任务之前就挂好了，所以要先调它、再把事情发出去、最后 await。
    /// 超时返回 null；用户断开（ct）抛取消。</summary>
    public Task<Reply?> ExpectAsync(Guid user, string id, TimeSpan timeout, CancellationToken ct)
    {
        var done = new TaskCompletionSource<Reply>(TaskCreationOptions.RunContinuationsAsynchronously);
        waiting[id] = (user, done);
        return WaitAsync(id, done, timeout, ct);
    }

    private async Task<Reply?> WaitAsync(string id, TaskCompletionSource<Reply> done, TimeSpan timeout, CancellationToken ct)
    {
        try { return await done.Task.WaitAsync(timeout, ct); }
        catch (TimeoutException) { return null; }
        finally { waiting.TryRemove(id, out _); }
    }

    /// <summary>桌面端送回话来了。没有这个号（超时了、已经答过）或不是发起的那个人，返回 false。</summary>
    public bool Answer(Guid user, string id, Reply reply)
        => waiting.TryGetValue(id, out var w) && w.User == user && w.Done.TrySetResult(reply);
}
