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
    Task RestoreAsync(Guid id, CancellationToken ct = default);
    Task PurgeAsync(Guid id, CancellationToken ct = default);
}

public record DrivePerson(Guid Id, string Name, int Pending);
public record DriveGroup(Guid? DeptId, string DeptName, IReadOnlyList<DrivePerson> People);
/// <summary>左边那棵树：我自己、我能看的人（按部门分组）；交给谁审。</summary>
public record DrivePeople(DrivePerson Me, string? MyDept, bool AutoApprove, string? ApproverName, bool CanReview,
    IReadOnlyList<DriveGroup> Groups);

public record DriveFolderRow(Guid Id, Guid? ParentId, string Name, int Files, int Pending);

public record DriveFileRow(Guid Id, Guid? FolderId, string Title, string FileName, long FileSize, DateTimeOffset UploadedAt,
    string? DocCategory, string? CustomerName, ReviewStatus Review, string? ReviewNote, DateTimeOffset? ReviewedAt, string? ReviewerName,
    ParseStatus ParseStatus, string? ParseError, DocVisibility Visibility, Classification Classification,
    int Version, bool OlderLive, DateTimeOffset? DeletedAt, string? FolderPath);

public record DriveListing(Guid OwnerId, string OwnerName, bool Mine, IReadOnlyList<DriveFolderRow> Folders, IReadOnlyList<DriveFileRow> Files);

/// <summary>上传：replaceId = 当这份的新版本；asCopy = 同名时另存一份（名字后面加 (2)）。</summary>
public record DriveUpload(string FileName, string ContentType, long FileSize, Guid? FolderId, Guid? ReplaceId, bool AsCopy);

/// <summary>改文件：改名、挪文件夹（toRoot = 挪到最外层）、改资料类型和客户。</summary>
public record DriveFilePatch(string? Name, Guid? FolderId, bool ToRoot, string? DocCategory, string? CustomerName);
