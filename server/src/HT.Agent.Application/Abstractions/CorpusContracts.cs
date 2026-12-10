using HT.Agent.Domain;

namespace HT.Agent.Application.Abstractions;

/// <summary>知识库管理（M2）。</summary>
public interface IKnowledgeBaseService
{
    Task<IReadOnlyList<KbRow>> ListAsync(CancellationToken ct = default);
    Task<Guid> CreateAsync(string name, KnowledgeBaseTier tier, ChunkStrategy defaultStrategy, string? description, CancellationToken ct = default);
    /// <summary>tier 创建后不可修改（FR-2.1）；本方法只改名称、描述与默认切分策略。</summary>
    Task UpdateAsync(Guid id, string name, ChunkStrategy defaultStrategy, string? description, CancellationToken ct = default);
}

/// <summary>库级统计（FR-2.5）：文档数、分块数、最近更新。</summary>
public record KbRow(Guid Id, string Name, KnowledgeBaseTier Tier, ChunkStrategy DefaultChunkStrategy,
    string? Description, bool IsActive, int DocCount, long ChunkCount, DateTimeOffset? LastUpdatedAt);

/// <summary>词表维护（FR-3.2）。</summary>
public interface IVocabService
{
    Task<IReadOnlyList<VocabRow>> ListAsync(string vocabKey, CancellationToken ct = default);
    Task<Guid> AddAsync(string vocabKey, string value, string? aliases, CancellationToken ct = default);
    Task DisableAsync(Guid id, CancellationToken ct = default);
    Task UpdateAliasesAsync(Guid id, string? aliases, CancellationToken ct = default);
    Task<bool> IsValidAsync(string vocabKey, string value, CancellationToken ct = default);
}

public record VocabRow(Guid Id, string VocabKey, string Value, string? Aliases, bool IsActive, int SortOrder);

/// <summary>语料管理（M1）。</summary>
public interface IDocumentService
{
    /// <summary>上传：必须选择知识库与密级，未选不允许提交（FR-1.1）；元数据必填校验（FR-3.1）；
    /// 受控字段查词表（FR-3.2）。上传后不自动解析（FR-1.2）。</summary>
    Task<UploadResult> UploadAsync(UploadDocumentRequest req, Stream content, CancellationToken ct = default);
    Task<IReadOnlyList<DocRow>> ListAsync(Guid? kbId, ParseStatus? status, string? search, CancellationToken ct = default,
        ReviewStatus? review = null);
    /// <summary>批量提交解析，进入队列（FR-1.2）。</summary>
    Task<int> QueueParseAsync(IReadOnlyList<Guid> docIds, CancellationToken ct = default);
    /// <summary>更换切分策略后重新解析：原分块作废重建，期间不参与检索（FR-1.6）。</summary>
    Task ReparseAsync(Guid docId, ChunkStrategy? newStrategy, CancellationToken ct = default);
    /// <summary>本公司已入库的文档全部重新解析（切片规则升级后用）。返回排进队列的份数。</summary>
    Task<int> ReparseAllAsync(CancellationToken ct = default);
    Task<IReadOnlyList<ChunkRow>> GetChunksAsync(Guid docId, CancellationToken ct = default);
    /// <summary>编辑单块：仅重算该块向量，不触发整份重解析（FR-1.5）。</summary>
    Task EditChunkAsync(long chunkId, string newText, CancellationToken ct = default);
    Task DeleteChunkAsync(long chunkId, CancellationToken ct = default);
    /// <summary>合并相邻分块（FR-1.5）：同文档、seq 连续；合并块重算向量。</summary>
    Task<long> MergeChunksAsync(IReadOnlyList<long> chunkIds, CancellationToken ct = default);
    /// <summary>按字符偏移拆分单块（FR-1.5）：新块逐块重算向量，后续块 seq 顺延。</summary>
    Task<IReadOnlyList<long>> SplitChunkAsync(long chunkId, IReadOnlyList<int> offsets, CancellationToken ct = default);
    /// <summary>按条件批量修正元数据（FR-3.6），受控字段仍查词表；返回受影响文档数。</summary>
    Task<int> BatchUpdateMetadataAsync(MetadataBatchFilter filter, MetadataBatchSet set, CancellationToken ct = default);
    Task<(Stream Content, string FileName, string ContentType)> DownloadAsync(Guid docId, CancellationToken ct = default);
    /// <summary>文档解析抽取的图片清单（FR-4.9）：与下载原件同一套密级/归属/数据范围校验。</summary>
    Task<IReadOnlyList<DocImageRow>> ListImagesAsync(Guid docId, CancellationToken ct = default);
    /// <summary>取单张图片内容（同上校验）。</summary>
    Task<(Stream Content, string ContentType)> OpenImageAsync(Guid docId, long imageId, CancellationToken ct = default);
    /// <summary>删除文档：原件、分块、图片、元数据、解析任务一并清除，入审计。
    /// 共享库内容（本地只读，走同步撤回）与业务模块自动维护的条目拒绝；解析进行中拒绝。</summary>
    Task DeleteDocumentAsync(Guid docId, CancellationToken ct = default);
    /// <summary>助手「打开原文」：按调用者权限读一份已解析文档的连续几块（围绕某块、某页，或从头）。
    /// 与下载原件同一套校验——检索挡住的东西，换个口子也拿不到。</summary>
    Task<DocReadResult> ReadForAnswerAsync(Guid docId, int? pageNo, long? aroundChunkId, int maxChunks, CancellationToken ct = default);
}

public record DocReadResult(Guid DocId, string Title, string FileName, string? DocCategory, int? Year,
    Classification Classification, IReadOnlyList<ChunkRow> Chunks, int TotalChunks);

public record DocImageRow(long Id, string? Caption, int? PageNo, string? Bbox, int Seq);

/// <summary>批量修正的筛选条件（全部可选，但至少给一个，避免误伤全库）。</summary>
public record MetadataBatchFilter(Guid? KbId = null, string? CustomerName = null,
    string? DocCategory = null, int? Year = null, string? DeviceType = null);

/// <summary>批量修正要写入的值（只写非空项）。</summary>
public record MetadataBatchSet(string? CustomerName = null, string? DeviceType = null,
    string? DocCategory = null, int? Year = null, string? ProjectNo = null);

public record UploadDocumentRequest(
    Guid KbId, string FileName, string ContentType, long FileSize,
    Classification Classification, ChunkStrategy? ChunkStrategyOverride,
    // 表 4-5 元数据
    string CustomerName, int Year, string DeviceType, string DocCategory,
    string? ProjectNo, Guid? OwnerId, string? DocVersion, DateOnly? EffectiveDate,
    string? Title, ReviewStatus Review = ReviewStatus.Approved,
    /// <summary>除主库（KbId）外还要挂进的库：只能是本公司的内部库。一份文件只存一份、只解析一次。</summary>
    IReadOnlyList<Guid>? ExtraKbIds = null,
    /// <summary>暂不挂项目：技术协议、方案这类本该挂项目的，历史资料没有项目编号时先入库，以后补上编号再挂。
    /// 只给有台账维护权限的人（批量导入历史资料用）；生成时选基准项目选不到它们，检索、问答照常。</summary>
    bool Unlinked = false);

public record UploadResult(Guid DocId, string FileKey);

public record DocRow(Guid Id, string Title, string FileName, Guid KbId, string KbName,
    Classification Classification, ParseStatus ParseStatus, string? ParseError,
    long FileSize, DateTimeOffset UploadedAt, string? DocCategory, string? CustomerName, string? ProjectNo,
    Guid UploadedById, ReviewStatus Review, string? ReviewNote)
{
    /// <summary>上传人显示名与角色（列表上看是谁传的）。</summary>
    public string? UploaderName { get; init; }
    public string? UploaderRole { get; init; }
    /// <summary>审核提示：只用审核前就能算出来的（内容重复、库里有同名文件）。</summary>
    public string? ReviewHint { get; init; }
    /// <summary>这份文档挂着的全部资料库（主库在前）。</summary>
    public IReadOnlyList<string> KbNames { get; init; } = [];
    /// <summary>上传人定的分享范围（审核时只显示，不用审）；「指定部门」时分享给的部门名。</summary>
    public DocVisibility Visibility { get; init; }
    public IReadOnlyList<string>? ShareDeptNames { get; init; }
}

public record KbOption(Guid Id, string Name, string? Description, int DocCount);

/// <summary>员工自己上传的文件（「文件管理」页）。</summary>
public record MyFileRow(Guid Id, string Title, string FileName, long FileSize, DateTimeOffset UploadedAt,
    string? DocCategory, string? CustomerName, string? ProjectNo, string KbName, IReadOnlyList<string> KbNames,
    ReviewStatus Review, string? ReviewNote, DateTimeOffset? ReviewedAt,
    ParseStatus ParseStatus, string? ParseError, int ChunkCount);

/// <summary>上传审核（员工上传 → 管理员通过/驳回 → 通过即排队解析）。</summary>
public interface ICorpusReviewService
{
    /// <summary>员工上传：自动进本公司的内部资料库、内部密级，状态待审核。</summary>
    Task<UploadResult> UploadMineAsync(UploadDocumentRequest req, IReadOnlyList<Guid> kbIds, Stream content, CancellationToken ct = default);
    /// <summary>员工能选的资料库：本公司启用中的内部库。</summary>
    Task<IReadOnlyList<KbOption>> SelectableKbsAsync(CancellationToken ct = default);
    /// <summary>只列当前账号自己上传的文件——别人的看不到。</summary>
    Task<IReadOnlyList<MyFileRow>> ListMineAsync(CancellationToken ct = default);
    /// <summary>撤回自己还没通过（待审核/已驳回）的文件：原件一并删除。</summary>
    Task WithdrawAsync(Guid docId, CancellationToken ct = default);
    /// <summary>通过并排队解析；返回通过的份数。分享范围由上传人定，审核不改。是某份文件的新版本的，旧版同时下架。</summary>
    Task<int> ApproveAsync(IReadOnlyList<Guid> docIds, CancellationToken ct = default);
    /// <summary>驳回，原因必填（上传人可见）；返回驳回的份数。</summary>
    Task<int> RejectAsync(IReadOnlyList<Guid> docIds, string reason, CancellationToken ct = default);
}

public record ChunkRow(long Id, int Seq, string? SectionPath, int? PageNo, string? Bbox, string Text,
    string? EmbeddingModel, bool IsActive);

/// <summary>词表校验失败等业务规则错误，接口层映射为 422。</summary>
public class DomainRuleException(string code, string message) : Exception(message)
{
    public string Code => code;
}

/// <summary>越权访问，接口层映射为 403 并已由抛出方写入审计（FR-7.3）。</summary>
public class ForbiddenException(string code, string message) : Exception(message)
{
    public string Code => code;
}
