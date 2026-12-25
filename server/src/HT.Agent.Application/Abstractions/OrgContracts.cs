using HT.Agent.Domain.Entities;

namespace HT.Agent.Application.Abstractions;

/// <summary>组织架构（部门树）与按部门的审批。</summary>
public interface IOrgService
{
    // ── 部门树（管理员）──
    Task<IReadOnlyList<DeptRow>> TreeAsync(CancellationToken ct = default);
    Task<DeptRow> CreateAsync(string name, Guid? parentId, CancellationToken ct = default);
    Task UpdateAsync(Guid id, string? name, Guid? parentId, bool moveParent, CancellationToken ct = default);
    Task SetHeadAsync(Guid id, Guid? headUserId, CancellationToken ct = default);
    Task DeleteAsync(Guid id, CancellationToken ct = default);
    Task SetUserDepartmentAsync(Guid userId, Guid? departmentId, CancellationToken ct = default);

    // ── 审批范围 ──
    /// <summary>当前用户能处理哪些人提交的事项。All=true 为系统管理员（全部）。</summary>
    Task<ApprovalScope> ScopeAsync(CancellationToken ct = default);
    /// <summary>某人是不是部门主管（主管自己上传的直接通过）。</summary>
    Task<bool> IsHeadAsync(Guid userId, CancellationToken ct = default);
    /// <summary>某人提交的事项交给谁：主管名；null 表示交系统管理员。本人是主管时 AutoApprove=true。</summary>
    Task<ApproverInfo> ApproverForAsync(Guid userId, CancellationToken ct = default);

    // ── 新增客户 ──
    Task<CustomerRequestRow> RequestCustomerAsync(string name, string? reason, CancellationToken ct = default);
    Task<IReadOnlyList<CustomerRequestRow>> PendingCustomerRequestsAsync(CancellationToken ct = default);
    Task<IReadOnlyList<CustomerRequestRow>> MyCustomerRequestsAsync(CancellationToken ct = default);
    Task ApproveCustomerAsync(Guid id, string? finalName, CancellationToken ct = default);
    Task RejectCustomerAsync(Guid id, string reason, CancellationToken ct = default);
    /// <summary>主管/管理员直接往客户名单里加。</summary>
    Task AddCustomerAsync(string name, CancellationToken ct = default);
}

public record DeptRow(Guid Id, string Name, Guid? ParentId, Guid? HeadUserId, string? HeadName, int SortOrder, int MemberCount);

public record ApprovalScope(bool All, IReadOnlySet<Guid> UserIds, bool IsHead)
{
    public bool Covers(Guid userId) => All || UserIds.Contains(userId);
    public bool IsApprover => All || IsHead;
}

public record ApproverInfo(bool AutoApprove, string? ApproverName);

public record CustomerRequestRow(Guid Id, string Name, string? Reason, Guid RequestedById, string RequesterName, string? RequesterDept,
    DateTimeOffset RequestedAt, CustomerRequestStatus Status, string? FinalName, string? ReviewNote, DateTimeOffset? ReviewedAt,
    IReadOnlyList<string> Similar);

/// <summary>整批导入组织架构（钉钉导出转成的 org.json）：部门树、主管、每个人的账号（默认口令，登录后必须先改）。
/// 可以反复跑（同步）：同名同上级的部门照旧用；已有的账号口令、账号名、角色都不动，只把部门和职位对上名单；
/// 名单里没有的账号只列出来、不动。dryRun 只算不存，先看一眼再导。</summary>
public interface IOrgImportService
{
    Task<OrgImportReport> ImportAsync(OrgImportData data, string defaultPassword, bool dryRun, CancellationToken ct = default);
}

public record OrgImportDept(string Key, string Name, string? ParentKey, string? HeadKey);
/// <summary>DeptKeys：这个人在名单里挂的全部部门（DeptKey 是其中选定的那个）。已有账号现在的部门在这里面就不挪。
/// Title：职位名，名单里没有就不填、不动。
/// Avatar：头像的图片地址。null 是名单里不带头像（表格导入），不动；空字符串是这个人没设头像，清掉。</summary>
public record OrgImportUser(string Key, string Username, string DisplayName, string? DeptKey,
    IReadOnlyList<string>? DeptKeys = null, string? Title = null, string? Avatar = null);
/// <summary>Source = DingTalk：名单是从钉钉接口拉的，Key 是钉钉里的编号（部门 dept_id、人员 userid），认上了记在部门和账号上，
/// 以后按编号认；账号名是按姓名现算的，新建时挑一个没被占的。Binds：人工指定的「账号名 → 钉钉人员编号」（重名分不清时用）。</summary>
public record OrgImportData(string? Company, IReadOnlyList<OrgImportDept> Departments, IReadOnlyList<OrgImportUser> Users,
    string? Source = null, IReadOnlyDictionary<string, string>? Binds = null)
{
    public const string DingTalk = "dingtalk";
}
/// <summary>UsersMoved：换了部门的已有账号（「谁：原部门 → 新部门」）。NotInSource：系统里在用、名单里没有的员工账号（没动）。
/// UsersNew：新建的账号（「账号名（姓名）」）。DeptChanges：部门改名、挪位置、钉钉里已经没有的部门。
/// AvatarsSet：头像有变化的账号数（新同步到的、换了的、清掉的）。</summary>
public record OrgImportReport(bool DryRun, int DeptsCreated, int DeptsExisting, int UsersCreated, IReadOnlyList<string> UsersExisting,
    int HeadsSet, string RoleName, bool RoleCreated, IReadOnlyList<string> Problems,
    IReadOnlyList<string> UsersMoved, int PositionsCreated, int TitlesSet, IReadOnlyList<string> NotInSource,
    IReadOnlyList<string> UsersNew, IReadOnlyList<string> DeptChanges, int AvatarsSet = 0);
