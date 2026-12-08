using HT.Agent.Domain;

namespace HT.Agent.Application.Logic;

/// <summary>
/// 当前这个人能看哪些人交的「不对全公司」的资料（资料夹里的文件默认只有本人和主管能查）。
/// OwnerOk：本人 + 他当主管管着的人（本部门及下级部门）；DeptOk：再加上同部门的同事。
/// 检索 SQL、下载、读原文、项目资料列表都按这一份判断——换个接口不能就拿得到。
/// </summary>
public sealed record DocViewer(Guid Me, Guid[] OwnerOk, Guid[] DeptOk)
{
    public static DocViewer Of(Guid me, IEnumerable<Guid> headOver, IEnumerable<Guid> deptMates)
    {
        var owner = headOver.Append(me).Distinct().ToArray();
        return new DocViewer(me, owner, owner.Concat(deptMates).Distinct().ToArray());
    }

    public bool CanSee(DocVisibility visibility, Guid uploadedBy) => visibility switch
    {
        DocVisibility.Owner => OwnerOk.Contains(uploadedBy),
        DocVisibility.Department => DeptOk.Contains(uploadedBy),
        _ => true,
    };
}
