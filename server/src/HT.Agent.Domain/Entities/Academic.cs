namespace HT.Agent.Domain.Entities;

/// <summary>「学术发现 → 我的订阅」里的一条订阅：期刊、学者或关键词（论文库 OpenAlex 里的）。只管本人。</summary>
public class AcademicSub
{
    public Guid Id { get; set; }
    public Guid UserId { get; set; }
    /// <summary>journal 期刊 / author 学者 / keyword 关键词</summary>
    public required string Kind { get; set; }
    /// <summary>en 英文（国际期刊、英文文献）/ zh 中文（中国期刊、中文文献）。学者不分，记 en。</summary>
    public required string Lang { get; set; }
    /// <summary>期刊、学者是 OpenAlex 编号（S… / A…），关键词是词本身。</summary>
    public required string Key { get; set; }
    /// <summary>显示的名字。</summary>
    public required string Name { get; set; }
    public DateTimeOffset CreatedAt { get; set; }
}

/// <summary>对一篇论文的收藏或点赞。收藏只给本人看（「我的收藏」）；点赞按公司算个数，卡片上显示同事点过几次。</summary>
public class PaperMark
{
    public Guid Id { get; set; }
    public Guid UserId { get; set; }
    public Guid CompanyId { get; set; }
    /// <summary>OpenAlex 论文编号（W…）。</summary>
    public required string WorkId { get; set; }
    /// <summary>fav 收藏 / like 点赞</summary>
    public required string Kind { get; set; }
    public required string Title { get; set; }
    /// <summary>收藏时那张卡片的内容（JSON），「我的收藏」直接拿它显示，不用再去论文库查。</summary>
    public string? Card { get; set; }
    public DateTimeOffset CreatedAt { get; set; }
}
