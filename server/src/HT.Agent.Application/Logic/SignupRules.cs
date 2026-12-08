using System.Text.RegularExpressions;
using HT.Agent.Domain;

namespace HT.Agent.Application.Logic;

/// <summary>
/// 员工自己注册：谁来审、填的对不对。
/// 管理岗交系统管理员；其余交职位所在部门的主管（本部门没设主管就往上找，到顶都没有交系统管理员）。
/// 主管能审他所管部门及下级部门里非管理岗的注册（和审资料一样）。
/// </summary>
public static partial class SignupRules
{
    /// <summary>这份注册交给谁：返回审批的那个部门（取它的主管）；null = 交系统管理员。</summary>
    public static OrgTree.Node? ApproverFor(IReadOnlyList<OrgTree.Node> nodes, bool isManager, Guid departmentId)
        => isManager ? null : OrgTree.ApproverDeptFor(nodes, departmentId, Guid.Empty);

    /// <summary>这个主管能不能审这份注册。</summary>
    public static bool HeadCanReview(IReadOnlyList<OrgTree.Node> nodes, Guid headId, bool isManager, Guid departmentId)
        => !isManager && OrgTree.ScopeOf(nodes, headId).Contains(departmentId);

    /// <summary>填的有问题就返回一句话（给注册的人看），没问题返回 null。</summary>
    public static string? Problem(string? displayName, string? username, string? password, string? employeeNo)
    {
        var name = (displayName ?? "").Trim();
        if (name.Length == 0) return "姓名要填";
        if (name.Length > 20) return "姓名最多 20 个字";
        if (!UsernameRe().IsMatch(username ?? "")) return "账号用 3–32 位字母、数字或 _ . -";
        if ((password ?? "").Length < 8) return "口令至少 8 位";
        if ((password ?? "").Length > 128) return "口令太长了";
        if ((employeeNo ?? "").Trim().Length > 32) return "工号最多 32 位";
        return null;
    }

    [GeneratedRegex(@"^[A-Za-z0-9_.\-]{3,32}$")]
    private static partial Regex UsernameRe();
}

/// <summary>
/// 只开资料夹：员工（系统管理员、总部审核人、客户以外）登录后只留上传资料和后台管理这几样权限，
/// 对话、项目、案例、价格查询、出文档、翻译这些先收掉——界面不显示，接口也拦住。关掉开关就恢复。
/// </summary>
public static class DriveOnlyMode
{
    private static readonly HashSet<string> Kept =
    [
        PermissionKeys.CorpusUpload, PermissionKeys.CorpusManage, PermissionKeys.KbManage, PermissionKeys.MetaManage,
        PermissionKeys.TemplateManage, PermissionKeys.UserManage, PermissionKeys.SystemConfig, PermissionKeys.AuditRead,
        PermissionKeys.PriceManage, PermissionKeys.CaseReview,
    ];

    public static bool Applies(bool on, string roleCode, UserKind kind)
        => on && kind == UserKind.Employee && roleCode is not (RoleCodes.Admin or RoleCodes.HqReviewer);

    public static IReadOnlyList<string> Filter(IEnumerable<string> permissions) => permissions.Where(Kept.Contains).ToList();
}

/// <summary>自己定的口令够不够：至少 8 位、字母和数字都要有、不能和原口令或账号名一样。</summary>
public static class PasswordRules
{
    public static string? Problem(string? password, string? old, string username)
    {
        var p = password ?? "";
        if (p.Length < 8) return "新口令至少 8 位";
        if (p.Length > 128) return "新口令太长了";
        if (!p.Any(char.IsLetter) || !p.Any(char.IsDigit)) return "新口令要有字母也要有数字";
        if (p == old) return "新口令不能和原来的一样";
        if (string.Equals(p, username, StringComparison.OrdinalIgnoreCase) || p.Contains(username, StringComparison.OrdinalIgnoreCase))
            return "新口令里不要带账号名";
        return null;
    }
}
