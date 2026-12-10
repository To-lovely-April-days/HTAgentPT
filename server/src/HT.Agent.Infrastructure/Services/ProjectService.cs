using HT.Agent.Application.Abstractions;
using HT.Agent.Domain;
using HT.Agent.Domain.Entities;
using HT.Agent.Infrastructure.Persistence;
using Microsoft.EntityFrameworkCore;

namespace HT.Agent.Infrastructure.Services;

/// <summary>项目台账（FR-3.3/3.4）。结构化查询、不经模型；
/// 合同金额是字段级机密（表 4-6、3.4 第五条）——裁剪在服务层做，前端拿不到就是拿不到。</summary>
public class ProjectService(AppDbContext db, IVocabService vocab, IAuditWriter audit, ICurrentUser me, IDocAccess access) : IProjectService
{
    private bool AmountVisible => me.Classifications.Contains(Classification.Confidential);

    public async Task<ProjectSearchResult> SearchAsync(ProjectSearchRequest req, CancellationToken ct = default)
    {
        var amountVisible = AmountVisible;
        // 无金额可见权限时金额筛选条件被忽略——若参与过滤，结果集合的变化本身就会泄露金额区间
        var amountFilterIgnored = !amountVisible && (req.AmountMin is not null || req.AmountMax is not null);

        var q = db.Projects.AsNoTracking().Where(p => p.CompanyId == me.CompanyId);
        q = ApplyCustomerScope(q);
        if (req.ProjectNos is not null)
        {
            // 项目编号来自已授权的企业资料检索结果。只允许回填现有台账行，
            // 不能由模型直接生成项目记录。
            var projectNos = req.ProjectNos
                .Where(x => !string.IsNullOrWhiteSpace(x))
                .Select(x => x.Trim())
                .Distinct(StringComparer.OrdinalIgnoreCase)
                .Take(200)
                .ToArray();
            q = projectNos.Length == 0
                ? q.Where(_ => false)
                : q.Where(p => projectNos.Contains(p.ProjectNo));
        }
        if (!string.IsNullOrWhiteSpace(req.CustomerName)) q = q.Where(p => p.CustomerName.Contains(req.CustomerName));
        if (req.YearFrom is not null) q = q.Where(p => p.Year >= req.YearFrom);
        if (req.YearTo is not null) q = q.Where(p => p.Year <= req.YearTo);
        if (!string.IsNullOrWhiteSpace(req.DeviceType)) q = q.Where(p => p.DeviceType.Contains(req.DeviceType)); // 「反应釜」能查到「高压反应釜」
        if (req.DeliveryStatus is not null) q = q.Where(p => p.DeliveryStatus == req.DeliveryStatus);
        // LocationHint 仍支持已有的文本候选查询；当 ProjectNos 同时存在时，
        // 资料检索已经完成语义定位，不能再用“华东”字符串二次过滤掉真实项目。
        if (!string.IsNullOrWhiteSpace(req.LocationHint) && req.ProjectNos is not { Count: > 0 })
        {
            var location = req.LocationHint.Trim();
            // 没有资料关联项目编号时，地点退化为客户名或规格参数候选；
            // 上层会在返回表格中明确标注“未核实实施地”。
            q = q.Where(p => p.CustomerName.Contains(location) ||
                             (p.SpecParams != null && p.SpecParams.Contains(location)));
        }
        if (!string.IsNullOrWhiteSpace(req.Keyword))
            q = q.Where(p => p.ProjectNo.Contains(req.Keyword) ||
                             (p.DeviceModel != null && p.DeviceModel.Contains(req.Keyword)) ||
                             (p.SpecParams != null && p.SpecParams.Contains(req.Keyword)));
        if (amountVisible)
        {
            if (req.AmountMin is not null) q = q.Where(p => p.ContractAmount >= req.AmountMin);
            if (req.AmountMax is not null) q = q.Where(p => p.ContractAmount <= req.AmountMax);
        }

        var rows = await q.OrderByDescending(p => p.Year).ThenByDescending(p => p.UpdatedAt)
            .Take(Math.Clamp(req.Limit, 1, 1000))
            .Select(p => new ProjectRow(p.ProjectNo, p.CustomerName, p.Year, p.DeviceType, p.DeviceModel,
                p.SpecParams, amountVisible ? p.ContractAmount : null, p.DeliveryStatus, p.OwnerId,
                db.Users.Where(u => u.Id == p.OwnerId).Select(u => u.DisplayName).FirstOrDefault(), p.UpdatedAt))
            .ToListAsync(ct);

        await audit.WriteAsync(new AuditEntry("project.search", AuditResult.Success,
            UserId: me.UserId, Username: me.Username, CompanyId: me.CompanyId,
            Detail: new
            {
                req.CustomerName, req.YearFrom, req.YearTo, req.DeviceType, req.DeliveryStatus,
                req.Keyword, req.LocationHint, rows = rows.Count, amountVisible, amountFilterIgnored
            }), ct);
        return new ProjectSearchResult(rows, amountVisible, amountFilterIgnored);
    }

    public async Task<ProjectDetail?> GetAsync(string projectNo, CancellationToken ct = default)
    {
        var amountVisible = AmountVisible;
        var p = await ApplyCustomerScope(db.Projects.AsNoTracking())
            .FirstOrDefaultAsync(x => x.ProjectNo == projectNo && x.CompanyId == me.CompanyId, ct);
        if (p is null) return null;

        // 关联文档按调用者密级过滤：列表本身也不能暴露拿不到的机密文档存在
        var docs = await db.DocMetadatas.AsNoTracking()
            .Where(m => m.ProjectNo == projectNo)
            .Join(db.Documents.AsNoTracking().VisibleTo(await access.ViewerAsync(ct), db.DocShares), m => m.DocumentId, d => d.Id, (m, d) => new { m, d })
            .Where(x => me.Classifications.Contains(x.d.Classification))
            .OrderByDescending(x => x.d.UploadedAt)
            .Select(x => new ProjectDocRow(x.d.Id, x.d.Title, x.m.DocCategory, x.d.Classification,
                x.d.ParseStatus, x.d.UploadedAt))
            .ToListAsync(ct);

        await audit.WriteAsync(new AuditEntry("project.get", AuditResult.Success,
            UserId: me.UserId, Username: me.Username, CompanyId: me.CompanyId,
            TargetType: "project", TargetId: projectNo), ct);
        var ownerName = p.OwnerId is null ? null
            : await db.Users.AsNoTracking().Where(u => u.Id == p.OwnerId).Select(u => u.DisplayName).FirstOrDefaultAsync(ct);
        var row = new ProjectRow(p.ProjectNo, p.CustomerName, p.Year, p.DeviceType, p.DeviceModel,
            p.SpecParams, amountVisible ? p.ContractAmount : null, p.DeliveryStatus, p.OwnerId, ownerName, p.UpdatedAt);
        return new ProjectDetail(row, docs);
    }

    /// <summary>客户账号仅见本人名下项目（表 3-1、FR-7.4）：经客户设备台账（customer_device.project_no）
    /// 关联，行级过滤在 SQL 内完成。员工账号不受此限。这是数据范围，不是权限开关——
    /// 即便管理员给客户角色配上 project.search，可见面也只剩本人项目。</summary>
    private IQueryable<Project> ApplyCustomerScope(IQueryable<Project> q)
    {
        if (string.IsNullOrEmpty(me.CustomerNo)) return q;
        var customerNo = me.CustomerNo;
        return q.Where(p => db.CustomerDevices.Any(cd => cd.CustomerNo == customerNo && cd.ProjectNo == p.ProjectNo));
    }

    public async Task CreateAsync(ProjectEdit edit, CancellationToken ct = default)
    {
        await ValidateAsync(edit, ct);
        if (await db.Projects.AnyAsync(p => p.ProjectNo == edit.ProjectNo, ct))
            throw new DomainRuleException("PROJECT_EXISTS", $"项目编号 {edit.ProjectNo} 已存在");
        db.Projects.Add(new Project
        {
            ProjectNo = edit.ProjectNo.Trim(),
            CompanyId = me.CompanyId,
            CustomerName = edit.CustomerName.Trim(),
            Year = edit.Year,
            DeviceType = edit.DeviceType,
            DeviceModel = edit.DeviceModel,
            SpecParams = edit.SpecParams,
            ContractAmount = edit.ContractAmount,
            DeliveryStatus = edit.DeliveryStatus,
            OwnerId = edit.OwnerId,
            DocPath = edit.DocPath,
            CreatedAt = DateTimeOffset.UtcNow,
            UpdatedAt = DateTimeOffset.UtcNow
        });
        await db.SaveChangesAsync(ct);
        await Log("project.create", edit.ProjectNo, ct);
    }

    public async Task UpdateAsync(string projectNo, ProjectEdit edit, CancellationToken ct = default)
    {
        await ValidateAsync(edit, ct);
        var p = await db.Projects.FirstOrDefaultAsync(x => x.ProjectNo == projectNo && x.CompanyId == me.CompanyId, ct)
            ?? throw new DomainRuleException("PROJECT_NOT_FOUND", "项目不存在");
        p.CustomerName = edit.CustomerName.Trim();
        p.Year = edit.Year;
        p.DeviceType = edit.DeviceType;
        p.DeviceModel = edit.DeviceModel;
        p.SpecParams = edit.SpecParams;
        p.ContractAmount = edit.ContractAmount;
        p.DeliveryStatus = edit.DeliveryStatus;
        p.OwnerId = edit.OwnerId;
        p.DocPath = edit.DocPath;
        p.UpdatedAt = DateTimeOffset.UtcNow;
        await db.SaveChangesAsync(ct);
        await Log("project.update", projectNo, ct);
    }

    private async Task ValidateAsync(ProjectEdit edit, CancellationToken ct)
    {
        if (string.IsNullOrWhiteSpace(edit.ProjectNo))
            throw new DomainRuleException("PROJECT_NO_REQUIRED", "项目编号必填（表 4-6 主键）");
        if (string.IsNullOrWhiteSpace(edit.CustomerName))
            throw new DomainRuleException("CUSTOMER_REQUIRED", "客户名称必填");
        if (edit.Year < 1990 || edit.Year > 2100)
            throw new DomainRuleException("YEAR_INVALID", "年份须为四位数字");
        if (!await vocab.IsValidAsync(VocabKeys.DeviceType, edit.DeviceType, ct))
            throw new DomainRuleException("DEVICE_TYPE_INVALID", $"设备类型「{edit.DeviceType}」不在受控词表中");
    }

    private Task Log(string action, string projectNo, CancellationToken ct)
        => audit.WriteAsync(new AuditEntry(action, AuditResult.Success,
            UserId: me.UserId, Username: me.Username, CompanyId: me.CompanyId,
            TargetType: "project", TargetId: projectNo), ct);
}
