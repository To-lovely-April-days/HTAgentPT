using HT.Agent.Api.Security;
using HT.Agent.Application.Abstractions;
using HT.Agent.Application.Logic;
using HT.Agent.Domain;
using HT.Agent.Infrastructure.Persistence;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;

namespace HT.Agent.Api.Controllers;

[ApiController]
[Route("api/documents")]
[Authorize]
[RequirePermission(PermissionKeys.CorpusManage)]
public class DocumentsController(
    IDocumentService docs, IProjectService projects, ICurrentUser me, AppDbContext db) : ControllerBase
{
    /// <summary>上传（表 8-1 POST /api/documents）：multipart，附知识库、密级与元数据。
    /// registerProject=true 时顺带把项目编号登记到台账（FR-3.3 要求先登记才能关联，
    /// 但归集时是「边传边补台账」，不该逼着来回切页面）——登记用的是同一张表单上的
    /// 客户、年份、设备类型，另可带型号与规模参数。登记台账属元数据维护权限，缺权限明确拒绝。</summary>
    [HttpPost]
    public async Task<IActionResult> Upload(
        [FromForm] IFormFile file,
        [FromForm] Guid kbId,
        [FromForm] Classification classification,
        [FromForm] string customerName,
        [FromForm] int year,
        [FromForm] string deviceType,
        [FromForm] string docCategory,
        [FromForm] string? projectNo,
        [FromForm] string? title,
        [FromForm] ChunkStrategy? chunkStrategy,
        [FromForm] string? docVersion,
        [FromForm] bool registerProject,
        [FromForm] string? projectDeviceModel,
        [FromForm] string? projectSpecParams,
        [FromForm] List<Guid>? extraKbIds,
        [FromForm] bool unlinked,
        CancellationToken ct)
    {
        // 暂不挂项目（历史技术协议没有编号）：和登记台账一样归台账维护权限
        if (unlinked && !me.Permissions.Contains(PermissionKeys.MetaManage))
            return StatusCode(403, new { code = "FORBIDDEN", message = "你的角色不能让技术协议、方案暂不挂项目，请填上项目编号再上传。" });
        if (registerProject && !string.IsNullOrWhiteSpace(projectNo))
        {
            if (!me.Permissions.Contains(PermissionKeys.MetaManage))
                return StatusCode(403, new
                {
                    code = "FORBIDDEN",
                    message = "你的角色不能登记台账项目。去掉「同时登记到台账」后再上传，或请管理员先在台账登记该项目编号。"
                });
            if (!await db.Projects.AnyAsync(p => p.ProjectNo == projectNo, ct))
                await projects.CreateAsync(new ProjectEdit(projectNo.Trim(), customerName, year, deviceType,
                    string.IsNullOrWhiteSpace(projectDeviceModel) ? null : projectDeviceModel.Trim(),
                    string.IsNullOrWhiteSpace(projectSpecParams) ? null : projectSpecParams.Trim(),
                    ContractAmount: null, DeliveryStatus: null, OwnerId: null, DocPath: null), ct);
        }

        await using var stream = file.OpenReadStream();
        var result = await docs.UploadAsync(new UploadDocumentRequest(
            kbId, file.FileName, file.ContentType ?? "application/octet-stream", file.Length,
            classification, chunkStrategy,
            customerName, year, deviceType, docCategory, projectNo,
            OwnerId: null, DocVersion: docVersion, EffectiveDate: null, Title: title, ExtraKbIds: extraKbIds, Unlinked: unlinked), stream, ct);
        return Ok(result);
    }

    [HttpGet]
    public async Task<IActionResult> List([FromQuery] Guid? kbId, [FromQuery] ParseStatus? status,
        [FromQuery] string? search, [FromQuery] ReviewStatus? review, CancellationToken ct)
        => Ok(await docs.ListAsync(kbId, status, search, ct, review));

    /// <summary>上传统计：总共多少资料、每个人传了多少。资料夹里删掉的、被新版本换下来的不算，和文档列表一致。</summary>
    [HttpGet("stats")]
    public async Task<IActionResult> Stats(CancellationToken ct)
    {
        var since = DateTimeOffset.UtcNow.AddDays(-30);
        var raw = await db.Documents.AsNoTracking()
            .Where(d => d.DeletedAt == null && d.SupersededAt == null)
            .GroupBy(d => new { d.UploadedById, d.Review, d.ParseStatus })
            .Select(g => new
            {
                g.Key.UploadedById, g.Key.Review, g.Key.ParseStatus,
                Count = g.Count(), Size = g.Sum(d => d.FileSize),
                Recent = g.Sum(d => d.UploadedAt >= since ? 1 : 0), Last = g.Max(d => d.UploadedAt)
            })
            .ToListAsync(ct);
        var groups = raw.Select(g => new UploadGroup(g.UploadedById, g.Review, g.ParseStatus, g.Count, g.Size, g.Recent, g.Last)).ToList();

        var ids = groups.Select(g => g.UserId).Distinct().ToList();
        var users = await db.Users.AsNoTracking().Where(u => ids.Contains(u.Id))
            .Select(u => new { u.Id, u.DisplayName, u.Department, u.DepartmentId }).ToDictionaryAsync(u => u.Id, ct);
        var depts = await db.Departments.AsNoTracking().Select(d => new { d.Id, d.Name }).ToDictionaryAsync(d => d.Id, d => d.Name, ct);

        return Ok(new
        {
            total = UploadStats.Sum(groups),
            users = UploadStats.ByUser(groups).Select(r =>
            {
                var u = users.GetValueOrDefault(r.UserId);
                var dept = u?.DepartmentId is { } id ? depts.GetValueOrDefault(id) : null;
                return new { userId = r.UserId, name = u?.DisplayName ?? (r.UserId == Guid.Empty ? "系统" : "已删除账号"), dept = dept ?? u?.Department, tally = r.Tally };
            })
        });
    }

    /// <summary>待审核数（后台首页待办、页签角标）。</summary>
    [HttpGet("review/count")]
    public async Task<IActionResult> PendingCount(CancellationToken ct)
        => Ok(new { pending = await db.Documents.CountAsync(d => d.Review == ReviewStatus.Pending && d.DeletedAt == null, ct) });

    public record ApproveBody(List<Guid> DocIds);
    public record RejectBody(List<Guid> DocIds, string Reason);

    /// <summary>审核通过：通过即排队解析。</summary>
    [HttpPost("review/approve")]
    public async Task<IActionResult> Approve([FromBody] ApproveBody body, [FromServices] ICorpusReviewService review, CancellationToken ct)
        => Ok(new { approved = await review.ApproveAsync(body.DocIds, ct) });

    /// <summary>驳回：原因必填，上传人在「文件管理」里看得到。</summary>
    [HttpPost("review/reject")]
    public async Task<IActionResult> Reject([FromBody] RejectBody body, [FromServices] ICorpusReviewService review, CancellationToken ct)
        => Ok(new { rejected = await review.RejectAsync(body.DocIds, body.Reason, ct) });

    public record ParseBody(List<Guid> DocIds);

    /// <summary>批量提交解析（表 8-1 POST /api/documents/{id}/parse 的批量形态；FR-1.2）。</summary>
    [HttpPost("parse")]
    public async Task<IActionResult> QueueParse([FromBody] ParseBody body, CancellationToken ct)
        => Ok(new { queued = await docs.QueueParseAsync(body.DocIds, ct) });

    [HttpPost("{id:guid}/parse")]
    public async Task<IActionResult> QueueParseOne(Guid id, CancellationToken ct)
        => Ok(new { queued = await docs.QueueParseAsync([id], ct) });

    public record ReparseBody(ChunkStrategy? NewStrategy);

    /// <summary>全部重新解析（切片规则升级后用一次）。</summary>
    [HttpPost("reparse-all")]
    public async Task<IActionResult> ReparseAll(CancellationToken ct) => Ok(new { queued = await docs.ReparseAllAsync(ct) });

    [HttpPost("{id:guid}/reparse")]
    public async Task<IActionResult> Reparse(Guid id, [FromBody] ReparseBody body, CancellationToken ct)
    {
        await docs.ReparseAsync(id, body.NewStrategy, ct);
        return NoContent();
    }

    /// <summary>分块检视（表 8-1 GET /api/documents/{id}/chunks；FR-1.5）。</summary>
    [HttpGet("{id:guid}/chunks")]
    public async Task<IActionResult> Chunks(Guid id, CancellationToken ct)
        => Ok(await docs.GetChunksAsync(id, ct));

    /// <summary>删除文档（原件/分块/图片/元数据/任务一并清，审计留痕）。</summary>
    [HttpDelete("{id:guid}")]
    public async Task<IActionResult> Delete(Guid id, CancellationToken ct)
    {
        await docs.DeleteDocumentAsync(id, ct);
        return NoContent();
    }

    public record MetaBatchBody(MetadataBatchFilter Filter, MetadataBatchSet Set);

    /// <summary>批量修正元数据（FR-3.6）：归集阶段的集中整理，须 meta.manage。</summary>
    [HttpPost("metadata/batch")]
    [RequirePermission(PermissionKeys.MetaManage)]
    public async Task<IActionResult> MetadataBatch([FromBody] MetaBatchBody body, CancellationToken ct)
        => Ok(new { affected = await docs.BatchUpdateMetadataAsync(body.Filter, body.Set, ct) });

    /// <summary>解析队列一览（E3 界面）：状态、尝试次数、具体失败原因。</summary>
    [HttpGet("queue")]
    public async Task<IActionResult> Queue(CancellationToken ct)
        => Ok(await db.ParseJobs.AsNoTracking()
            .Include(j => j.Doc)
            .OrderByDescending(j => j.QueuedAt).Take(200)
            .Select(j => new
            {
                j.Id, j.DocId, DocTitle = j.Doc!.Title, j.Kind, j.Status,
                j.Attempts, j.LastError, j.QueuedAt, j.StartedAt, j.FinishedAt
            })
            .ToListAsync(ct));
}

[ApiController]
[Route("api/chunks")]
[Authorize]
[RequirePermission(PermissionKeys.CorpusManage)]
public class ChunksController(IDocumentService docs) : ControllerBase
{
    public record EditBody(string Text);

    /// <summary>编辑单块（表 8-1 PUT /api/chunks/{id}）：仅重算该块向量（FR-1.5）。</summary>
    [HttpPut("{id:long}")]
    public async Task<IActionResult> Edit(long id, [FromBody] EditBody body, CancellationToken ct)
    {
        await docs.EditChunkAsync(id, body.Text, ct);
        return NoContent();
    }

    [HttpDelete("{id:long}")]
    public async Task<IActionResult> Delete(long id, CancellationToken ct)
    {
        await docs.DeleteChunkAsync(id, ct);
        return NoContent();
    }

    public record MergeBody(List<long> ChunkIds);

    /// <summary>合并相邻分块（FR-1.5）。</summary>
    [HttpPost("merge")]
    public async Task<IActionResult> Merge([FromBody] MergeBody body, CancellationToken ct)
        => Ok(new { chunkId = await docs.MergeChunksAsync(body.ChunkIds, ct) });

    public record SplitBody(List<int> Offsets);

    /// <summary>按字符偏移拆分单块（FR-1.5）。</summary>
    [HttpPost("{id:long}/split")]
    public async Task<IActionResult> Split(long id, [FromBody] SplitBody body, CancellationToken ct)
        => Ok(new { chunkIds = await docs.SplitChunkAsync(id, body.Offsets, ct) });
}

[ApiController]
[Route("api/files")]
[Authorize]
public class FilesController(IDocumentService docs) : ControllerBase
{
    /// <summary>下载原件（表 8-1 GET /api/files/{id}）：按密级校验，越权拒绝并审计。语料权限之外
    /// 不再要求 corpus.manage——售前售后在来源标注里回跳原文用的就是这条路（FR-4.9/1.8）。</summary>
    [HttpGet("{docId:guid}")]
    public async Task<IActionResult> Download(Guid docId, CancellationToken ct)
    {
        var (content, fileName, contentType) = await docs.DownloadAsync(docId, ct);
        return File(content, contentType, fileName);
    }

    /// <summary>文档图片清单（FR-4.9 来源出图）：售前售后在来源标注里看图走这条路，鉴权同下载口。</summary>
    [HttpGet("{docId:guid}/images")]
    public async Task<IActionResult> Images(Guid docId, CancellationToken ct)
        => Ok(await docs.ListImagesAsync(docId, ct));

    [HttpGet("{docId:guid}/images/{imageId:long}")]
    public async Task<IActionResult> Image(Guid docId, long imageId, CancellationToken ct)
    {
        var (content, contentType) = await docs.OpenImageAsync(docId, imageId, ct);
        return File(content, contentType);
    }
}

/// <summary>员工自己的文件（「文件管理」页）：上传、看自己传过的、撤回没通过的。
/// 只认当前登录账号——列表、撤回都按上传人过滤，别人的文件看不到也动不了。</summary>
[ApiController]
[Route("api/my-files")]
[Authorize]
[RequirePermission(PermissionKeys.CorpusUpload)]
public class MyFilesController(ICorpusReviewService review, IOrgService org, ICurrentUser me) : ControllerBase
{
    [HttpGet]
    public async Task<IActionResult> List(CancellationToken ct) => Ok(await review.ListMineAsync(ct));

    /// <summary>上传弹窗要的：能选哪些库、这次交给谁审（主管本人则直接通过）、我提过的客户申请。</summary>
    [HttpGet("context")]
    public async Task<IActionResult> Context(CancellationToken ct)
    {
        var approver = await org.ApproverForAsync(me.UserId, ct);
        return Ok(new
        {
            kbs = await review.SelectableKbsAsync(ct),
            autoApprove = approver.AutoApprove,
            approverName = approver.ApproverName,
            customerRequests = await org.MyCustomerRequestsAsync(ct)
        });
    }

    public record CustomerRequestBody(string Name, string? Reason);

    /// <summary>名单里没有这个客户：提给部门主管（主管、管理员自己提就直接进名单）。</summary>
    [HttpPost("customer-requests")]
    public async Task<IActionResult> RequestCustomer([FromBody] CustomerRequestBody b, CancellationToken ct)
        => Ok(await org.RequestCustomerAsync(b.Name, b.Reason, ct));

    /// <summary>上传：知识库和密级由系统定（内部资料库、内部），员工只填元数据；上传后待审核。</summary>
    [HttpPost]
    public async Task<IActionResult> Upload(
        [FromForm] IFormFile file,
        [FromForm] string customerName,
        [FromForm] int year,
        [FromForm] string deviceType,
        [FromForm] string docCategory,
        [FromForm] string? projectNo,
        [FromForm] string? title,
        [FromForm] List<Guid>? kbIds,
        CancellationToken ct)
    {
        await using var stream = file.OpenReadStream();
        var result = await review.UploadMineAsync(new UploadDocumentRequest(
            Guid.Empty, file.FileName, file.ContentType ?? "application/octet-stream", file.Length,
            Classification.Internal, null,
            customerName, year, deviceType, docCategory, projectNo,
            OwnerId: null, DocVersion: null, EffectiveDate: null, Title: title), kbIds ?? [], stream, ct);
        return Ok(result);
    }

    [HttpDelete("{id:guid}")]
    public async Task<IActionResult> Withdraw(Guid id, CancellationToken ct)
    {
        await review.WithdrawAsync(id, ct);
        return NoContent();
    }
}
