using HT.Agent.Application.Logic;
using HT.Agent.Domain;

namespace HT.Agent.Application.Abstractions;

/// <summary>当前这个人能看哪些人「不对全公司」的资料（每个请求算一次）。</summary>
public interface IDocAccess
{
    Task<DocViewer> ViewerAsync(CancellationToken ct = default);
}

/// <summary>
/// 资料夹：员工自己的文件夹（部门 → 人 → 文件夹），拖进来就上传，交部门主管审核，通过后入库。
/// 自己的随便管；主管能看本部门（含下级部门）每个人的、并在这里审；资料管理员、系统管理员能看全部。
/// 别人的资料夹只能看、不能动。
/// </summary>
public interface IDriveService
{
    Task<DrivePeople> PeopleAsync(CancellationToken ct = default);
    Task<IReadOnlyList<DriveFolderRow>> FoldersAsync(Guid ownerId, CancellationToken ct = default);
    /// <summary>一个文件夹里的子文件夹和文件；search 不为空时在这个人整个资料夹里按名字找。</summary>
    Task<DriveListing> ListAsync(Guid ownerId, Guid? folderId, string? search, CancellationToken ct = default);
    Task<DriveFolderRow> CreateFolderAsync(Guid? parentId, string name, CancellationToken ct = default);
    Task UpdateFolderAsync(Guid id, string? name, Guid? parentId, bool toRoot, CancellationToken ct = default);
    /// <summary>删文件夹：里面的文件都进「最近删除」（同时下架），文件夹本身删掉。</summary>
    Task<int> DeleteFolderAsync(Guid id, CancellationToken ct = default);
    Task<DriveFileRow> UploadAsync(DriveUpload req, Stream content, CancellationToken ct = default);
    Task UpdateFileAsync(Guid id, DriveFilePatch patch, CancellationToken ct = default);
    Task DeleteFileAsync(Guid id, CancellationToken ct = default);
    Task<IReadOnlyList<DriveFileRow>> TrashAsync(CancellationToken ct = default);
    /// <summary>分享到我这儿的（全公司、我所在部门或上级部门、本部门同事），自己分享出去的也在里面（SharerId 是自己）：kind = all / company / dept；q 按文件名或分享人找。</summary>
    Task<IReadOnlyList<SharedFileRow>> SharedAsync(string? kind, string? q, CancellationToken ct = default);
    /// <summary>选「指定部门」用的部门树（本公司）。</summary>
    Task<IReadOnlyList<DriveDept>> DepartmentsAsync(CancellationToken ct = default);
    Task RestoreAsync(Guid id, CancellationToken ct = default);
    Task PurgeAsync(Guid id, CancellationToken ct = default);
}

public record DrivePerson(Guid Id, string Name, int Pending);
public record DriveGroup(Guid? DeptId, string DeptName, IReadOnlyList<DrivePerson> People);
/// <summary>左边那棵树：我自己、我能看的人（按部门分组）；交给谁审。</summary>
public record DrivePeople(DrivePerson Me, string? MyDept, bool AutoApprove, string? ApproverName, bool CanReview,
    IReadOnlyList<DriveGroup> Groups, Guid? MyDeptId = null);

public record ShareDept(Guid Id, string Name);
public record DriveDept(Guid Id, string Name, Guid? ParentId, int Members);

/// <summary>分享给我的一份文件（也可能是我自己分享的）：谁分享的（名字、部门）、分享给谁、什么时候、谁审核通过的。</summary>
public record SharedFileRow(Guid Id, string FileName, long FileSize, string? DocCategory, Guid SharerId, string SharerName, string? SharerDept,
    DocVisibility Visibility, IReadOnlyList<ShareDept> ShareDepts, DateTimeOffset SharedAt, string? ReviewerName, DateTimeOffset? ReviewedAt,
    ParseStatus ParseStatus);

public record DriveFolderRow(Guid Id, Guid? ParentId, string Name, int Files, int Pending);

public record DriveFileRow(Guid Id, Guid? FolderId, string Title, string FileName, long FileSize, DateTimeOffset UploadedAt,
    string? DocCategory, string? CustomerName, ReviewStatus Review, string? ReviewNote, DateTimeOffset? ReviewedAt, string? ReviewerName,
    ParseStatus ParseStatus, string? ParseError, DocVisibility Visibility, Classification Classification,
    int Version, bool OlderLive, DateTimeOffset? DeletedAt, string? FolderPath, IReadOnlyList<ShareDept>? ShareDepts = null);

public record DriveListing(Guid OwnerId, string OwnerName, bool Mine, IReadOnlyList<DriveFolderRow> Folders, IReadOnlyList<DriveFileRow> Files);

/// <summary>上传：replaceId = 当这份的新版本；asCopy = 同名时另存一份（名字后面加 (2)）；
/// visibility + shareDeptIds = 谁能查到（上传人自己定，不用审；不填：新版本沿用旧版，新文件只有本人和主管）。</summary>
public record DriveUpload(string FileName, string ContentType, long FileSize, Guid? FolderId, Guid? ReplaceId, bool AsCopy,
    DocVisibility? Visibility = null, IReadOnlyList<Guid>? ShareDeptIds = null);

/// <summary>改文件：改名、挪文件夹（toRoot = 挪到最外层）、改资料类型和客户、改分享范围（立刻生效）。</summary>
public record DriveFilePatch(string? Name, Guid? FolderId, bool ToRoot, string? DocCategory, string? CustomerName,
    DocVisibility? Visibility = null, IReadOnlyList<Guid>? ShareDeptIds = null);
