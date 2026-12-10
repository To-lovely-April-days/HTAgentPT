using HT.Agent.Domain;

namespace HT.Agent.Application.Logic;

/// <summary>
/// 当前这个人能看哪些人交的「不对全公司」的资料（资料夹里的文件默认只有本人和主管能查）。
/// OwnerOk：本人 + 他当主管管着的人（本部门及下级部门）；DeptOk：再加上同部门的同事；
/// DeptChain：自己所在部门和它的各级上级（别人分享给其中任何一个，自己都能查到——分享给上级部门就含下面所有部门）。
/// 检索 SQL、下载、读原文、项目资料列表都按这一份判断——换个接口不能就拿得到。
/// </summary>
public sealed record DocViewer(Guid Me, Guid[] OwnerOk, Guid[] DeptOk, Guid[] DeptChain)
{
    public static DocViewer Of(Guid me, IEnumerable<Guid> headOver, IEnumerable<Guid> deptMates, IEnumerable<Guid>? deptChain = null)
    {
        var owner = headOver.Append(me).Distinct().ToArray();
        return new DocViewer(me, owner, owner.Concat(deptMates).Distinct().ToArray(), (deptChain ?? []).Distinct().ToArray());
    }

    /// <summary>sharedTo：可见范围是「指定部门」时分享给的部门。</summary>
    public bool CanSee(DocVisibility visibility, Guid uploadedBy, IEnumerable<Guid>? sharedTo = null) => visibility switch
    {
        DocVisibility.Owner => OwnerOk.Contains(uploadedBy),
        DocVisibility.Department => DeptOk.Contains(uploadedBy),
        DocVisibility.Departments => OwnerOk.Contains(uploadedBy) || (sharedTo ?? []).Any(DeptChain.Contains),
        _ => true,
    };

    /// <summary>我所在部门和各级上级：nodes 是本公司的部门树。</summary>
    public static IReadOnlyList<Guid> ChainOf(Guid? deptId, IReadOnlyList<OrgTree.Node> nodes)
    {
        var byId = nodes.ToDictionary(n => n.Id);
        var chain = new List<Guid>();
        for (var cur = deptId; cur is not null && byId.TryGetValue(cur.Value, out var n) && !chain.Contains(n.Id); cur = n.ParentId)
            chain.Add(n.Id);
        return chain;
    }
}
