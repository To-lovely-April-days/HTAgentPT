namespace HT.Agent.Domain.Entities;

/// <summary>部门（组织架构树的一个节点）。公司 → 部门 → 下级部门 → 人员。
/// 功能权限仍按角色给；部门只决定「谁审、谁管」：员工上传的文件和新增客户申请交给所在部门的主管，
/// 本部门没设主管就往上找，到顶都没有就交系统管理员。</summary>
public class Department
{
    public Guid Id { get; set; }
    public Guid CompanyId { get; set; }
    public required string Name { get; set; }
    public Guid? ParentId { get; set; }
    public Guid? HeadUserId { get; set; }
    /// <summary>这个部门在钉钉里的编号（dept_id）。和钉钉同步时按它认部门：钉钉里改名、挪位置，这里跟着改。手动建的为空。</summary>
    public string? DingDeptId { get; set; }
    public int SortOrder { get; set; }
    public DateTimeOffset CreatedAt { get; set; }
}

/// <summary>一份文档除主资料库（Document.KbId）以外还挂在哪些库里。
/// 一份文件只存一份、只解析一次；检索时按这张表认它也属于这些库。</summary>
public class DocumentKb
{
    public Guid DocumentId { get; set; }
    public Guid KbId { get; set; }
}

public enum CustomerRequestStatus
{
    Pending,
    Approved,
    Rejected
}

/// <summary>新增客户申请：员工上传时客户名单里没有这个客户，提给部门主管确认；通过后进客户名单。</summary>
public class CustomerRequest
{
    public Guid Id { get; set; }
    public Guid CompanyId { get; set; }
    public required string Name { get; set; }
    public string? Reason { get; set; }
    public Guid RequestedById { get; set; }
    public DateTimeOffset RequestedAt { get; set; }
    public CustomerRequestStatus Status { get; set; } = CustomerRequestStatus.Pending;
    /// <summary>主管改名后通过时的最终名称；否则同 Name。</summary>
    public string? FinalName { get; set; }
    public string? ReviewNote { get; set; }
    public Guid? ReviewedById { get; set; }
    public DateTimeOffset? ReviewedAt { get; set; }
}

/// <summary>职位：员工注册时从这里选。职位定了部门、审批人（管理岗交系统管理员，其余交部门主管）和通过后的角色。</summary>
public class Position
{
    public Guid Id { get; set; }
    public Guid CompanyId { get; set; }
    public required string Name { get; set; }
    public Guid DepartmentId { get; set; }
    /// <summary>管理岗：选它注册的由系统管理员审批，通过时可以顺带设为部门主管。</summary>
    public bool IsManager { get; set; }
    /// <summary>审批通过后账号的角色。</summary>
    public Guid RoleId { get; set; }
    /// <summary>停用后注册时不再显示，已在职的人不受影响。</summary>
    public bool IsActive { get; set; } = true;
    public int SortOrder { get; set; }
    public DateTimeOffset CreatedAt { get; set; }
}

/// <summary>员工自己提交的注册：审批通过才建账号（建之前不能登录）；驳回写原因，改了能用同一个账号名重新提交。</summary>
public class Signup
{
    public Guid Id { get; set; }
    public Guid CompanyId { get; set; }
    public required string Username { get; set; }
    public required string DisplayName { get; set; }
    public string? EmployeeNo { get; set; }
    public required string PasswordHash { get; set; }
    public Guid PositionId { get; set; }
    public SignupStatus Status { get; set; } = SignupStatus.Pending;
    public string? Note { get; set; }
    public DateTimeOffset SubmittedAt { get; set; }
    public Guid? ReviewedById { get; set; }
    public DateTimeOffset? ReviewedAt { get; set; }
    /// <summary>通过后建的账号。</summary>
    public Guid? UserId { get; set; }
}
