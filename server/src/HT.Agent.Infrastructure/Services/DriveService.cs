using HT.Agent.Application.Abstractions;
using HT.Agent.Application.Logic;
using HT.Agent.Domain;
using HT.Agent.Domain.Entities;
using HT.Agent.Infrastructure.Persistence;
using Microsoft.EntityFrameworkCore;

namespace HT.Agent.Infrastructure.Services;

/// <summary>
/// 资料夹（见 IDriveService）。上传走员工上传那条路（内部资料库、内部密级、交部门主管审；主管自己传的直接通过），
/// 再记上在哪个文件夹、谁能查（默认只有本人和主管）、第几版。删了进「最近删除」同时下架，30 天后彻底删掉；找回要重新审。
/// </summary>
public class DriveService(
    AppDbContext db, ICorpusReviewService review, IDocumentService docs, IOrgService org, IVocabService vocab,
    IAuditWriter audit, ICurrentUser me, IDocAccess access) : IDriveService
{
    private const int TrashDays = 30;
    private ApprovalScope? scope;

    private async Task<ApprovalScope> ScopeAsync(CancellationToken ct) => scope ??= await org.ScopeAsync(ct);

    // ── 能看谁的 ─────────────────────────────────────────
    private async Task EnsureBrowseAsync(Guid ownerId, CancellationToken ct)
    {
        if (ownerId == me.UserId) return;
        var s = await ScopeAsync(ct);
        var sameCompany = await db.Users.AsNoTracking().AnyAsync(u => u.Id == ownerId && u.CompanyId == me.CompanyId, ct);
        if (sameCompany && s.Covers(ownerId)) return;
        await audit.WriteAsync(new AuditEntry("drive.browse", AuditResult.Denied, UserId: me.UserId, Username: me.Username,
            CompanyId: me.CompanyId, TargetType: "user", TargetId: ownerId.ToString()), ct);
        throw new ForbiddenException("FORBIDDEN_DRIVE", "你不能看这个人的资料夹。本次请求已被记录。");
    }

    /// <summary>这个人资料夹里现在的文件：没删、没被新版本替换；有新版本还在审的，只显示新版本。</summary>
    private IQueryable<Document> LiveOf(Guid ownerId) =>
        db.Documents.AsNoTracking().Where(d => d.InDrive && d.UploadedById == ownerId && d.DeletedAt == null && d.SupersededAt == null
            && !db.Documents.Any(n => n.ReplacesId == d.Id && n.DeletedAt == null && n.SupersededAt == null));

    private IQueryable<DriveFileRow> Rows(IQueryable<Document> q) => q.Select(d => new DriveFileRow(
        d.Id, d.FolderId, d.Title, d.FileName, d.FileSize, d.UploadedAt,
        d.Metadata == null ? null : d.Metadata.DocCategory,
        d.Metadata == null ? null : d.Metadata.CustomerName,
        d.Review, d.ReviewNote, d.ReviewedAt,
        db.Users.Where(u => u.Id == d.ReviewedById).Select(u => u.DisplayName).FirstOrDefault(),
        d.ParseStatus, d.ParseError, d.Visibility, d.Classification, d.Version,
        d.ReplacesId != null && db.Documents.Any(o => o.Id == d.ReplacesId && o.Review == ReviewStatus.Approved
            && o.SupersededAt == null && o.DeletedAt == null),
        d.DeletedAt, null, null));

    /// <summary>「指定部门」的文件补上分享给了哪些部门。</summary>
    private async Task<List<DriveFileRow>> WithSharesAsync(List<DriveFileRow> rows, CancellationToken ct)
    {
        var ids = rows.Where(r => r.Visibility == DocVisibility.Departments).Select(r => r.Id).ToList();
        if (ids.Count == 0) return rows;
        var map = await SharesOfAsync(ids, ct);
        return rows.Select(r => map.TryGetValue(r.Id, out var s) ? r with { ShareDepts = s } : r).ToList();
    }

    private async Task<Dictionary<Guid, IReadOnlyList<ShareDept>>> SharesOfAsync(List<Guid> docIds, CancellationToken ct)
        => (await db.DocShares.AsNoTracking().Where(s => docIds.Contains(s.DocumentId))
                .Join(db.Departments, s => s.DepartmentId, d => d.Id, (s, d) => new { s.DocumentId, d.Id, d.Name, d.SortOrder }).ToListAsync(ct))
            .GroupBy(x => x.DocumentId)
            .ToDictionary(g => g.Key, g => (IReadOnlyList<ShareDept>)g.OrderBy(x => x.SortOrder).ThenBy(x => x.Name).Select(x => new ShareDept(x.Id, x.Name)).ToList());

    /// <summary>定分享范围（上传人自己定，不用审，立刻生效）：「指定部门」要至少选一个本公司的部门。</summary>
    private async Task SetShareAsync(Document doc, DocVisibility visibility, IReadOnlyList<Guid>? deptIds, CancellationToken ct)
    {
        var ids = (deptIds ?? []).Distinct().ToList();
        if (visibility == DocVisibility.Departments)
        {
            if (ids.Count == 0) throw new DomainRuleException("SHARE_DEPTS_REQUIRED", "选「指定部门」要至少选一个部门");
            var known = await db.Departments.AsNoTracking().CountAsync(d => ids.Contains(d.Id) && d.CompanyId == me.CompanyId, ct);
            if (known != ids.Count) throw new DomainRuleException("SHARE_DEPT_NOT_FOUND", "选的部门有的不存在了，刷新页面重新选");
        }
        else ids = [];
        var old = await db.DocShares.Where(s => s.DocumentId == doc.Id).ToListAsync(ct);
        db.DocShares.RemoveRange(old.Where(o => !ids.Contains(o.DepartmentId)));
        foreach (var id in ids.Where(id => old.All(o => o.DepartmentId != id)))
            db.DocShares.Add(new DocShare { DocumentId = doc.Id, DepartmentId = id });
        doc.Visibility = visibility;
    }

    // ── 左边那棵树 ───────────────────────────────────────
    public async Task<DrivePeople> PeopleAsync(CancellationToken ct = default)
    {
        var s = await ScopeAsync(ct);
        var self = await db.Users.AsNoTracking().Where(u => u.Id == me.UserId)
            .Select(u => new { u.DisplayName, u.DepartmentId }).FirstAsync(ct);
        var deptNames = await db.Departments.AsNoTracking().Where(d => d.CompanyId == me.CompanyId)
            .Select(d => new { d.Id, d.Name, d.SortOrder }).ToListAsync(ct);

        List<Guid> visible = s.All
            ? await db.Users.AsNoTracking().Where(u => u.CompanyId == me.CompanyId && u.IsActive && u.Kind == UserKind.Employee && u.Id != me.UserId)
                .Select(u => u.Id).ToListAsync(ct)
            : s.UserIds.ToList();
        var counted = visible.Append(me.UserId).ToList();
        var pending = await db.Documents.AsNoTracking()
            .Where(d => d.InDrive && d.Review == ReviewStatus.Pending && d.DeletedAt == null && counted.Contains(d.UploadedById))
            .GroupBy(d => d.UploadedById).Select(g => new { g.Key, N = g.Count() }).ToDictionaryAsync(x => x.Key, x => x.N, ct);
        var people = await db.Users.AsNoTracking().Where(u => visible.Contains(u.Id) && u.IsActive)
            .Select(u => new { u.Id, u.DisplayName, u.DepartmentId }).ToListAsync(ct);

        var groups = people.GroupBy(p => p.DepartmentId)
            .Select(g =>
            {
                var d = deptNames.FirstOrDefault(x => x.Id == g.Key);
                return new { Sort = d?.SortOrder ?? int.MaxValue, Group = new DriveGroup(g.Key, d?.Name ?? "未分部门",
                    g.OrderBy(p => p.DisplayName).Select(p => new DrivePerson(p.Id, p.DisplayName, pending.GetValueOrDefault(p.Id))).ToList()) };
            })
            .OrderBy(x => x.Sort).ThenBy(x => x.Group.DeptName).Select(x => x.Group).ToList();

        var approver = await org.ApproverForAsync(me.UserId, ct);
        return new DrivePeople(new DrivePerson(me.UserId, self.DisplayName, pending.GetValueOrDefault(me.UserId)),
            deptNames.FirstOrDefault(d => d.Id == self.DepartmentId)?.Name,
            approver.AutoApprove, approver.ApproverName, s.IsApprover, groups, self.DepartmentId);
    }

    // ── 文件夹 ───────────────────────────────────────────
    public async Task<IReadOnlyList<DriveFolderRow>> FoldersAsync(Guid ownerId, CancellationToken ct = default)
    {
        await EnsureBrowseAsync(ownerId, ct);
        return await FolderRowsAsync(ownerId, ct);
    }

    private async Task<List<DriveFolderRow>> FolderRowsAsync(Guid ownerId, CancellationToken ct)
    {
        var folders = await db.DocFolders.AsNoTracking().Where(f => f.OwnerId == ownerId).ToListAsync(ct);
        var counts = await LiveOf(ownerId).Where(d => d.FolderId != null)
            .GroupBy(d => d.FolderId!.Value)
            .Select(g => new { g.Key, N = g.Count(), P = g.Count(d => d.Review == ReviewStatus.Pending) })
            .ToDictionaryAsync(x => x.Key, x => (x.N, x.P), ct);
        return folders.OrderBy(f => f.Name, StringComparer.Ordinal)
            .Select(f => new DriveFolderRow(f.Id, f.ParentId, f.Name, counts.GetValueOrDefault(f.Id).N, counts.GetValueOrDefault(f.Id).P))
            .ToList();
    }

    public async Task<DriveListing> ListAsync(Guid ownerId, Guid? folderId, string? search, CancellationToken ct = default)
    {
        await EnsureBrowseAsync(ownerId, ct);
        var ownerName = await db.Users.AsNoTracking().Where(u => u.Id == ownerId).Select(u => u.DisplayName).FirstAsync(ct);
        var folders = await FolderRowsAsync(ownerId, ct);
        var q = (search ?? "").Trim();
        if (q.Length > 0)
        {
            var like = "%" + q.Replace("\\", "\\\\").Replace("%", "\\%").Replace("_", "\\_") + "%";
            var files = await Rows(LiveOf(ownerId).Where(d => EF.Functions.ILike(d.FileName, like))
                .OrderByDescending(d => d.UploadedAt).Take(200)).ToListAsync(ct);
            var byId = folders.ToDictionary(f => f.Id);
            return new DriveListing(ownerId, ownerName, ownerId == me.UserId,
                folders.Where(f => f.Name.Contains(q, StringComparison.OrdinalIgnoreCase)).ToList(),
                await WithSharesAsync(files.Select(f => f with { FolderPath = PathOf(f.FolderId, byId) }).ToList(), ct));
        }
        if (folderId is not null && folders.All(f => f.Id != folderId))
            throw new DomainRuleException("FOLDER_NOT_FOUND", "文件夹不存在，可能已经删了");
        var list = await Rows(LiveOf(ownerId).Where(d => d.FolderId == folderId).OrderByDescending(d => d.UploadedAt)).ToListAsync(ct);
        return new DriveListing(ownerId, ownerName, ownerId == me.UserId, folders.Where(f => f.ParentId == folderId).ToList(), await WithSharesAsync(list, ct));
    }

    private static string? PathOf(Guid? folderId, Dictionary<Guid, DriveFolderRow> byId)
    {
        var parts = new List<string>();
        for (var id = folderId; id is not null && byId.TryGetValue(id.Value, out var f) && parts.Count < 20; id = f.ParentId)
            parts.Insert(0, f.Name);
        return parts.Count == 0 ? null : string.Join(" / ", parts);
    }

    private static string CleanName(string? name, int max, string what)
    {
        var n = new string((name ?? "").Trim().Where(c => c is not ('/' or '\\' or '\0') && !char.IsControl(c)).ToArray()).Trim();
        if (n.Length == 0 || n is "." or "..") throw new DomainRuleException("NAME_REQUIRED", $"{what}名字不能是空的");
        return n.Length > max ? n[..max] : n;
    }

    private async Task<DocFolder> MyFolderAsync(Guid id, CancellationToken ct)
        => await db.DocFolders.FirstOrDefaultAsync(f => f.Id == id && f.OwnerId == me.UserId, ct)
           ?? throw new DomainRuleException("FOLDER_NOT_FOUND", "文件夹不存在，可能已经删了");

    private async Task EnsureFolderNameFreeAsync(Guid? parentId, string name, Guid? self, CancellationToken ct)
    {
        var lower = name.ToLower();
        if (await db.DocFolders.AnyAsync(f => f.OwnerId == me.UserId && f.ParentId == parentId && f.Id != self && f.Name.ToLower() == lower, ct))
            throw new DomainRuleException("FOLDER_NAME_TAKEN", $"这里已经有叫「{name}」的文件夹了");
    }

    public async Task<DriveFolderRow> CreateFolderAsync(Guid? parentId, string name, CancellationToken ct = default)
    {
        name = CleanName(name, 60, "文件夹");
        if (parentId is not null) await MyFolderAsync(parentId.Value, ct);
        await EnsureFolderNameFreeAsync(parentId, name, null, ct);
        var f = new DocFolder { Id = Guid.NewGuid(), OwnerId = me.UserId, ParentId = parentId, Name = name, CreatedAt = DateTimeOffset.UtcNow };
        db.DocFolders.Add(f);
        await db.SaveChangesAsync(ct);
        return new DriveFolderRow(f.Id, f.ParentId, f.Name, 0, 0);
    }

    public async Task UpdateFolderAsync(Guid id, string? name, Guid? parentId, bool toRoot, CancellationToken ct = default)
    {
        var f = await MyFolderAsync(id, ct);
        var parent = f.ParentId;
        if (toRoot) parent = null;
        else if (parentId is not null && parentId != f.ParentId)
        {
            await MyFolderAsync(parentId.Value, ct);
            // 不能挪进自己或自己下面的文件夹
            var mine = await db.DocFolders.AsNoTracking().Where(x => x.OwnerId == me.UserId).ToDictionaryAsync(x => x.Id, x => x.ParentId, ct);
            for (Guid? p = parentId; p is not null; p = mine.GetValueOrDefault(p.Value))
                if (p == id) throw new DomainRuleException("FOLDER_MOVE_INTO_SELF", "不能把文件夹挪进它自己里面");
            parent = parentId;
        }
        var newName = name is null ? f.Name : CleanName(name, 60, "文件夹");
        if (newName != f.Name || parent != f.ParentId) await EnsureFolderNameFreeAsync(parent, newName, f.Id, ct);
        f.Name = newName;
        f.ParentId = parent;
        await db.SaveChangesAsync(ct);
    }

    public async Task<int> DeleteFolderAsync(Guid id, CancellationToken ct = default)
    {
        await MyFolderAsync(id, ct);
        var all = await db.DocFolders.Where(x => x.OwnerId == me.UserId).ToListAsync(ct);
        var gone = new HashSet<Guid> { id };
        for (var added = true; added;)
        {
            added = false;
            foreach (var f in all.Where(f => f.ParentId is not null && gone.Contains(f.ParentId.Value) && !gone.Contains(f.Id)))
                added = gone.Add(f.Id);
        }
        var now = DateTimeOffset.UtcNow;
        var files = await db.Documents.Where(d => d.InDrive && d.UploadedById == me.UserId && d.FolderId != null && gone.Contains(d.FolderId.Value)).ToListAsync(ct);
        var trashed = 0;
        foreach (var d in files)
        {
            d.FolderId = null;
            if (d.DeletedAt is not null || d.SupersededAt is not null) continue;
            d.DeletedAt = now;
            d.IsWithdrawn = true;
            trashed++;
        }
        db.DocFolders.RemoveRange(all.Where(f => gone.Contains(f.Id)));
        await db.SaveChangesAsync(ct);
        await audit.WriteAsync(new AuditEntry("drive.folder_delete", AuditResult.Success, UserId: me.UserId, Username: me.Username,
            CompanyId: me.CompanyId, TargetType: "folder", TargetId: id.ToString(), Detail: new { folders = gone.Count, files = trashed }), ct);
        return trashed;
    }

    // ── 文件 ─────────────────────────────────────────────
    private async Task<Document> MyLiveFileAsync(Guid id, CancellationToken ct)
        => await db.Documents.Include(d => d.Metadata)
               .FirstOrDefaultAsync(d => d.Id == id && d.InDrive && d.UploadedById == me.UserId && d.DeletedAt == null && d.SupersededAt == null, ct)
           ?? throw new DomainRuleException("DOC_NOT_FOUND", "文件不存在，可能已经删了");

    private async Task<List<string>> TakenNamesAsync(Guid? folderId, Guid? except, CancellationToken ct)
        => await LiveOf(me.UserId).Where(d => d.FolderId == folderId && d.Id != except).Select(d => d.FileName).ToListAsync(ct);

    public async Task<DriveFileRow> UploadAsync(DriveUpload req, Stream content, CancellationToken ct = default)
    {
        var name = CleanName(Path.GetFileName(req.FileName ?? ""), 160, "文件");
        Document? old = null;
        var folderId = req.FolderId;
        if (req.ReplaceId is not null)
        {
            old = await MyLiveFileAsync(req.ReplaceId.Value, ct);
            folderId = old.FolderId;
            // 新版本就用原来的名字（扩展名变了按新的）
            name = Path.GetExtension(name).Equals(Path.GetExtension(old.FileName), StringComparison.OrdinalIgnoreCase)
                ? old.FileName : Path.GetFileNameWithoutExtension(old.FileName) + Path.GetExtension(name);
        }
        else
        {
            if (folderId is not null) await MyFolderAsync(folderId.Value, ct);
            var taken = await TakenNamesAsync(folderId, null, ct);
            if (taken.Contains(name, StringComparer.OrdinalIgnoreCase))
            {
                if (!req.AsCopy) throw new DomainRuleException("NAME_TAKEN", $"这个文件夹里已经有「{name}」了：当新版本，还是另存一份？");
                name = DriveGuess.Copy(name, taken);
            }
        }

        // 资料类型、客户、设备、年份：新版本沿用旧版的；新文件按文件名先猜好（猜错了在列表里改，主管审核时也能改）
        string category, customer, device;
        int year;
        if (old?.Metadata is { } m)
            (category, customer, device, year) = (m.DocCategory, m.CustomerName, m.DeviceType, m.Year);
        else
        {
            var cats = (await vocab.ListAsync(VocabKeys.DocCategory, ct)).Where(v => v.IsActive).Select(v => v.Value).ToList();
            var devices = (await vocab.ListAsync(VocabKeys.DeviceType, ct)).Where(v => v.IsActive).ToList();
            var customers = (await vocab.ListAsync(VocabKeys.CustomerName, ct)).Where(v => v.IsActive).ToList();
            category = DriveGuess.Category(name, cats);
            device = DriveGuess.Pick(name, devices.Select(v => (v.Value, v.Aliases)))
                     ?? (devices.Any(v => v.Value == "通用") ? "通用" : devices.FirstOrDefault()?.Value ?? "通用");
            customer = DriveGuess.Pick(name, customers.Select(v => (v.Value, v.Aliases))) ?? "未注明客户";
            year = DriveGuess.Year(name, DateTimeOffset.Now.Year);
        }

        var result = await review.UploadMineAsync(new UploadDocumentRequest(
            Guid.Empty, name, string.IsNullOrWhiteSpace(req.ContentType) ? "application/octet-stream" : req.ContentType, req.FileSize,
            Classification.Internal, null, customer, year, device, category, null,
            OwnerId: null, DocVersion: null, EffectiveDate: null, Title: Path.GetFileNameWithoutExtension(name), Unlinked: true), [], content, ct);

        var doc = await db.Documents.FirstAsync(d => d.Id == result.DocId, ct);
        doc.InDrive = true;
        doc.FolderId = folderId;
        // 谁能查到：这次选的；没选的话新版本沿用旧版，新文件只有本人和主管
        var shareIds = req.ShareDeptIds;
        if (req.Visibility is null && old?.Visibility == DocVisibility.Departments)
            shareIds = await db.DocShares.AsNoTracking().Where(s => s.DocumentId == old.Id).Select(s => s.DepartmentId).ToListAsync(ct);
        await SetShareAsync(doc, req.Visibility ?? old?.Visibility ?? DocVisibility.Owner, shareIds, ct);
        doc.Version = (old?.Version ?? 0) + 1;
        doc.ReplacesId = old?.Id;
        if (doc.Review == ReviewStatus.Approved) await DriveVersions.SupersedeAsync(db, [doc], DateTimeOffset.UtcNow, ct);
        await db.SaveChangesAsync(ct);
        return (await WithSharesAsync([await Rows(db.Documents.Where(d => d.Id == doc.Id)).FirstAsync(ct)], ct))[0];
    }

    public async Task UpdateFileAsync(Guid id, DriveFilePatch patch, CancellationToken ct = default)
    {
        var doc = await db.Documents.Include(d => d.Metadata)
                      .FirstOrDefaultAsync(d => d.Id == id && d.InDrive && d.DeletedAt == null && d.SupersededAt == null, ct)
                  ?? throw new DomainRuleException("DOC_NOT_FOUND", "文件不存在，可能已经删了");
        var mine = doc.UploadedById == me.UserId;
        // 别人的文件：只有管着他的审批人、在审核时能改资料类型和客户
        if (!mine && !(doc.Review == ReviewStatus.Pending && (await ScopeAsync(ct)).Covers(doc.UploadedById)))
            throw new ForbiddenException("FORBIDDEN_DRIVE", "别人的资料夹只能看，不能改。");
        if (!mine && (patch.Name is not null || patch.FolderId is not null || patch.ToRoot || patch.Visibility is not null))
            throw new ForbiddenException("FORBIDDEN_DRIVE", "别人的文件不能改名、挪动、改分享范围。");
        if (patch.Visibility is not null)
        {
            await SetShareAsync(doc, patch.Visibility.Value, patch.ShareDeptIds, ct);
            doc.ScopeChangedAt = DateTimeOffset.UtcNow;
        }

        if (patch.ToRoot || (patch.FolderId is not null && patch.FolderId != doc.FolderId))
        {
            var target = patch.ToRoot ? null : patch.FolderId;
            if (target is not null) await MyFolderAsync(target.Value, ct);
            if ((await TakenNamesAsync(target, doc.Id, ct)).Contains(doc.FileName, StringComparer.OrdinalIgnoreCase))
                throw new DomainRuleException("NAME_TAKEN", $"那个文件夹里已经有「{doc.FileName}」了，先改个名再挪");
            doc.FolderId = target;
        }
        if (patch.Name is not null)
        {
            var name = CleanName(patch.Name, 160, "文件");
            var ext = Path.GetExtension(doc.FileName);
            if (!name.EndsWith(ext, StringComparison.OrdinalIgnoreCase)) name += ext;   // 扩展名不让改丢
            if ((await TakenNamesAsync(doc.FolderId, doc.Id, ct)).Contains(name, StringComparer.OrdinalIgnoreCase))
                throw new DomainRuleException("NAME_TAKEN", $"这里已经有「{name}」了");
            doc.FileName = name;
            doc.Title = Path.GetFileNameWithoutExtension(name);
        }
        if (doc.Metadata is not null)
        {
            if (patch.DocCategory is not null)
            {
                if (!await vocab.IsValidAsync(VocabKeys.DocCategory, patch.DocCategory, ct))
                    throw new DomainRuleException("META_DOC_CATEGORY", $"资料类型「{patch.DocCategory}」不在词表里");
                doc.Metadata.DocCategory = patch.DocCategory;
            }
            if (patch.CustomerName is not null)
            {
                var c = patch.CustomerName.Trim();
                if (c.Length == 0) throw new DomainRuleException("META_CUSTOMER_REQUIRED", "客户不能是空的，不知道就写「未注明客户」");
                doc.Metadata.CustomerName = c.Length > 100 ? c[..100] : c;
            }
        }
        await db.SaveChangesAsync(ct);
        await audit.WriteAsync(new AuditEntry("drive.update", AuditResult.Success, UserId: me.UserId, Username: me.Username,
            CompanyId: me.CompanyId, TargetType: "document", TargetId: id.ToString(),
            Detail: new { patch.Name, patch.DocCategory, patch.CustomerName, moved = patch.ToRoot || patch.FolderId is not null,
                visibility = patch.Visibility?.ToString(), shareDepts = patch.ShareDeptIds?.Count }), ct);
    }

    public async Task DeleteFileAsync(Guid id, CancellationToken ct = default)
    {
        var doc = await MyLiveFileAsync(id, ct);
        doc.DeletedAt = DateTimeOffset.UtcNow;
        doc.IsWithdrawn = true;   // 删了库里也下架
        await db.SaveChangesAsync(ct);
        await audit.WriteAsync(new AuditEntry("drive.delete", AuditResult.Success, UserId: me.UserId, Username: me.Username,
            CompanyId: me.CompanyId, TargetType: "document", TargetId: id.ToString(), Detail: new { doc.Title }), ct);
    }

    // ── 最近删除 ─────────────────────────────────────────
    public async Task<IReadOnlyList<DriveFileRow>> TrashAsync(CancellationToken ct = default)
    {
        // 过了 30 天的彻底删掉（原件一起）
        var cutoff = DateTimeOffset.UtcNow.AddDays(-TrashDays);
        var expired = await db.Documents.AsNoTracking()
            .Where(d => d.InDrive && d.UploadedById == me.UserId && d.DeletedAt != null && d.DeletedAt < cutoff)
            .Select(d => d.Id).ToListAsync(ct);
        foreach (var id in expired)
            try { await docs.DeleteDocumentAsync(id, ct); } catch (DomainRuleException) { /* 正在解析之类，下次再删 */ }
        return await Rows(db.Documents.AsNoTracking().Where(d => d.InDrive && d.UploadedById == me.UserId && d.DeletedAt != null)
            .OrderByDescending(d => d.DeletedAt)).ToListAsync(ct);
    }

    // ── 分享给我的 ───────────────────────────────────────
    public async Task<IReadOnlyList<SharedFileRow>> SharedAsync(string? kind, string? q, CancellationToken ct = default)
    {
        var v = await access.ViewerAsync(ct);
        var uid = me.UserId;
        var chain = v.DeptChain;
        IQueryable<DocShare> shareQ = db.DocShares;
        // 自己分享的也列在里面（和同部门同事看到的一样）：分享给全公司、给本部门的都列；
        // 分享给指定部门的，只有其中有自己所在的部门或它的上级时才列——只分享给别的部门的不算「分享到我这儿」。
        var docsQ = db.Documents.AsNoTracking()
            .Where(d => d.InDrive && d.Review == ReviewStatus.Approved && !d.IsWithdrawn
                        && d.DeletedAt == null && d.SupersededAt == null && d.Visibility != DocVisibility.Owner)
            .VisibleTo(v, shareQ)
            .Where(d => d.UploadedById != uid || d.Visibility != DocVisibility.Departments
                        || shareQ.Any(s => s.DocumentId == d.Id && chain.Contains(s.DepartmentId)));
        if (kind == "company") docsQ = docsQ.Where(d => d.Visibility == DocVisibility.Company);
        else if (kind == "dept") docsQ = docsQ.Where(d => d.Visibility != DocVisibility.Company);
        var rows = await docsQ
            .Join(db.Users.AsNoTracking(), d => d.UploadedById, u => u.Id, (d, u) => new
            {
                d.Id, d.FileName, d.FileSize, Cat = d.Metadata == null ? null : d.Metadata.DocCategory,
                d.UploadedById, Sharer = u.DisplayName, SharerDept = u.Department, d.Visibility, d.ParseStatus,
                d.ReviewedAt, d.UploadedAt, d.ScopeChangedAt,
                Reviewer = db.Users.Where(x => x.Id == d.ReviewedById).Select(x => x.DisplayName).FirstOrDefault(),
            })
            .ToListAsync(ct);
        var key = (q ?? "").Trim();
        if (key.Length > 0)
            rows = rows.Where(r => r.FileName.Contains(key, StringComparison.OrdinalIgnoreCase) || r.Sharer.Contains(key, StringComparison.OrdinalIgnoreCase)).ToList();
        // 分享时间：审核通过入库的时间；之后改过范围的按改的时间
        DateTimeOffset SharedAt(DateTimeOffset? reviewed, DateTimeOffset uploaded, DateTimeOffset? changed)
        {
            var at = reviewed ?? uploaded;
            return changed is not null && changed > at ? changed.Value : at;
        }
        var top = rows.OrderByDescending(r => SharedAt(r.ReviewedAt, r.UploadedAt, r.ScopeChangedAt)).Take(300).ToList();
        var shares = await SharesOfAsync(top.Where(r => r.Visibility == DocVisibility.Departments).Select(r => r.Id).ToList(), ct);
        return top.Select(r => new SharedFileRow(r.Id, r.FileName, r.FileSize, r.Cat, r.UploadedById, r.Sharer, r.SharerDept, r.Visibility,
            shares.GetValueOrDefault(r.Id) ?? [], SharedAt(r.ReviewedAt, r.UploadedAt, r.ScopeChangedAt), r.Reviewer, r.ReviewedAt, r.ParseStatus)).ToList();
    }

    public async Task<IReadOnlyList<DriveDept>> DepartmentsAsync(CancellationToken ct = default)
    {
        var members = await db.Users.AsNoTracking().Where(u => u.CompanyId == me.CompanyId && u.IsActive && u.DepartmentId != null)
            .GroupBy(u => u.DepartmentId!.Value).Select(g => new { g.Key, N = g.Count() }).ToDictionaryAsync(x => x.Key, x => x.N, ct);
        return (await db.Departments.AsNoTracking().Where(d => d.CompanyId == me.CompanyId).OrderBy(d => d.SortOrder).ThenBy(d => d.Name).ToListAsync(ct))
            .Select(d => new DriveDept(d.Id, d.Name, d.ParentId, members.GetValueOrDefault(d.Id))).ToList();
    }

    private async Task<Document> MyTrashedAsync(Guid id, CancellationToken ct)
        => await db.Documents.FirstOrDefaultAsync(d => d.Id == id && d.InDrive && d.UploadedById == me.UserId && d.DeletedAt != null, ct)
           ?? throw new DomainRuleException("DOC_NOT_FOUND", "「最近删除」里没有这个文件");

    public async Task RestoreAsync(Guid id, CancellationToken ct = default)
    {
        var doc = await MyTrashedAsync(id, ct);
        if (doc.FolderId is not null && !await db.DocFolders.AnyAsync(f => f.Id == doc.FolderId && f.OwnerId == me.UserId, ct))
            doc.FolderId = null;   // 原来的文件夹删了：放回最外层
        var taken = await TakenNamesAsync(doc.FolderId, doc.Id, ct);
        if (taken.Contains(doc.FileName, StringComparer.OrdinalIgnoreCase))
        {
            doc.FileName = DriveGuess.Copy(doc.FileName, taken);
            doc.Title = Path.GetFileNameWithoutExtension(doc.FileName);
        }
        doc.DeletedAt = null;
        doc.IsWithdrawn = false;
        // 找回后重新交主管审（主管自己的直接算通过）；没过审的照旧
        var auto = (await org.ApproverForAsync(me.UserId, ct)).AutoApprove;
        if (doc.Review == ReviewStatus.Approved && !auto)
        {
            doc.Review = ReviewStatus.Pending;
            doc.ReviewNote = null;
            doc.ReviewedById = null;
            doc.ReviewedAt = null;
        }
        await db.SaveChangesAsync(ct);
        await audit.WriteAsync(new AuditEntry("drive.restore", AuditResult.Success, UserId: me.UserId, Username: me.Username,
            CompanyId: me.CompanyId, TargetType: "document", TargetId: id.ToString(), Detail: new { doc.Title, review = doc.Review.ToString() }), ct);
    }

    public async Task PurgeAsync(Guid id, CancellationToken ct = default)
    {
        await MyTrashedAsync(id, ct);
        await docs.DeleteDocumentAsync(id, ct);
    }
}
