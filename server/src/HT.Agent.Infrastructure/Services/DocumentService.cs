using System.Security.Cryptography;
using HT.Agent.Application.Abstractions;
using HT.Agent.Application.Logic;
using HT.Agent.Domain;
using HT.Agent.Domain.Entities;
using HT.Agent.Infrastructure.Persistence;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Options;

namespace HT.Agent.Infrastructure.Services;

public class NodeOptions
{
    /// <summary>是否总部节点。H 组界面就是同一份代码以总部配置渲染的结果（3.4 第一条）。
    /// 非总部节点不得向共享库写入（FR-2.2：同步为单向覆盖）。</summary>
    public bool IsHeadquarters { get; set; }
}

public class DocumentService(
    AppDbContext db,
    IFileStorage storage,
    IVocabService vocab,
    IRuntimeConfig config,
    IAuditWriter audit,
    ICurrentUser me,
    IOptions<NodeOptions> node,
    IOrgService org,
    IDocAccess access) : IDocumentService
{
    /// <summary>共享库写保护（FR-2.2：同步为单向覆盖，本地不得直接修改共享库内容）。
    /// 上传、分块编辑/删除/合并/拆分、重解析、提交解析、元数据修改全部经此校验。</summary>
    private async Task EnsureKbWritableAsync(Guid kbId, CancellationToken ct)
    {
        if (node.Value.IsHeadquarters) return;
        var tier = await db.KnowledgeBases.Where(k => k.Id == kbId).Select(k => k.Tier).FirstAsync(ct);
        if (tier == KnowledgeBaseTier.Shared)
            throw new DomainRuleException("SHARED_KB_READONLY", "共享库由总部下发，本地不得直接修改（FR-2.2）");
    }

    /// <summary>虚拟容器文档（如故障案例容器）的分块由对应业务模块托管：
    /// 语料管理的解析与分块写操作动了它，案例行与分块就会失联。</summary>
    private async Task EnsureNotVirtualAsync(Guid docId, CancellationToken ct)
    {
        var fileKey = await db.Documents.Where(d => d.Id == docId).Select(d => d.FileKey).FirstOrDefaultAsync(ct);
        if (fileKey is not null && fileKey.StartsWith("virtual:", StringComparison.Ordinal))
            throw new DomainRuleException("VIRTUAL_DOC_MANAGED",
                "该文档由业务模块自动维护（故障案例等），请在对应模块中修改内容");
    }

    /// <summary>文档类别为这些取值时项目编号必填并须在台账中存在（表 4-5）。
    /// 技术协议按订单签，和合同一样挂项目——挂上了，生成时选基准项目才能把它的参数继承过来。</summary>
    private static readonly string[] ProjectLinkedCategories =
        ["方案", "合同", "报价", "图纸", "交付报告", "故障记录", "技术协议"];

    /// <summary>这份要不要拦下来补项目编号：技术协议、方案等必须挂项目；说了「暂不挂项目」的（历史资料）放行。</summary>
    public static bool NeedsProject(string docCategory, string? projectNo, bool unlinked)
        => ProjectLinkedCategories.Contains(docCategory) && string.IsNullOrWhiteSpace(projectNo) && !unlinked;

    public async Task<UploadResult> UploadAsync(UploadDocumentRequest req, Stream content, CancellationToken ct = default)
    {
        var kb = await db.KnowledgeBases.FindAsync([req.KbId], ct)
            ?? throw new DomainRuleException("KB_NOT_FOUND", "必须选择目标知识库（FR-1.1）");
        if (!kb.IsActive)
            throw new DomainRuleException("KB_INACTIVE", "知识库已停用");
        if (kb.Tier == KnowledgeBaseTier.Shared && !node.Value.IsHeadquarters)
            throw new DomainRuleException("SHARED_KB_READONLY",
                "共享库由总部下发，本地不得直接写入（FR-2.2）");

        var maxMb = await config.GetIntAsync(ConfigKeys.UploadMaxFileMb, 200, ct);
        if (req.FileSize > maxMb * 1024L * 1024L)
            throw new DomainRuleException("FILE_TOO_LARGE", $"超出单文件上限 {maxMb} MB（上限可在系统设置调整）");

        // 元数据必填与受控词表校验（FR-3.1/3.2）：必填项未填不允许提交
        if (string.IsNullOrWhiteSpace(req.CustomerName))
            throw new DomainRuleException("META_CUSTOMER_REQUIRED", "客户名称必填");
        if (req.Year < 1990 || req.Year > 2100)
            throw new DomainRuleException("META_YEAR_INVALID", "年份须为四位数字");
        if (!await vocab.IsValidAsync(VocabKeys.DeviceType, req.DeviceType, ct))
            throw new DomainRuleException("META_DEVICE_TYPE", $"设备类型「{req.DeviceType}」不在受控词表中，需管理员先维护词表");
        if (!await vocab.IsValidAsync(VocabKeys.DocCategory, req.DocCategory, ct))
            throw new DomainRuleException("META_DOC_CATEGORY", $"文档类别「{req.DocCategory}」不在受控词表中");

        if (NeedsProject(req.DocCategory, req.ProjectNo, req.Unlinked))
            throw new DomainRuleException("META_PROJECT_REQUIRED",
                $"文档类别为「{req.DocCategory}」时必须关联项目编号（表 4-5）");
        if (ProjectLinkedCategories.Contains(req.DocCategory) && !string.IsNullOrWhiteSpace(req.ProjectNo)
            && !await db.Projects.AnyAsync(p => p.ProjectNo == req.ProjectNo, ct))
            throw new DomainRuleException("META_PROJECT_NOT_FOUND",
                $"项目编号 {req.ProjectNo} 不在台账中，请先在台账登记");

        // 保存原文件并计算摘要（FR-1.8：原始文件存入对象存储并保留）
        using var sha = SHA256.Create();
        await using var hashing = new CryptoStream(content, sha, CryptoStreamMode.Read);
        var fileKey = await storage.SaveAsync(hashing, req.FileName, ct);
        var digest = Convert.ToHexString(sha.Hash!).ToLowerInvariant();

        var doc = new Document
        {
            Id = Guid.NewGuid(),
            KbId = kb.Id,
            FileName = req.FileName,
            Title = string.IsNullOrWhiteSpace(req.Title) ? Path.GetFileNameWithoutExtension(req.FileName) : req.Title!,
            FileKey = fileKey,
            FileSize = req.FileSize,
            ContentType = req.ContentType,
            Sha256 = digest,
            Classification = req.Classification,
            ChunkStrategyOverride = req.ChunkStrategyOverride,
            ParseStatus = ParseStatus.NotParsed, // 上传后不自动解析（FR-1.2）
            UploadedById = me.UserId,
            UploadedAt = DateTimeOffset.UtcNow,
            Review = req.Review,
            Metadata = new DocMetadata
            {
                CustomerName = req.CustomerName.Trim(),
                Year = req.Year,
                DeviceType = req.DeviceType,
                DocCategory = req.DocCategory,
                ProjectNo = string.IsNullOrWhiteSpace(req.ProjectNo) ? null : req.ProjectNo,
                OwnerId = req.OwnerId,
                DocVersion = req.DocVersion,
                EffectiveDate = req.EffectiveDate
            }
        };
        db.Documents.Add(doc);
        foreach (var extra in await ExtraKbsAsync(kb, req.ExtraKbIds, ct))
            db.DocumentKbs.Add(new DocumentKb { DocumentId = doc.Id, KbId = extra });
        await db.SaveChangesAsync(ct);
        await audit.WriteAsync(new AuditEntry("doc.upload", AuditResult.Success,
            UserId: me.UserId, Username: me.Username, CompanyId: me.CompanyId,
            TargetType: "document", TargetId: doc.Id.ToString(),
            Detail: new { req.FileName, kb = kb.Name, req.Classification, req.DocCategory, review = req.Review.ToString() }), ct);
        return new UploadResult(doc.Id, fileKey);
    }

    /// <summary>多选库：除主库外的那几个，必须都是本公司启用中的内部库（公开库走审定发布，共享库总部下发）。</summary>
    private async Task<List<Guid>> ExtraKbsAsync(KnowledgeBase primary, IReadOnlyList<Guid>? extra, CancellationToken ct)
    {
        var ids = (extra ?? []).Where(x => x != primary.Id).Distinct().ToList();
        if (ids.Count == 0) return [];
        if (primary.Tier != KnowledgeBaseTier.Private)
            throw new DomainRuleException("MULTI_KB_PRIVATE_ONLY", "同时放进多个库时只能选内部库；公开库要走审定发布");
        var ok = await db.KnowledgeBases.Where(k => ids.Contains(k.Id) && k.IsActive && k.Tier == KnowledgeBaseTier.Private && k.CompanyId == me.CompanyId)
            .Select(k => k.Id).ToListAsync(ct);
        if (ok.Count != ids.Count)
            throw new DomainRuleException("MULTI_KB_PRIVATE_ONLY", "同时放进多个库时只能选本公司启用中的内部库");
        return ok;
    }

    public async Task<IReadOnlyList<DocRow>> ListAsync(Guid? kbId, ParseStatus? status, string? search, CancellationToken ct = default,
        ReviewStatus? review = null)
    {
        // 资料夹里删掉的、被新版本换下来的不列：和上传统计同一个口径
        var q = db.Documents.AsNoTracking().Include(d => d.Kb).Include(d => d.Metadata)
            .Where(d => d.DeletedAt == null && d.SupersededAt == null);
        if (kbId is not null) q = q.Where(d => d.KbId == kbId || db.DocumentKbs.Any(x => x.DocumentId == d.Id && x.KbId == kbId));
        if (status is not null) q = q.Where(d => d.ParseStatus == status);
        if (review is not null) q = q.Where(d => d.Review == review);
        if (!string.IsNullOrWhiteSpace(search)) q = q.Where(d => d.Title.Contains(search) || d.FileName.Contains(search));
        // 按名字找时 500 份够挑了；看整个列表要尽量全，否则各状态的份数会比实际少
        var rows = await q.OrderByDescending(d => d.UploadedAt).Take(string.IsNullOrWhiteSpace(search) ? 10000 : 500)
            .Select(d => new
            {
                Row = new DocRow(d.Id, d.Title, d.FileName, d.KbId, d.Kb!.Name,
                    d.Classification, d.ParseStatus, d.ParseError, d.FileSize, d.UploadedAt,
                    d.Metadata == null ? null : d.Metadata.DocCategory,
                    d.Metadata == null ? null : d.Metadata.CustomerName,
                    d.Metadata == null ? null : d.Metadata.ProjectNo,
                    d.UploadedById, d.Review, d.ReviewNote),
                d.Sha256,
                d.Visibility
            })
            .ToListAsync(ct);

        // 「指定部门」分享给了哪些部门
        var shareIds = rows.Where(r => r.Visibility == DocVisibility.Departments).Select(r => r.Row.Id).ToList();
        var shareNames = shareIds.Count == 0 ? [] : (await db.DocShares.AsNoTracking().Where(s => shareIds.Contains(s.DocumentId))
                .Join(db.Departments, s => s.DepartmentId, d => d.Id, (s, d) => new { s.DocumentId, d.Name }).ToListAsync(ct))
            .GroupBy(x => x.DocumentId).ToDictionary(g => g.Key, g => (IReadOnlyList<string>)g.Select(x => x.Name).ToList());

        // 上传人：显示名 + 角色
        var userIds = rows.Select(r => r.Row.UploadedById).Distinct().ToList();
        var users = await db.Users.AsNoTracking().Where(u => userIds.Contains(u.Id))
            .Select(u => new { u.Id, u.DisplayName, Role = u.Role != null ? u.Role.Name : null })
            .ToDictionaryAsync(u => u.Id, ct);

        // 主库以外还挂在哪些库
        var docIds = rows.Select(r => r.Row.Id).ToList();
        var extraNames = (await db.DocumentKbs.AsNoTracking().Where(x => docIds.Contains(x.DocumentId))
                .Join(db.KnowledgeBases, x => x.KbId, k => k.Id, (x, k) => new { x.DocumentId, k.Name }).ToListAsync(ct))
            .GroupBy(x => x.DocumentId).ToDictionary(g => g.Key, g => g.Select(x => x.Name).ToList());

        // 待审核的提示：内容和已有文件完全一样（指纹相同），或库里已有同名文件（多半是旧版本）
        var pending = rows.Where(r => r.Row.Review == ReviewStatus.Pending).ToList();
        var dupShas = new HashSet<string>();
        var dupTitles = new HashSet<string>();
        if (pending.Count > 0)
        {
            var ids = pending.Select(p => p.Row.Id).ToList();
            var shas = pending.Where(p => p.Sha256 != null).Select(p => p.Sha256!).Distinct().ToList();
            var titles = pending.Select(p => p.Row.Title).Distinct().ToList();
            dupShas = (await db.Documents.AsNoTracking()
                .Where(d => !ids.Contains(d.Id) && d.Sha256 != null && shas.Contains(d.Sha256))
                .Select(d => d.Sha256!).Distinct().ToListAsync(ct)).ToHashSet();
            dupTitles = (await db.Documents.AsNoTracking()
                .Where(d => !ids.Contains(d.Id) && titles.Contains(d.Title))
                .Select(d => d.Title).Distinct().ToListAsync(ct)).ToHashSet();
        }

        return rows.Select(r =>
        {
            var u = users.GetValueOrDefault(r.Row.UploadedById);
            string? hint = null;
            if (r.Row.Review == ReviewStatus.Pending)
                hint = r.Sha256 != null && dupShas.Contains(r.Sha256) ? "内容与库里已有文件完全相同"
                    : dupTitles.Contains(r.Row.Title) ? "库里有同名文件（可能是旧版本）"
                    : null;
            var names = new List<string> { r.Row.KbName };
            if (extraNames.TryGetValue(r.Row.Id, out var more)) names.AddRange(more);
            return r.Row with { UploaderName = u?.DisplayName ?? "已删除账号", UploaderRole = u?.Role, ReviewHint = hint, KbNames = names,
                Visibility = r.Visibility, ShareDeptNames = shareNames.GetValueOrDefault(r.Row.Id) };
        }).ToList();
    }

    public async Task<int> QueueParseAsync(IReadOnlyList<Guid> docIds, CancellationToken ct = default)
    {
        var maxBatch = await config.GetIntAsync(ConfigKeys.UploadMaxBatch, 50, ct);
        if (docIds.Count > maxBatch)
            throw new DomainRuleException("BATCH_TOO_LARGE", $"一次最多提交 {maxBatch} 份");
        var docs = await db.Documents.Where(d => docIds.Contains(d.Id)).ToListAsync(ct);
        foreach (var kbId in docs.Select(d => d.KbId).Distinct())
            await EnsureKbWritableAsync(kbId, ct);
        foreach (var doc in docs.Where(d => d.FileKey.StartsWith("virtual:", StringComparison.Ordinal)))
            throw new DomainRuleException("VIRTUAL_DOC_MANAGED", $"「{doc.Title}」由业务模块自动维护，不参与解析");
        foreach (var doc in docs.Where(d => d.Review != ReviewStatus.Approved))
            throw new DomainRuleException("DOC_NOT_APPROVED", $"「{doc.Title}」还没审核通过，不能解析——先在「待审核」里通过");
        var queued = 0;
        foreach (var doc in docs)
        {
            if (doc.ParseStatus is ParseStatus.Queued or ParseStatus.Parsing or ParseStatus.Reparsing) continue;
            if (!FileFormats.CanRead(doc.FileName))
            {
                doc.ParseStatus = ParseStatus.StoredOnly;
                doc.ParseError = null;
                continue;
            }
            doc.ParseStatus = ParseStatus.Queued;
            doc.ParseError = null;
            db.ParseJobs.Add(new ParseJob
            {
                Id = Guid.NewGuid(),
                DocId = doc.Id,
                Kind = ParseJobKind.Parse,
                QueuedBy = me.UserId,
                QueuedAt = DateTimeOffset.UtcNow
            });
            queued++;
        }
        await db.SaveChangesAsync(ct);
        await audit.WriteAsync(new AuditEntry("doc.queue_parse", AuditResult.Success,
            UserId: me.UserId, Username: me.Username, CompanyId: me.CompanyId,
            Detail: new { requested = docIds.Count, queued }), ct);
        return queued;
    }

    public async Task ReparseAsync(Guid docId, ChunkStrategy? newStrategy, CancellationToken ct = default)
    {
        var doc = await db.Documents.FindAsync([docId], ct)
            ?? throw new DomainRuleException("DOC_NOT_FOUND", "文档不存在");
        await EnsureNotVirtualAsync(docId, ct);
        await EnsureKbWritableAsync(doc.KbId, ct);
        if (doc.Review != ReviewStatus.Approved)
            throw new DomainRuleException("DOC_NOT_APPROVED", $"「{doc.Title}」还没审核通过，不能解析");
        if (!FileFormats.CanRead(doc.FileName))
            throw new DomainRuleException("DOC_STORED_ONLY", $"{Path.GetExtension(doc.FileName)} 这种格式系统读不了里面的内容，只能存档和下载");
        if (newStrategy is not null) doc.ChunkStrategyOverride = newStrategy;
        doc.ParseStatus = ParseStatus.Queued;
        doc.ParseError = null;
        db.ParseJobs.Add(new ParseJob
        {
            Id = Guid.NewGuid(),
            DocId = doc.Id,
            Kind = ParseJobKind.Reparse,
            QueuedBy = me.UserId,
            QueuedAt = DateTimeOffset.UtcNow
        });
        await db.SaveChangesAsync(ct);
        await audit.WriteAsync(new AuditEntry("doc.reparse", AuditResult.Success,
            UserId: me.UserId, Username: me.Username, CompanyId: me.CompanyId,
            TargetType: "document", TargetId: docId.ToString(), Detail: new { newStrategy }), ct);
    }

    public async Task<int> ReparseAllAsync(CancellationToken ct = default)
    {
        // 共享库归总部、虚拟容器归业务模块、没审核通过的不解析、正在排队或解析的不重复排
        var docs = await db.Documents
            .Where(d => d.Kb!.CompanyId == me.CompanyId && d.Kb.Tier != KnowledgeBaseTier.Shared && d.Review == ReviewStatus.Approved
                        && !d.FileKey.StartsWith("virtual:") && (d.ParseStatus == ParseStatus.Parsed || d.ParseStatus == ParseStatus.Failed))
            .ToListAsync(ct);
        docs = docs.Where(d => FileFormats.CanRead(d.FileName)).ToList();
        var now = DateTimeOffset.UtcNow;
        foreach (var doc in docs)
        {
            doc.ParseStatus = ParseStatus.Queued;
            doc.ParseError = null;
            db.ParseJobs.Add(new ParseJob { Id = Guid.NewGuid(), DocId = doc.Id, Kind = ParseJobKind.Reparse, QueuedBy = me.UserId, QueuedAt = now });
        }
        await db.SaveChangesAsync(ct);
        await audit.WriteAsync(new AuditEntry("doc.reparse_all", AuditResult.Success, UserId: me.UserId, Username: me.Username, CompanyId: me.CompanyId,
            Detail: new { count = docs.Count }), ct);
        return docs.Count;
    }

    public async Task<IReadOnlyList<ChunkRow>> GetChunksAsync(Guid docId, CancellationToken ct = default)
        => await db.Chunks.AsNoTracking()
            .Where(c => c.DocId == docId && c.IsActive)
            .OrderBy(c => c.Seq)
            .Select(c => new ChunkRow(c.Id, c.Seq, c.SectionPath, c.PageNo, c.Bbox, c.Text, c.EmbeddingModel, c.IsActive))
            .ToListAsync(ct);

    public async Task<DocReadResult> ReadForAnswerAsync(Guid docId, int? pageNo, long? aroundChunkId, int maxChunks, CancellationToken ct = default)
    {
        await EnsureDocAccessAsync(docId, "doc.read_denied", ct);
        var doc = await db.Documents.AsNoTracking().Include(d => d.Metadata).FirstAsync(d => d.Id == docId, ct);
        if (doc.ParseStatus != ParseStatus.Parsed || doc.Review != ReviewStatus.Approved)
            throw new DomainRuleException("DOC_NOT_READY", "这份文档还没解析入库，读不了原文");
        maxChunks = Math.Clamp(maxChunks, 1, 12);
        var all = db.Chunks.AsNoTracking().Where(c => c.DocId == docId && c.IsActive);
        var total = await all.CountAsync(ct);
        IQueryable<Chunk> pick;
        if (aroundChunkId is not null && await all.AnyAsync(c => c.Id == aroundChunkId, ct))
        {
            var seq = await all.Where(c => c.Id == aroundChunkId).Select(c => c.Seq).FirstAsync(ct);
            var before = maxChunks / 3;
            pick = all.Where(c => c.Seq >= seq - before).OrderBy(c => c.Seq);
        }
        else if (pageNo is not null)
        {
            // 这一页没有分块（图页、空白页）就从它后面最近的一页起
            var start = await all.Where(c => c.PageNo != null && c.PageNo >= pageNo).OrderBy(c => c.Seq).Select(c => (int?)c.Seq).FirstOrDefaultAsync(ct);
            pick = start is null ? all.OrderBy(c => c.Seq) : all.Where(c => c.Seq >= start).OrderBy(c => c.Seq);
        }
        else pick = all.OrderBy(c => c.Seq);
        var chunks = await pick.Take(maxChunks)
            .Select(c => new ChunkRow(c.Id, c.Seq, c.SectionPath, c.PageNo, c.Bbox, c.Text, c.EmbeddingModel, c.IsActive))
            .ToListAsync(ct);
        return new DocReadResult(doc.Id, doc.Title, doc.FileName, doc.Metadata?.DocCategory, doc.Metadata?.Year,
            doc.Classification, chunks, total);
    }

    public async Task EditChunkAsync(long chunkId, string newText, CancellationToken ct = default)
    {
        if (string.IsNullOrWhiteSpace(newText))
            throw new DomainRuleException("CHUNK_TEXT_EMPTY", "分块内容不能为空；要移除请用删除");
        var chunk = await db.Chunks.FirstOrDefaultAsync(c => c.Id == chunkId, ct)
            ?? throw new DomainRuleException("CHUNK_NOT_FOUND", "分块不存在");
        await EnsureNotVirtualAsync(chunk.DocId, ct);
        await EnsureKbWritableAsync(chunk.KbId, ct);
        chunk.Text = newText;
        chunk.SearchText = ChineseTokenizer.Tokenize(ChunkContext.ForIndex(chunk.Context, newText));
        chunk.Embedding = null; // 仅重算该块向量，不触发整份重解析（FR-1.5）
        chunk.EmbeddingModel = null;
        db.ParseJobs.Add(new ParseJob
        {
            Id = Guid.NewGuid(),
            DocId = chunk.DocId,
            ChunkId = chunk.Id,
            Kind = ParseJobKind.EmbedOnly,
            QueuedBy = me.UserId,
            QueuedAt = DateTimeOffset.UtcNow
        });
        await db.SaveChangesAsync(ct);
        await audit.WriteAsync(new AuditEntry("chunk.edit", AuditResult.Success,
            UserId: me.UserId, Username: me.Username, CompanyId: me.CompanyId,
            TargetType: "chunk", TargetId: chunkId.ToString()), ct);
    }

    public async Task DeleteChunkAsync(long chunkId, CancellationToken ct = default)
    {
        var chunk = await db.Chunks.FirstOrDefaultAsync(c => c.Id == chunkId, ct)
            ?? throw new DomainRuleException("CHUNK_NOT_FOUND", "分块不存在");
        await EnsureNotVirtualAsync(chunk.DocId, ct);
        await EnsureKbWritableAsync(chunk.KbId, ct);
        chunk.IsActive = false;
        await db.SaveChangesAsync(ct);
        await audit.WriteAsync(new AuditEntry("chunk.delete", AuditResult.Success,
            UserId: me.UserId, Username: me.Username, CompanyId: me.CompanyId,
            TargetType: "chunk", TargetId: chunkId.ToString()), ct);
    }

    /// <summary>合并相邻分块（FR-1.5）：同文档、激活态、seq 连续。合并块继承首块的章节与页码。
    /// 校验与改写在同一事务内、行锁保护下进行；合并后整篇 seq 重排，不留空洞——
    /// 否则相邻性检查会把空洞两侧的块永远判为「不相邻」。</summary>
    public async Task<long> MergeChunksAsync(IReadOnlyList<long> chunkIds, CancellationToken ct = default)
    {
        if (chunkIds.Count < 2)
            throw new DomainRuleException("MERGE_NEED_TWO", "合并至少选两块");

        await using var tx = await db.Database.BeginTransactionAsync(ct);
        var ids = chunkIds.ToArray();
        // 行锁后再校验：并发的合并/拆分/删除要么排队要么看到已变化的世界
        var chunks = await db.Chunks
            .FromSqlInterpolated($"SELECT * FROM chunk WHERE id = ANY({ids}) FOR UPDATE")
            .OrderBy(c => c.Seq).ToListAsync(ct);
        if (chunks.Count != chunkIds.Count || chunks.Any(c => !c.IsActive))
            throw new DomainRuleException("MERGE_CHUNK_MISSING", "有分块不存在或已删除");
        if (chunks.Select(c => c.DocId).Distinct().Count() != 1)
            throw new DomainRuleException("MERGE_CROSS_DOC", "只能合并同一文档内的分块");
        for (var i = 1; i < chunks.Count; i++)
            if (chunks[i].Seq != chunks[i - 1].Seq + 1)
                throw new DomainRuleException("MERGE_NOT_ADJACENT", "只能合并 seq 连续的相邻分块");
        await EnsureNotVirtualAsync(chunks[0].DocId, ct);
        await EnsureKbWritableAsync(chunks[0].KbId, ct);

        var head = chunks[0];
        var removed = chunks.Count - 1;
        head.Text = string.Join("\n", chunks.Select(c => c.Text));
        head.SearchText = ChineseTokenizer.Tokenize(ChunkContext.ForIndex(head.Context, head.Text));
        head.Embedding = null;
        head.EmbeddingModel = null;
        db.Chunks.RemoveRange(chunks.Skip(1));
        db.ParseJobs.Add(new ParseJob
        {
            Id = Guid.NewGuid(), DocId = head.DocId, ChunkId = head.Id,
            Kind = ParseJobKind.EmbedOnly, QueuedBy = me.UserId, QueuedAt = DateTimeOffset.UtcNow
        });
        await db.SaveChangesAsync(ct);
        // 后续块前移补洞（被删块之后的所有块）
        await db.Chunks.Where(c => c.DocId == head.DocId && c.Seq > head.Seq + removed)
            .ExecuteUpdateAsync(u => u.SetProperty(c => c.Seq, c => c.Seq - removed), ct);
        await tx.CommitAsync(ct);
        await audit.WriteAsync(new AuditEntry("chunk.merge", AuditResult.Success,
            UserId: me.UserId, Username: me.Username, CompanyId: me.CompanyId,
            TargetType: "chunk", TargetId: head.Id.ToString(), Detail: new { merged = chunkIds }), ct);
        return head.Id;
    }

    /// <summary>拆分单块（FR-1.5）：按字符偏移切开，后续分块 seq 顺延，各新块逐块重算向量。</summary>
    public async Task<IReadOnlyList<long>> SplitChunkAsync(long chunkId, IReadOnlyList<int> offsets, CancellationToken ct = default)
    {
        await using var tx = await db.Database.BeginTransactionAsync(ct);
        // 行锁内取最新值：并发的另一个结构编辑改过 Seq/Text 后，这里拿到的才是真实基准
        var chunk = (await db.Chunks
                .FromSqlInterpolated($"SELECT * FROM chunk WHERE id = {chunkId} AND is_active FOR UPDATE")
                .ToListAsync(ct)).FirstOrDefault()
            ?? throw new DomainRuleException("CHUNK_NOT_FOUND", "分块不存在");
        await EnsureNotVirtualAsync(chunk.DocId, ct);
        await EnsureKbWritableAsync(chunk.KbId, ct);
        IReadOnlyList<string> parts;
        try { parts = ChunkSplitter.Split(chunk.Text, offsets); }
        catch (ArgumentException ex) { throw new DomainRuleException("SPLIT_INVALID", ex.Message); }

        // 后续块 seq 让位
        await db.Chunks.Where(c => c.DocId == chunk.DocId && c.IsActive && c.Seq > chunk.Seq)
            .ExecuteUpdateAsync(s => s.SetProperty(c => c.Seq, c => c.Seq + parts.Count - 1), ct);

        chunk.Text = parts[0];
        chunk.SearchText = ChineseTokenizer.Tokenize(ChunkContext.ForIndex(chunk.Context, parts[0]));
        chunk.Embedding = null;
        chunk.EmbeddingModel = null;
        var newChunks = new List<Chunk>();
        for (var i = 1; i < parts.Count; i++)
        {
            newChunks.Add(new Chunk
            {
                DocId = chunk.DocId, KbId = chunk.KbId, Classification = chunk.Classification,
                Seq = chunk.Seq + i, SectionPath = chunk.SectionPath, PageNo = chunk.PageNo,
                Text = parts[i], Context = chunk.Context, SearchText = ChineseTokenizer.Tokenize(ChunkContext.ForIndex(chunk.Context, parts[i])),
                ParseVersion = chunk.ParseVersion, CreatedAt = DateTimeOffset.UtcNow
            });
        }
        db.Chunks.AddRange(newChunks);
        await db.SaveChangesAsync(ct);

        var ids = new List<long> { chunk.Id };
        ids.AddRange(newChunks.Select(c => c.Id));
        foreach (var id in ids)
            db.ParseJobs.Add(new ParseJob
            {
                Id = Guid.NewGuid(), DocId = chunk.DocId, ChunkId = id,
                Kind = ParseJobKind.EmbedOnly, QueuedBy = me.UserId, QueuedAt = DateTimeOffset.UtcNow
            });
        await db.SaveChangesAsync(ct);
        await tx.CommitAsync(ct);
        await audit.WriteAsync(new AuditEntry("chunk.split", AuditResult.Success,
            UserId: me.UserId, Username: me.Username, CompanyId: me.CompanyId,
            TargetType: "chunk", TargetId: chunkId.ToString(), Detail: new { parts = parts.Count }), ct);
        return ids;
    }

    /// <summary>批量修正元数据（FR-3.6）：历史资料归集阶段的集中整理。受控字段仍走词表校验。</summary>
    public async Task<int> BatchUpdateMetadataAsync(MetadataBatchFilter filter, MetadataBatchSet set, CancellationToken ct = default)
    {
        if (filter.KbId is null && string.IsNullOrWhiteSpace(filter.CustomerName) &&
            string.IsNullOrWhiteSpace(filter.DocCategory) && filter.Year is null &&
            string.IsNullOrWhiteSpace(filter.DeviceType))
            throw new DomainRuleException("BATCH_FILTER_EMPTY", "批量修正必须至少给一个筛选条件，不允许全库改写");
        var hasSet = !string.IsNullOrWhiteSpace(set.CustomerName) || !string.IsNullOrWhiteSpace(set.DeviceType) ||
                     !string.IsNullOrWhiteSpace(set.DocCategory) || set.Year is not null ||
                     !string.IsNullOrWhiteSpace(set.ProjectNo);
        if (!hasSet)
            throw new DomainRuleException("BATCH_SET_EMPTY", "没有要写入的值");
        if (!string.IsNullOrWhiteSpace(set.DeviceType) && !await vocab.IsValidAsync(VocabKeys.DeviceType, set.DeviceType, ct))
            throw new DomainRuleException("META_DEVICE_TYPE", $"设备类型「{set.DeviceType}」不在受控词表中");
        if (!string.IsNullOrWhiteSpace(set.DocCategory) && !await vocab.IsValidAsync(VocabKeys.DocCategory, set.DocCategory, ct))
            throw new DomainRuleException("META_DOC_CATEGORY", $"文档类别「{set.DocCategory}」不在受控词表中");
        if (!string.IsNullOrWhiteSpace(set.ProjectNo) && !await db.Projects.AnyAsync(p => p.ProjectNo == set.ProjectNo, ct))
            throw new DomainRuleException("META_PROJECT_NOT_FOUND", $"项目编号 {set.ProjectNo} 不在台账中");

        var q = db.DocMetadatas.AsQueryable();
        // 共享库元数据由总部下发，本地批改不触碰（FR-2.2）
        if (!node.Value.IsHeadquarters)
            q = q.Where(m => db.Documents.Any(d => d.Id == m.DocumentId &&
                db.KnowledgeBases.Any(k => k.Id == d.KbId && k.Tier != KnowledgeBaseTier.Shared)));
        if (filter.KbId is not null)
            q = q.Where(m => db.Documents.Any(d => d.Id == m.DocumentId && d.KbId == filter.KbId));
        if (!string.IsNullOrWhiteSpace(filter.CustomerName)) q = q.Where(m => m.CustomerName == filter.CustomerName);
        if (!string.IsNullOrWhiteSpace(filter.DocCategory)) q = q.Where(m => m.DocCategory == filter.DocCategory);
        if (filter.Year is not null) q = q.Where(m => m.Year == filter.Year);
        if (!string.IsNullOrWhiteSpace(filter.DeviceType)) q = q.Where(m => m.DeviceType == filter.DeviceType);

        var rows = await q.ToListAsync(ct);
        foreach (var m in rows)
        {
            if (!string.IsNullOrWhiteSpace(set.CustomerName)) m.CustomerName = set.CustomerName;
            if (!string.IsNullOrWhiteSpace(set.DeviceType)) m.DeviceType = set.DeviceType;
            if (!string.IsNullOrWhiteSpace(set.DocCategory)) m.DocCategory = set.DocCategory;
            if (set.Year is not null) m.Year = set.Year.Value;
            if (!string.IsNullOrWhiteSpace(set.ProjectNo)) m.ProjectNo = set.ProjectNo;
        }
        await db.SaveChangesAsync(ct);
        await audit.WriteAsync(new AuditEntry("meta.batch_update", AuditResult.Success,
            UserId: me.UserId, Username: me.Username, CompanyId: me.CompanyId,
            Detail: new { filter, set, affected = rows.Count }), ct);
        return rows.Count;
    }

    public async Task<(Stream Content, string FileName, string ContentType)> DownloadAsync(Guid docId, CancellationToken ct = default)
    {
        var doc = await db.Documents.AsNoTracking().Include(d => d.Kb)
            .FirstOrDefaultAsync(d => d.Id == docId, ct)
            ?? throw new DomainRuleException("DOC_NOT_FOUND", "文档不存在");

        // 下载口与检索 SQL 同一套过滤（FR-4.4：密级、公司归属与数据范围三项同过）：
        // 检索挡住的东西，换个接口不能就拿得到。
        var deny = DownloadDenyReason(doc);
        if (deny == "not_reviewed" && (await org.ScopeAsync(ct)).Covers(doc.UploadedById)) deny = null; // 审批人要下原件看全文才能审
        deny ??= await VisibilityDenyAsync(doc, ct);
        if (deny is not null)
        {
            await audit.WriteAsync(new AuditEntry("doc.download", AuditResult.Denied,
                UserId: me.UserId, Username: me.Username, CompanyId: me.CompanyId,
                TargetType: "document", TargetId: docId.ToString(),
                Detail: new { reason = deny }), ct);
            throw new ForbiddenException("FORBIDDEN_DOCUMENT", "你没有查看该文档的权限。本次请求已被记录。");
        }

        if (doc.FileKey.StartsWith("virtual:", StringComparison.Ordinal))
            throw new DomainRuleException("VIRTUAL_DOC_NO_FILE", "该条目由业务模块自动维护，没有可下载的原始文件");

        var stream = await storage.OpenAsync(doc.FileKey, ct);
        await audit.WriteAsync(new AuditEntry("doc.download", AuditResult.Success,
            UserId: me.UserId, Username: me.Username, CompanyId: me.CompanyId,
            TargetType: "document", TargetId: docId.ToString()), ct);
        return (stream, doc.FileName, doc.ContentType);
    }

    public async Task<IReadOnlyList<DocImageRow>> ListImagesAsync(Guid docId, CancellationToken ct = default)
    {
        await EnsureDocAccessAsync(docId, "doc.images", ct);
        return await db.DocImages.AsNoTracking()
            .Where(i => i.DocId == docId).OrderBy(i => i.Seq)
            .Select(i => new DocImageRow(i.Id, i.Caption, i.PageNo, i.Bbox, i.Seq))
            .ToListAsync(ct);
    }

    public async Task<(Stream Content, string ContentType)> OpenImageAsync(Guid docId, long imageId, CancellationToken ct = default)
    {
        await EnsureDocAccessAsync(docId, "doc.image_view", ct);
        var img = await db.DocImages.AsNoTracking()
            .FirstOrDefaultAsync(i => i.Id == imageId && i.DocId == docId, ct)
            ?? throw new DomainRuleException("IMAGE_NOT_FOUND", "图片不存在");
        return (await storage.OpenAsync(img.FileKey, ct), img.ContentType);
    }

    public async Task DeleteDocumentAsync(Guid docId, CancellationToken ct = default)
    {
        var doc = await db.Documents.Include(d => d.Kb)
            .FirstOrDefaultAsync(d => d.Id == docId, ct)
            ?? throw new DomainRuleException("DOC_NOT_FOUND", "文档不存在");
        if (doc.Kb!.Tier == KnowledgeBaseTier.Shared && !node.Value.IsHeadquarters)
            throw new DomainRuleException("SHARED_KB_READONLY",
                "共享库内容由总部下发，本地不能直接删除——由总部撤回后随同步移除（FR-2.2）");
        if (doc.FileKey.StartsWith("virtual:", StringComparison.Ordinal))
            throw new DomainRuleException("VIRTUAL_DOC_NO_DELETE",
                "该条目由业务模块自动维护（故障案例等），请在对应模块中处理");
        if (await db.ParseJobs.AnyAsync(j => j.DocId == docId && j.Status == JobStatus.Running, ct))
            throw new DomainRuleException("DOC_PARSING", "该文档正在解析中，等本轮结束或失败后再删除");

        // 存储文件先收集后删：数据库行（分块/图片/元数据/任务）随文档级联删除
        var fileKeys = new List<string> { doc.FileKey };
        fileKeys.AddRange(await db.DocImages.Where(i => i.DocId == docId).Select(i => i.FileKey).ToListAsync(ct));
        var title = doc.Title;
        db.Documents.Remove(doc);
        await db.SaveChangesAsync(ct);
        foreach (var key in fileKeys)
            try { await storage.DeleteAsync(key, ct); } catch (IOException) { /* 孤儿文件不挡删除 */ }

        await audit.WriteAsync(new AuditEntry("doc.delete", AuditResult.Success,
            UserId: me.UserId, Username: me.Username, CompanyId: me.CompanyId,
            TargetType: "document", TargetId: docId.ToString(),
            Detail: new { title, kb = doc.Kb!.Name, files = fileKeys.Count }), ct);
    }

    /// <summary>图片口与下载口同一套过滤（FR-4.4）：检索挡住的东西，换个接口不能就拿得到。</summary>
    private async Task EnsureDocAccessAsync(Guid docId, string action, CancellationToken ct)
    {
        var doc = await db.Documents.AsNoTracking().Include(d => d.Kb)
            .FirstOrDefaultAsync(d => d.Id == docId, ct)
            ?? throw new DomainRuleException("DOC_NOT_FOUND", "文档不存在");
        var deny = DownloadDenyReason(doc);
        if (deny == "not_reviewed" && (await org.ScopeAsync(ct)).Covers(doc.UploadedById)) deny = null; // 审批人要看原文才能审
        deny ??= await VisibilityDenyAsync(doc, ct);
        if (deny is null) return;
        await audit.WriteAsync(new AuditEntry(action, AuditResult.Denied,
            UserId: me.UserId, Username: me.Username, CompanyId: me.CompanyId,
            TargetType: "document", TargetId: docId.ToString(),
            Detail: new { reason = deny }), ct);
        throw new ForbiddenException("FORBIDDEN_DOCUMENT", "你没有查看该文档的权限。本次请求已被记录。");
    }

    /// <summary>资料夹里的资料：只有本人和主管（或本部门）能打开；资料管理员管资料要看，放行。</summary>
    private async Task<string?> VisibilityDenyAsync(Document doc, CancellationToken ct)
    {
        if (doc.Visibility == DocVisibility.Company || doc.UploadedById == me.UserId || me.Permissions.Contains(PermissionKeys.CorpusManage)) return null;
        var shared = doc.Visibility == DocVisibility.Departments
            ? await db.DocShares.AsNoTracking().Where(s => s.DocumentId == doc.Id).Select(s => s.DepartmentId).ToListAsync(ct) : null;
        return (await access.ViewerAsync(ct)).CanSee(doc.Visibility, doc.UploadedById, shared) ? null : "visibility";
    }

    /// <summary>下载拒绝原因（进审计详情）；null 为放行。对外消息统一模糊，不泄露文档属性。</summary>
    private string? DownloadDenyReason(Document doc)
    {
        if (doc.IsWithdrawn)
            return "withdrawn"; // 撤回即停止对外可见（FR-2.4/2.6）
        // 自己上传的：自己总能打开（资料夹里预览、下载自己的文件，不管审没审、开没开「只开资料夹」）
        if (doc.UploadedById == me.UserId && doc.Kb?.CompanyId == me.CompanyId)
            return null;
        // 还没审核通过的上传：只有上传人自己和语料管理员能打开
        if (doc.Review != ReviewStatus.Approved && doc.UploadedById != me.UserId
            && !me.Permissions.Contains(PermissionKeys.CorpusManage))
            return "not_reviewed";
        if (!me.Classifications.Contains(doc.Classification))
            return "classification_out_of_scope";
        var kb = doc.Kb!;
        // 公司归属：私有库与公开库属本公司；共享库属集团
        if (kb.Tier != KnowledgeBaseTier.Shared && kb.CompanyId != me.CompanyId)
            return "company_out_of_scope";
        // 数据范围（表 3-1）：总部审核人无任何私有库通道；仅公开权限的角色（客户）只可及公开库
        if (kb.Tier == KnowledgeBaseTier.Private && me.RoleCode == RoleCodes.HqReviewer)
            return "reviewer_no_private_access";
        // 能交资料的就是内部员工（客户没有这项）：开着「只开资料夹」时内部问答权限被收掉，不能因此打不开内部资料
        var hasInternalScope = me.Permissions.Contains(PermissionKeys.QaInternal) ||
                               me.Permissions.Contains(PermissionKeys.CorpusUpload) ||
                               me.Permissions.Contains(PermissionKeys.CorpusManage) ||
                               me.Permissions.Contains(PermissionKeys.KbManage);
        if (kb.Tier != KnowledgeBaseTier.Public && !hasInternalScope)
            return "tier_out_of_scope"; // 客户拿到 docId 也下不了私有库里密级标公开的未发布文档
        return null;
    }

    internal static string ClassificationName(Classification c) => c switch
    {
        Classification.Confidential => "机密",
        Classification.Internal => "内部",
        _ => "公开"
    };
}

/// <summary>受控词表键（FR-3.2）。</summary>
public static class VocabKeys
{
    public const string DeviceType = "device_type";
    public const string DocCategory = "doc_category";
    public const string CustomerName = "customer_name";
    public const string TermDomain = "term_domain";
}
