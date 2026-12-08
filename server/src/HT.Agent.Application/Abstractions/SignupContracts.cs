using HT.Agent.Domain;

namespace HT.Agent.Application.Abstractions;

/// <summary>员工自己注册（选职位）→ 管理岗交系统管理员、其余交部门主管审 → 通过才建账号。</summary>
public interface ISignupService
{
    /// <summary>登录页要的：能不能自己注册、是不是只开资料夹（不用登录）。</summary>
    Task<SignupOptions> OptionsAsync(CancellationToken ct = default);
    /// <summary>注册时能选的职位（启用中的），带上交给谁审（不用登录）。</summary>
    Task<IReadOnlyList<PositionPick>> PickListAsync(CancellationToken ct = default);
    Task<SignupState> SubmitAsync(SignupRequest req, CancellationToken ct = default);
    /// <summary>登录时账号还没建：口令对得上的注册，告诉他在等谁、或者为什么没通过；对不上返回 null。</summary>
    Task<SignupState?> StateForLoginAsync(string username, string password, CancellationToken ct = default);
    /// <summary>归我审的注册：主管看本部门（含下级）非管理岗的；系统管理员看管理岗的和没主管可找的（all=true 看全部）。</summary>
    Task<IReadOnlyList<SignupRow>> PendingAsync(bool all = false, CancellationToken ct = default);
    Task ApproveAsync(Guid id, bool setHead, CancellationToken ct = default);
    Task RejectAsync(Guid id, string reason, CancellationToken ct = default);
}

/// <summary>职位表（管理员维护）。</summary>
public interface IPositionService
{
    Task<IReadOnlyList<PositionRow>> ListAsync(CancellationToken ct = default);
    Task<PositionRow> SaveAsync(Guid? id, PositionEdit edit, CancellationToken ct = default);
    Task DeleteAsync(Guid id, CancellationToken ct = default);
}

public record SignupOptions(bool Signup, bool DriveOnly);
public record PositionPick(Guid Id, string Name, Guid DepartmentId, string DepartmentName, bool IsManager, string ApproverName);
public record SignupRequest(string DisplayName, string Username, string Password, string? EmployeeNo, Guid PositionId, string? Ip);
/// <summary>注册现在的状态（提交后、登录时显示）。</summary>
public record SignupState(SignupStatus Status, string DisplayName, string Username, string PositionName, string DepartmentName,
    string ApproverName, string? Note);
public record SignupRow(Guid Id, string DisplayName, string Username, string? EmployeeNo, Guid PositionId, string PositionName,
    bool IsManager, Guid DepartmentId, string DepartmentName, string RoleName, string? CurrentHeadName, bool ForAdmin, DateTimeOffset SubmittedAt);
public record PositionRow(Guid Id, string Name, Guid DepartmentId, string DepartmentName, bool IsManager, Guid RoleId, string RoleName,
    bool IsActive, int SortOrder, int Members, int Pending);
public record PositionEdit(string Name, Guid DepartmentId, bool IsManager, Guid RoleId, bool IsActive, int SortOrder);
