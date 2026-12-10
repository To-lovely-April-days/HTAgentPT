namespace HT.Agent.Domain.Entities;

/// <summary>自我改进的一条「改法」：系统从答错的题里找原因、提的改法（别名 / 技能 / 公司规则 / 记忆），
/// 先拿测试题在不上线的情况下试一遍（改之前、改之后各问一遍），再等管理员定：采用才上线，随时能撤回。
/// 采用时那道错题存成测试题，以后改别的也拿它来测。</summary>
public class Improvement
{
    public Guid Id { get; set; }
    public Guid CompanyId { get; set; }
    /// <summary>编号 E-001…，界面上和改动记录里用。</summary>
    public required string Code { get; set; }
    /// <summary>alias 别名 · skill 技能 · rule 公司规则（提示词）· memory 记忆。</summary>
    public required string Type { get; set; }
    /// <summary>一句话：改什么。</summary>
    public required string Title { get; set; }
    /// <summary>要改的内容（jsonb），按类型：别名 {value, aliases}；技能 {skillId, skillName, add}；规则 {text}；记忆 {userId, userName, kind, text}。</summary>
    public required string Change { get; set; }
    /// <summary>上线前的样子（jsonb），撤回时照着恢复。</summary>
    public string? Before { get; set; }
    /// <summary>系统判断：错在哪一步、为什么。</summary>
    public string? Diagnosis { get; set; }
    /// <summary>missing / parse / alias / crowded / model / not_issue（和「回答质量」的「错在哪一步」一致）。</summary>
    public string? Category { get; set; }
    /// <summary>判断的依据（jsonb 字符串数组）：检索记录里核对出来的事实。</summary>
    public string? Evidence { get; set; }
    /// <summary>从哪几条错题来。</summary>
    public List<Guid> IssueIds { get; set; } = [];
    /// <summary>错题里应该查到的资料、答案要点（采用时存成测试题用；可空）。</summary>
    public string? ExpectDoc { get; set; }
    public string? ExpectPoint { get; set; }
    public ImprovementStatus Status { get; set; }
    /// <summary>试的结果（jsonb）：受影响的题改前改后、变对变差几题、查得准和答得全改前改后。</summary>
    public string? Test { get; set; }
    public string? Error { get; set; }
    /// <summary>测试通过后按「自动程度」自动上线的。</summary>
    public bool Auto { get; set; }
    public Guid? EvalQuestionId { get; set; }
    public Guid? DecidedById { get; set; }
    public DateTimeOffset CreatedAt { get; set; }
    public DateTimeOffset? TestedAt { get; set; }
    public DateTimeOffset? DecidedAt { get; set; }
    public DateTimeOffset? RevertedAt { get; set; }
}

public enum ImprovementStatus
{
    /// <summary>提了，等着试。</summary>
    Proposed,
    /// <summary>正在拿测试题试。</summary>
    Testing,
    /// <summary>试过了，等管理员定。</summary>
    Ready,
    Adopted,
    Rejected,
    Reverted,
    /// <summary>试的时候出错了（可以再试）。</summary>
    Failed,
}
