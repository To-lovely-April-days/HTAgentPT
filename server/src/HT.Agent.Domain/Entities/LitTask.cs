namespace HT.Agent.Domain.Entities;

/// <summary>文献任务：要汇总很多篇论文、专利的问题，在后台单独跑（检索 → 筛选 → 下全文 → 读全文 → 整理）。
/// 关掉页面也接着跑；做完往发起的那条对话里加一条回答（结论、条件范围、对比表、文件）。
/// 范围（查什么、关键词、查多少）用户在对话里的卡片上确认过才开始。</summary>
public class LitTask
{
    public Guid Id { get; set; }
    public Guid CompanyId { get; set; }
    public Guid UserId { get; set; }
    /// <summary>发起的那条对话；做完的回答加在这里。</summary>
    public Guid SessionId { get; set; }
    /// <summary>出「要不要开文献任务」卡片的那条回答。</summary>
    public Guid? OfferMessageId { get; set; }
    public required string Title { get; set; }
    public LitTaskStatus Status { get; set; }
    /// <summary>范围（jsonb）：查什么、关键词、去哪查、查多少、对比哪几项、交什么。</summary>
    public required string Spec { get; set; }
    /// <summary>进度（jsonb）：在哪一段、各段数字、刚才在做的几行、每篇的情况（读到的条件）。</summary>
    public string? Progress { get; set; }
    /// <summary>做完的回答。</summary>
    public Guid? ResultMessageId { get; set; }
    /// <summary>没做成的原因。</summary>
    public string? Error { get; set; }
    public DateTimeOffset CreatedAt { get; set; }
    public DateTimeOffset? StartedAt { get; set; }
    public DateTimeOffset? FinishedAt { get; set; }
}

public enum LitTaskStatus
{
    /// <summary>排着，等前面的做完。</summary>
    Queued,
    Running,
    /// <summary>用户点了「停下」：先把已经读到的整理出来再结束。</summary>
    Stopping,
    Done,
    Failed,
}
