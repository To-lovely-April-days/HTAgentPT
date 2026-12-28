namespace HT.Agent.Domain.Entities;

/// <summary>公司。新公司复制是既定目标（10.4），公司信息一律不硬编码。</summary>
public class Company
{
    public Guid Id { get; set; }
    public required string Code { get; set; }
    public required string Name { get; set; }
    public string? ShortName { get; set; }
    public bool IsActive { get; set; } = true;
    public DateTimeOffset CreatedAt { get; set; }
}

/// <summary>角色。角色与可访问密级的映射可配置，新增角色无需改动代码（FR-7.2）。</summary>
public class Role
{
    public Guid Id { get; set; }
    public required string Code { get; set; }
    public required string Name { get; set; }
    /// <summary>可访问密级集合（表 3-1）。</summary>
    public List<Classification> Classifications { get; set; } = [];
    /// <summary>功能权限键集合（表 3-2 功能权限矩阵，见 PermissionKeys）。</summary>
    public List<string> Permissions { get; set; } = [];
    /// <summary>系统内置角色不可删除（售前/售后/客户/管理员/总部审核人）。</summary>
    public bool IsSystem { get; set; }
    /// <summary>角色的备注（比如管理员：问答默认开着，不想让管理员用聊天就在角色里去掉）。</summary>
    public string? Note { get; set; }
}

/// <summary>用户（表 7-1 app_user）。绑定角色与所属公司；客户账号额外绑定客户编号。</summary>
public class AppUser
{
    public Guid Id { get; set; }
    public required string Username { get; set; }
    public required string DisplayName { get; set; }
    public string? EmployeeNo { get; set; }
    public string? Department { get; set; }
    /// <summary>所在部门（组织架构树）。为空即「未分配部门」，审批交系统管理员。</summary>
    public Guid? DepartmentId { get; set; }
    /// <summary>职位（职位表里的一项）。自己注册的按选的职位定；管理员手动建的可以不填。</summary>
    public Guid? PositionId { get; set; }
    /// <summary>这个人在钉钉里的编号（userid）。和钉钉同步时按它认人：改名、同音、重名都不会认错。没同步过的为空。</summary>
    public string? DingUserId { get; set; }
    /// <summary>头像的图片地址（从钉钉同步来的）。网页不直接用它：服务器下载存一份，按 /api/avatars/编号 给。没有头像的为空。</summary>
    public string? AvatarUrl { get; set; }
    /// <summary>本人关掉了助手的长期记忆。</summary>
    public bool MemoryOff { get; set; }
    /// <summary>首页「为你推荐」按这些方向推文献（JSON 字符串数组，存方向的名字）。为空 = 还没选过；"[]" = 选过、点了跳过。</summary>
    public string? Interests { get; set; }
    /// <summary>本人在「技能库」里卸载的技能（JSON 字符串数组，存技能代号）。卸载了的不在「＋ → 技能」里，助手答这个人的问题时也不翻看。</summary>
    public string? SkillsOff { get; set; }
    public required string PasswordHash { get; set; }
    public UserKind Kind { get; set; } = UserKind.Employee;
    /// <summary>客户账号绑定的客户编号，仅可见本人名下项目（FR-7.4）。</summary>
    public string? CustomerNo { get; set; }
    public Guid? RoleId { get; set; }
    public Role? Role { get; set; }
    public Guid CompanyId { get; set; }
    public Company? Company { get; set; }
    /// <summary>停用后立即失去全部访问权（FR-7.1）。</summary>
    public bool IsActive { get; set; } = true;
    public DateTimeOffset? DeactivatedAt { get; set; }
    /// <summary>同账号多终端互斥（决策 4）：仅此会话标识有效，新登录顶掉旧会话。</summary>
    public Guid? ActiveSessionId { get; set; }
    public string? ActiveTerminalId { get; set; }
    public DateTimeOffset? LastLoginAt { get; set; }
    /// <summary>不做自助改密（决策 2）：口令只能由管理员重置，重置本身入审计。</summary>
    public DateTimeOffset? PasswordResetAt { get; set; }
    public Guid? PasswordResetBy { get; set; }
    /// <summary>登录后必须先改口令（批量开的默认口令、管理员重置过的）：改之前除了改口令什么都做不了。</summary>
    public bool MustChangePassword { get; set; }
    public DateTimeOffset CreatedAt { get; set; }
}

/// <summary>远程接入终端绑定（FR-9.7）：账号一人一号并与终端绑定，接入记录纳入审计。</summary>
public class UserTerminal
{
    public Guid Id { get; set; }
    public Guid UserId { get; set; }
    public AppUser? User { get; set; }
    public required string TerminalId { get; set; }
    public required string Name { get; set; }
    public bool IsActive { get; set; } = true;
    public DateTimeOffset BoundAt { get; set; }
    public DateTimeOffset? LastSeenAt { get; set; }
    public string? LastIp { get; set; }
}

/// <summary>
/// 桌面客户端的钥匙（在外面经云服务器中转连进来用的）。在云服务器上提前生成好一批，导进来放着：
/// 门铃钥匙（IsDoor）编在客户端里、人人相同，只能碰到「登录换钥匙」这一个入口，这里只记它的通道地址；
/// 备用钥匙存着配置原文，谁在客户端里第一次登录成功，就发一把给他那台电脑，以后那台电脑一直用这一把。
/// 收回（RevokedAt）以后这把钥匙的通道地址再过来的请求一律拒绝，钥匙不再发给别人。
/// 收回有两种：管理员在后台点的；一个账号登记的电脑满了、又在新电脑上登录，最早登记的那台自动被挤掉。
/// </summary>
public class RemoteKey
{
    public Guid Id { get; set; }
    /// <summary>云服务器上起的名字，如 rtqen-pool-001。</summary>
    public required string Name { get; set; }
    /// <summary>这把钥匙在通道里的地址，如 10.8.0.11。中转保证了每把钥匙只能用自己的地址。</summary>
    public required string Address { get; set; }
    public bool IsDoor { get; set; }
    /// <summary>发给客户端的配置原文（门铃钥匙不存）。</summary>
    public string? Conf { get; set; }
    public Guid? UserId { get; set; }
    /// <summary>客户端给自己那台电脑编的号：同一个人同一台电脑再登录，拿回的还是原来那把。</summary>
    public string? DeviceId { get; set; }
    public string? DeviceName { get; set; }
    public DateTimeOffset? IssuedAt { get; set; }
    public DateTimeOffset? RevokedAt { get; set; }
    public DateTimeOffset CreatedAt { get; set; }
}
