namespace HT.Agent.Infrastructure.Workers;

/// <summary>后台活（解析入库时写说明、看图；对话附件看图）同时发给对话大模型的请求数上限，整个进程共用一个。
/// 大模型一次只同时算有限的几个请求（vLLM 的 --max-num-seqs，现在服务器上是 8），多的排队。
/// 后台不设上限的话，批量解析会把这几个位置占满，员工问答就得排在后面等。
/// 上限 5：给问答留 3 个位置。以后把 --max-num-seqs 调大了，这里可以跟着调大。</summary>
public static class BackgroundModelGate
{
    public const int Limit = 5;
    private static readonly SemaphoreSlim Gate = new(Limit, Limit);

    /// <summary>占一个位置，用完 Dispose 归还（配合 using）。</summary>
    public static async Task<IDisposable> EnterAsync(CancellationToken ct)
    {
        await Gate.WaitAsync(ct);
        return new Slot();
    }

    private sealed class Slot : IDisposable
    {
        private int _released;
        public void Dispose()
        {
            if (Interlocked.Exchange(ref _released, 1) == 0) Gate.Release();
        }
    }
}
