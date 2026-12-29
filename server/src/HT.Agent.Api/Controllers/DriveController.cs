using HT.Agent.Api.Security;
using HT.Agent.Application.Abstractions;
using HT.Agent.Domain;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;

namespace HT.Agent.Api.Controllers;

/// <summary>资料夹（「资料夹」页）：员工自己的文件夹，拖进来就上传，交部门主管审核；主管、资料管理员能看别人的（只看不改）。</summary>
[ApiController]
[Route("api/drive")]
[Authorize]
[RequirePermission(PermissionKeys.CorpusUpload)]
public class DriveController(IDriveService drive) : ControllerBase
{
    [HttpGet("people")]
    public async Task<IActionResult> People(CancellationToken ct) => Ok(await drive.PeopleAsync(ct));

    [HttpGet("{ownerId:guid}/folders")]
    public async Task<IActionResult> Folders(Guid ownerId, CancellationToken ct) => Ok(await drive.FoldersAsync(ownerId, ct));

    [HttpGet("{ownerId:guid}/items")]
    public async Task<IActionResult> Items(Guid ownerId, [FromQuery] Guid? folderId, [FromQuery] string? q, CancellationToken ct)
        => Ok(await drive.ListAsync(ownerId, folderId, q, ct));

    public record FolderBody(string Name, Guid? ParentId);
    [HttpPost("folders")]
    public async Task<IActionResult> CreateFolder([FromBody] FolderBody b, CancellationToken ct) => Ok(await drive.CreateFolderAsync(b.ParentId, b.Name, ct));

    public record FolderPatch(string? Name, Guid? ParentId, bool ToRoot);
    [HttpPatch("folders/{id:guid}")]
    public async Task<IActionResult> UpdateFolder(Guid id, [FromBody] FolderPatch b, CancellationToken ct)
    {
        await drive.UpdateFolderAsync(id, b.Name, b.ParentId, b.ToRoot, ct);
        return NoContent();
    }

    [HttpDelete("folders/{id:guid}")]
    public async Task<IActionResult> DeleteFolder(Guid id, CancellationToken ct) => Ok(new { trashed = await drive.DeleteFolderAsync(id, ct) });

    [HttpPost("files")]
    public async Task<IActionResult> Upload([FromForm] IFormFile file, [FromForm] Guid? folderId, [FromForm] Guid? replaceId,
        [FromForm] bool asCopy, [FromForm] DocVisibility? visibility, [FromForm] List<Guid>? shareDeptIds, CancellationToken ct)
    {
        await using var stream = file.OpenReadStream();
        return Ok(await drive.UploadAsync(new DriveUpload(file.FileName, file.ContentType, file.Length, folderId, replaceId, asCopy,
            visibility, shareDeptIds), stream, ct));
    }

    /// <summary>分享到我这儿的（含自己分享出去的）：kind = all / company / dept，q 找文件名或分享人。</summary>
    [HttpGet("shared")]
    public async Task<IActionResult> Shared([FromQuery] string? kind, [FromQuery] string? q, CancellationToken ct) => Ok(await drive.SharedAsync(kind, q, ct));

    /// <summary>选「指定部门」用的部门树。</summary>
    [HttpGet("departments")]
    public async Task<IActionResult> Departments(CancellationToken ct) => Ok(await drive.DepartmentsAsync(ct));

    [HttpPatch("files/{id:guid}")]
    public async Task<IActionResult> UpdateFile(Guid id, [FromBody] DriveFilePatch b, CancellationToken ct)
    {
        await drive.UpdateFileAsync(id, b, ct);
        return NoContent();
    }

    [HttpDelete("files/{id:guid}")]
    public async Task<IActionResult> DeleteFile(Guid id, CancellationToken ct)
    {
        await drive.DeleteFileAsync(id, ct);
        return NoContent();
    }

    [HttpGet("trash")]
    public async Task<IActionResult> Trash(CancellationToken ct) => Ok(await drive.TrashAsync(ct));

    [HttpPost("trash/{id:guid}/restore")]
    public async Task<IActionResult> Restore(Guid id, CancellationToken ct)
    {
        await drive.RestoreAsync(id, ct);
        return NoContent();
    }

    [HttpDelete("trash/{id:guid}")]
    public async Task<IActionResult> Purge(Guid id, CancellationToken ct)
    {
        await drive.PurgeAsync(id, ct);
        return NoContent();
    }
}
