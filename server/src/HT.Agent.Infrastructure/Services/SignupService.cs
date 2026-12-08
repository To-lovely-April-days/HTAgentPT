using HT.Agent.Application.Abstractions;
using HT.Agent.Application.Logic;
using HT.Agent.Domain;
using HT.Agent.Domain.Entities;
using HT.Agent.Infrastructure.Persistence;
using Microsoft.EntityFrameworkCore;

namespace HT.Agent.Infrastructure.Services;

/// <summary>员工自己注册（见 ISignupService）。审批通过才建账号；每一步写审计。</summary>
public class SignupService(AppDbContext db, IPasswordHasher hasher, IRuntimeConfig config, IAuditWriter audit, ICurrentUser me) : ISignupService
{
    private const int MaxPending = 300;   // 防有人刷注册

    private async Task<List<OrgTree.Node>> NodesAsync(Guid companyId, CancellationToken ct)
        => await db.Departments.AsNoTracking().Where(d => d.CompanyId == companyId)
            .Select(d => new OrgTree.Node(d.Id, d.ParentId, d.HeadUserId, d.Name)).ToListAsync(ct);

    private async Task<string> ApproverNameAsync(List<OrgTree.Node> nodes, bool isManager, Guid deptId, CancellationToken ct)
    {
        var dept = SignupRules.ApproverFor(nodes, isManager, deptId);
        if (dept?.HeadUserId is null) return "系统管理员";
        var name = await db.Users.AsNoTracking().Where(u => u.Id == dept.HeadUserId).Select(u => u.DisplayName).FirstOrDefaultAsync(ct);
        return name is null ? "系统管理员" : $"{dept.Name}主管 {name}";
    }

    public async Task<SignupOptions> OptionsAsync(CancellationToken ct = default)
        => new(await config.GetStringAsync(ConfigKeys.SelfSignup, "off", ct) == "on",
               await config.GetStringAsync(ConfigKeys.DriveOnly, "off", ct) == "on");

    public async Task<IReadOnlyList<PositionPick>> PickListAsync(CancellationToken ct = default)
    {
        if (!(await OptionsAsync(ct)).Signup) return [];
        var rows = await db.Positions.AsNoTracking().Where(p => p.IsActive)
            .Join(db.Departments.AsNoTracking(), p => p.DepartmentId, d => d.Id, (p, d) => new { p, d })
            .OrderBy(x => x.d.SortOrder).ThenBy(x => x.d.Name).ThenBy(x => x.p.SortOrder).ThenBy(x => x.p.Name)
            .ToListAsync(ct);
        var nodesBy = new Dictionary<Guid, List<OrgTree.Node>>();
        var list = new List<PositionPick>();
        foreach (var x in rows)
        {
            if (!nodesBy.TryGetValue(x.p.CompanyId, out var nodes)) nodesBy[x.p.CompanyId] = nodes = await NodesAsync(x.p.CompanyId, ct);
            list.Add(new PositionPick(x.p.Id, x.p.Name, x.d.Id, x.d.Name, x.p.IsManager, await ApproverNameAsync(nodes, x.p.IsManager, x.d.Id, ct)));
        }
        return list;
    }

    private async Task<SignupState> StateAsync(Signup s, CancellationToken ct)
    {
        var pos = await db.Positions.AsNoTracking().FirstOrDefaultAsync(p => p.Id == s.PositionId, ct);
        var dept = pos is null ? null : await db.Departments.AsNoTracking().FirstOrDefaultAsync(d => d.Id == pos.DepartmentId, ct);
        var approver = pos is null ? "系统管理员" : await ApproverNameAsync(await NodesAsync(pos.CompanyId, ct), pos.IsManager, pos.DepartmentId, ct);
        return new SignupState(s.Status, s.DisplayName, s.Username, pos?.Name ?? "（职位已删）", dept?.Name ?? "", approver, s.Note);
    }

    public async Task<SignupState> SubmitAsync(SignupRequest req, CancellationToken ct = default)
    {
        if (!(await OptionsAsync(ct)).Signup)
            throw new ForbiddenException("SIGNUP_OFF", "现在不开放自己注册，请找系统管理员开账号。");
        var problem = SignupRules.Problem(req.DisplayName, req.Username, req.Password, req.EmployeeNo);
        if (problem is not null) throw new DomainRuleException("SIGNUP_INVALID", problem);
        var pos = await db.Positions.AsNoTracking().FirstOrDefaultAsync(p => p.Id == req.PositionId && p.IsActive, ct)
                  ?? throw new DomainRuleException("POSITION_NOT_FOUND", "这个职位不能选了，刷新页面重新选");
        var username = req.Username.Trim();
        var lower = username.ToLower();
        if (await db.Users.AnyAsync(u => u.Username.ToLower() == lower, ct))
            throw new DomainRuleException("USERNAME_TAKEN", "这个账号名已经有人用了，换一个");

        // 被驳回的可以用同一个账号名改了重新提交；还在等审批的不能重复提交
        var existing = await db.Signups.Where(s => s.Username.ToLower() == lower && s.Status != SignupStatus.Approved).ToListAsync(ct);
        if (existing.Any(s => s.Status == SignupStatus.Pending))
            throw new DomainRuleException("SIGNUP_PENDING", "这个账号名已经提交过注册，正在等审批");
        if (await db.Signups.CountAsync(s => s.Status == SignupStatus.Pending, ct) >= MaxPending)
            throw new DomainRuleException("SIGNUP_BUSY", "等审批的注册太多了，请先找主管处理，稍后再提交");

        var s = existing.FirstOrDefault() ?? new Signup { Id = Guid.NewGuid(), Username = username, DisplayName = "", PasswordHash = "" };
        if (existing.Count == 0) db.Signups.Add(s);
        s.CompanyId = pos.CompanyId;
        s.Username = username;
        s.DisplayName = req.DisplayName.Trim();
        s.EmployeeNo = string.IsNullOrWhiteSpace(req.EmployeeNo) ? null : req.EmployeeNo.Trim();
        s.PasswordHash = hasher.Hash(req.Password);
        s.PositionId = pos.Id;
        s.Status = SignupStatus.Pending;
        s.Note = null;
        s.SubmittedAt = DateTimeOffset.UtcNow;
        s.ReviewedById = null;
        s.ReviewedAt = null;
        await db.SaveChangesAsync(ct);
        await audit.WriteAsync(new AuditEntry("signup.submit", AuditResult.Success, Username: username, CompanyId: pos.CompanyId,
            TargetType: "signup", TargetId: s.Id.ToString(), Detail: new { position = pos.Name, resubmit = existing.Count > 0 }, Ip: req.Ip), ct);
        return await StateAsync(s, ct);
    }

    public async Task<SignupState?> StateForLoginAsync(string username, string password, CancellationToken ct = default)
    {
        var s = await db.Signups.AsNoTracking().Where(x => x.Username == username && x.Status != SignupStatus.Approved)
            .OrderByDescending(x => x.SubmittedAt).FirstOrDefaultAsync(ct);
        if (s is null || !hasher.Verify(password, s.PasswordHash)) return null;
        return await StateAsync(s, ct);
    }

    // ── 审批 ─────────────────────────────────────────────
    private bool IsAdmin => me.Permissions.Contains(PermissionKeys.UserManage);

    private async Task<List<(Signup S, Position? P, bool ForAdmin, bool Mine)>> ReviewableAsync(bool all, CancellationToken ct)
    {
        var nodes = await NodesAsync(me.CompanyId, ct);
        var list = await db.Signups.Where(s => s.CompanyId == me.CompanyId && s.Status == SignupStatus.Pending).OrderBy(s => s.SubmittedAt).ToListAsync(ct);
        var posIds = list.Select(s => s.PositionId).Distinct().ToList();
        var positions = await db.Positions.AsNoTracking().Where(p => posIds.Contains(p.Id)).ToDictionaryAsync(p => p.Id, ct);
        var result = new List<(Signup, Position?, bool, bool)>();
        foreach (var s in list)
        {
            var p = positions.GetValueOrDefault(s.PositionId);
            var forAdmin = p is null || SignupRules.ApproverFor(nodes, p.IsManager, p.DepartmentId) is null;
            var head = p is not null && SignupRules.HeadCanReview(nodes, me.UserId, p.IsManager, p.DepartmentId);
            var mine = head || (IsAdmin && (all || forAdmin));
            if (mine) result.Add((s, p, forAdmin, head || IsAdmin));
        }
        return result;
    }

    public async Task<IReadOnlyList<SignupRow>> PendingAsync(bool all = false, CancellationToken ct = default)
    {
        var rows = await ReviewableAsync(all, ct);
        var deptIds = rows.Where(r => r.P is not null).Select(r => r.P!.DepartmentId).Distinct().ToList();
        var depts = await db.Departments.AsNoTracking().Where(d => deptIds.Contains(d.Id)).ToDictionaryAsync(d => d.Id, ct);
        var roleIds = rows.Where(r => r.P is not null).Select(r => r.P!.RoleId).Distinct().ToList();
        var roles = await db.Roles.AsNoTracking().Where(r => roleIds.Contains(r.Id)).ToDictionaryAsync(r => r.Id, r => r.Name, ct);
        var headIds = depts.Values.Where(d => d.HeadUserId != null).Select(d => d.HeadUserId!.Value).ToList();
        var heads = await db.Users.AsNoTracking().Where(u => headIds.Contains(u.Id)).ToDictionaryAsync(u => u.Id, u => u.DisplayName, ct);
        return rows.Select(r =>
        {
            var d = r.P is null ? null : depts.GetValueOrDefault(r.P.DepartmentId);
            return new SignupRow(r.S.Id, r.S.DisplayName, r.S.Username, r.S.EmployeeNo, r.S.PositionId, r.P?.Name ?? "（职位已删）",
                r.P?.IsManager ?? false, d?.Id ?? Guid.Empty, d?.Name ?? "", r.P is null ? "" : roles.GetValueOrDefault(r.P.RoleId) ?? "",
                d?.HeadUserId is null ? null : heads.GetValueOrDefault(d.HeadUserId.Value), r.ForAdmin, r.S.SubmittedAt);
        }).ToList();
    }

    /// <summary>归我审、还在等的那份；不归我（或已处理）的拒绝并留痕。</summary>
    private async Task<(Signup S, Position? P)> PickAsync(Guid id, CancellationToken ct)
    {
        var hit = (await ReviewableAsync(true, ct)).FirstOrDefault(r => r.S.Id == id);
        if (hit.S is null)
        {
            await audit.WriteAsync(new AuditEntry("signup.review", AuditResult.Denied, UserId: me.UserId, Username: me.Username,
                CompanyId: me.CompanyId, TargetType: "signup", TargetId: id.ToString()), ct);
            throw new ForbiddenException("FORBIDDEN_SIGNUP", "这份注册不归你审，或者已经有人处理了。");
        }
        return (hit.S, hit.P);
    }

    public async Task ApproveAsync(Guid id, bool setHead, CancellationToken ct = default)
    {
        var (s, pos) = await PickAsync(id, ct);
        var p = pos ?? throw new DomainRuleException("POSITION_NOT_FOUND", "他选的职位已经删了，只能驳回让他重新选");
        var lower = s.Username.ToLower();
        if (await db.Users.AnyAsync(u => u.Username.ToLower() == lower, ct))
            throw new DomainRuleException("USERNAME_TAKEN", $"账号名「{s.Username}」已经被别的账号占了，只能驳回让他换一个");
        var dept = await db.Departments.FirstAsync(d => d.Id == p.DepartmentId, ct);
        var now = DateTimeOffset.UtcNow;
        var user = new AppUser
        {
            Id = Guid.NewGuid(), Username = s.Username, DisplayName = s.DisplayName, EmployeeNo = s.EmployeeNo,
            PasswordHash = s.PasswordHash, Kind = UserKind.Employee, RoleId = p.RoleId, CompanyId = p.CompanyId,
            DepartmentId = p.DepartmentId, Department = dept.Name, PositionId = p.Id, IsActive = true, CreatedAt = now,
        };
        db.Users.Add(user);
        // 管理岗：系统管理员通过时可以顺带设为部门主管
        var madeHead = setHead && p.IsManager && IsAdmin;
        if (madeHead) dept.HeadUserId = user.Id;
        s.Status = SignupStatus.Approved;
        s.ReviewedById = me.UserId;
        s.ReviewedAt = now;
        s.UserId = user.Id;
        await db.SaveChangesAsync(ct);
        await audit.WriteAsync(new AuditEntry("signup.approve", AuditResult.Success, UserId: me.UserId, Username: me.Username,
            CompanyId: me.CompanyId, TargetType: "user", TargetId: user.Id.ToString(),
            Detail: new { s.Username, position = p.Name, dept = dept.Name, madeHead }), ct);
    }

    public async Task RejectAsync(Guid id, string reason, CancellationToken ct = default)
    {
        reason = (reason ?? "").Trim();
        if (reason.Length == 0) throw new DomainRuleException("REJECT_REASON_REQUIRED", "驳回要写原因，他登录时能看到");
        var (s, _) = await PickAsync(id, ct);   // 职位删了的也能驳回
        s.Status = SignupStatus.Rejected;
        s.Note = reason.Length > 300 ? reason[..300] : reason;
        s.ReviewedById = me.UserId;
        s.ReviewedAt = DateTimeOffset.UtcNow;
        await db.SaveChangesAsync(ct);
        await audit.WriteAsync(new AuditEntry("signup.reject", AuditResult.Success, UserId: me.UserId, Username: me.Username,
            CompanyId: me.CompanyId, TargetType: "signup", TargetId: id.ToString(), Detail: new { s.Username, reason }), ct);
    }
}

/// <summary>职位表（系统管理员维护）。</summary>
public class PositionService(AppDbContext db, IAuditWriter audit, ICurrentUser me) : IPositionService
{
    public async Task<IReadOnlyList<PositionRow>> ListAsync(CancellationToken ct = default)
    {
        var rows = await db.Positions.AsNoTracking().Where(p => p.CompanyId == me.CompanyId).ToListAsync(ct);
        var depts = await db.Departments.AsNoTracking().Where(d => d.CompanyId == me.CompanyId).ToDictionaryAsync(d => d.Id, ct);
        var roles = await db.Roles.AsNoTracking().ToDictionaryAsync(r => r.Id, r => r.Name, ct);
        var members = await db.Users.AsNoTracking().Where(u => u.PositionId != null && u.IsActive)
            .GroupBy(u => u.PositionId!.Value).Select(g => new { g.Key, N = g.Count() }).ToDictionaryAsync(x => x.Key, x => x.N, ct);
        var pending = await db.Signups.AsNoTracking().Where(s => s.Status == SignupStatus.Pending)
            .GroupBy(s => s.PositionId).Select(g => new { g.Key, N = g.Count() }).ToDictionaryAsync(x => x.Key, x => x.N, ct);
        return rows
            .OrderBy(p => depts.GetValueOrDefault(p.DepartmentId)?.SortOrder ?? int.MaxValue).ThenBy(p => depts.GetValueOrDefault(p.DepartmentId)?.Name)
            .ThenBy(p => p.SortOrder).ThenBy(p => p.Name)
            .Select(p => new PositionRow(p.Id, p.Name, p.DepartmentId, depts.GetValueOrDefault(p.DepartmentId)?.Name ?? "（部门已删）",
                p.IsManager, p.RoleId, roles.GetValueOrDefault(p.RoleId) ?? "（角色已删）", p.IsActive, p.SortOrder,
                members.GetValueOrDefault(p.Id), pending.GetValueOrDefault(p.Id)))
            .ToList();
    }

    public async Task<PositionRow> SaveAsync(Guid? id, PositionEdit e, CancellationToken ct = default)
    {
        var name = (e.Name ?? "").Trim();
        if (name.Length == 0 || name.Length > 30) throw new DomainRuleException("POSITION_NAME", "职位名称要填，最多 30 个字");
        if (!await db.Departments.AnyAsync(d => d.Id == e.DepartmentId && d.CompanyId == me.CompanyId, ct))
            throw new DomainRuleException("DEPT_NOT_FOUND", "部门不存在");
        var role = await db.Roles.AsNoTracking().FirstOrDefaultAsync(r => r.Id == e.RoleId, ct)
                   ?? throw new DomainRuleException("ROLE_NOT_FOUND", "角色不存在");
        if (role.Code is RoleCodes.Admin or RoleCodes.Customer or RoleCodes.HqReviewer)
            throw new DomainRuleException("ROLE_NOT_ALLOWED", $"「{role.Name}」不能给自己注册的账号，换一个角色");
        var lower = name.ToLower();
        if (await db.Positions.AnyAsync(p => p.CompanyId == me.CompanyId && p.DepartmentId == e.DepartmentId && p.Id != id && p.Name.ToLower() == lower, ct))
            throw new DomainRuleException("POSITION_NAME_TAKEN", $"这个部门已经有「{name}」了");
        Position p;
        if (id is null)
        {
            p = new Position { Id = Guid.NewGuid(), CompanyId = me.CompanyId, Name = name, CreatedAt = DateTimeOffset.UtcNow };
            db.Positions.Add(p);
        }
        else p = await db.Positions.FirstOrDefaultAsync(x => x.Id == id && x.CompanyId == me.CompanyId, ct)
                 ?? throw new DomainRuleException("POSITION_NOT_FOUND", "职位不存在");
        p.Name = name;
        p.DepartmentId = e.DepartmentId;
        p.IsManager = e.IsManager;
        p.RoleId = e.RoleId;
        p.IsActive = e.IsActive;
        p.SortOrder = e.SortOrder;
        await db.SaveChangesAsync(ct);
        await audit.WriteAsync(new AuditEntry(id is null ? "position.create" : "position.update", AuditResult.Success, UserId: me.UserId,
            Username: me.Username, CompanyId: me.CompanyId, TargetType: "position", TargetId: p.Id.ToString(),
            Detail: new { name, e.IsManager, role = role.Name, e.IsActive }), ct);
        return (await ListAsync(ct)).First(x => x.Id == p.Id);
    }

    public async Task DeleteAsync(Guid id, CancellationToken ct = default)
    {
        var p = await db.Positions.FirstOrDefaultAsync(x => x.Id == id && x.CompanyId == me.CompanyId, ct)
                ?? throw new DomainRuleException("POSITION_NOT_FOUND", "职位不存在");
        var n = await db.Users.CountAsync(u => u.PositionId == id, ct) + await db.Signups.CountAsync(s => s.PositionId == id && s.Status == SignupStatus.Pending, ct);
        if (n > 0) throw new DomainRuleException("POSITION_IN_USE", $"还有 {n} 个账号或注册用着这个职位，不能删；不想再让人选就停用");
        db.Positions.Remove(p);
        await db.SaveChangesAsync(ct);
        await audit.WriteAsync(new AuditEntry("position.delete", AuditResult.Success, UserId: me.UserId, Username: me.Username,
            CompanyId: me.CompanyId, TargetType: "position", TargetId: id.ToString(), Detail: new { p.Name }), ct);
    }
}
