using HT.Agent.Application.Abstractions;
using HT.Agent.Infrastructure.Clients;

namespace HT.Agent.Infrastructure.Services;

/// <summary>和钉钉同步组织架构：从钉钉接口拉部门和人，整理成导入用的名单，交给 <see cref="IOrgImportService"/>（规则都在那边）。
/// 名字的整理和账号名的算法见 <see cref="OrgNames"/>；名字里带「测试」的不同步。
/// 一个人在几个部门：他当主管（排第一个）的那个部门优先，否则取钉钉给的第一个；全部部门一起带上，已有账号现在的部门是其中之一就不挪。</summary>
public class DingTalkSyncService(DingTalkClient ding, IOrgImportService import)
{
    public async Task<OrgImportReport> SyncAsync(string defaultPassword, IReadOnlyDictionary<string, string>? binds, bool dryRun, CancellationToken ct)
    {
        var org = await ding.FetchOrgAsync(ct);
        return await import.ImportAsync(ToImport(org, binds), defaultPassword, dryRun, ct);
    }

    internal static OrgImportData ToImport(DingTalkClient.Org org, IReadOnlyDictionary<string, string>? binds)
    {
        var deptIds = org.Depts.Select(d => d.Id).ToHashSet();
        var depts = org.Depts
            .Select(d => new OrgImportDept(d.Id, d.Name, d.ParentId is not null && deptIds.Contains(d.ParentId) ? d.ParentId : null, d.ManagerIds.FirstOrDefault()))
            .ToList();
        // 人 → 他排第一个主管的那些部门
        var heads = org.Depts.Where(d => d.ManagerIds.Count > 0).ToLookup(d => d.ManagerIds[0], d => d.Id);

        var users = new List<OrgImportUser>();
        foreach (var p in org.People)
        {
            if (OrgNames.IsTest(p.Name)) continue;
            var display = OrgNames.Display(p.Name);
            var mine = p.DeptIds.Where(deptIds.Contains).Distinct().ToList();
            var primary = mine.FirstOrDefault(id => heads[p.UserId].Contains(id)) ?? mine.FirstOrDefault();
            // 头像：钉钉里没设的传空字符串（清掉我们这边存的），不是 null（null 是「不动」）
            users.Add(new OrgImportUser(p.UserId, OrgNames.Username(display), display, primary, mine, p.Title, p.Avatar ?? ""));
        }
        var company = org.Depts.FirstOrDefault(d => d.ParentId is null)?.Name;
        return new OrgImportData(company, depts, users, OrgImportData.DingTalk, binds);
    }
}
