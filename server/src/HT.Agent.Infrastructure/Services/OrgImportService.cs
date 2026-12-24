using System.Text.RegularExpressions;
using HT.Agent.Application.Abstractions;
using HT.Agent.Application.Logic;
using HT.Agent.Domain;
using HT.Agent.Domain.Entities;
using HT.Agent.Infrastructure.Persistence;
using Microsoft.EntityFrameworkCore;

namespace HT.Agent.Infrastructure.Services;

/// <summary>整批导入组织架构（见 IOrgImportService），可以反复跑。新建的账号都是「员工」角色（没有就建一个：能交资料、能用内部问答，
/// 以后在「角色与功能权限」里改），默认口令，登录后必须先改；已有的账号口令、账号名、角色不动，只把部门和职位对上名单。
/// 全部在一个事务里，出错整批不落。</summary>
public partial class OrgImportService(AppDbContext db, IPasswordHasher hasher, IAuditWriter audit, ICurrentUser me) : IOrgImportService
{
    public const string StaffRole = "staff";

    public async Task<OrgImportReport> ImportAsync(OrgImportData data, string defaultPassword, bool dryRun, CancellationToken ct = default)
    {
        if ((defaultPassword ?? "").Length < 8) throw new DomainRuleException("PASSWORD_TOO_SHORT", "默认口令至少 8 位");
        var problems = new List<string>();
        await using var tx = await db.Database.BeginTransactionAsync(ct);

        // ── 部门：先上级后下级；同一上级下同名的照旧用 ──
        var byKey = data.Departments.GroupBy(d => d.Key).ToDictionary(g => g.Key, g => g.First());
        var deptId = new Dictionary<string, Guid>();
        var existing = await db.Departments.Where(d => d.CompanyId == me.CompanyId).ToListAsync(ct);
        int created = 0, reused = 0, order = 0;
        Guid? Resolve(string key, HashSet<string> seen)
        {
            if (deptId.TryGetValue(key, out var done)) return done;
            if (!byKey.TryGetValue(key, out var d) || !seen.Add(key)) { problems.Add($"部门「{key}」的上级找不到或成环，挂到最外层"); return null; }
            var parent = d.ParentKey is null ? null : Resolve(d.ParentKey, seen);
            var name = d.Name.Trim();
            var hit = existing.FirstOrDefault(x => x.ParentId == parent && x.Name == name);
            if (hit is null)
            {
                hit = new Department { Id = Guid.NewGuid(), CompanyId = me.CompanyId, Name = name, ParentId = parent, SortOrder = order++, CreatedAt = DateTimeOffset.UtcNow };
                db.Departments.Add(hit);
                existing.Add(hit);
                created++;
            }
            else reused++;
            deptId[key] = hit.Id;
            return hit.Id;
        }
        foreach (var d in data.Departments) Resolve(d.Key, []);

        // ── 角色：员工 ──
        var role = await db.Roles.FirstOrDefaultAsync(r => r.Code == StaffRole, ct);
        var roleCreated = role is null;
        if (role is null)
        {
            role = new Role
            {
                Id = Guid.NewGuid(), Code = StaffRole, Name = "员工",
                Classifications = [Classification.Internal, Classification.Public],
                Permissions = [PermissionKeys.CorpusUpload, PermissionKeys.QaInternal, PermissionKeys.QaPublic],
                Note = "导入组织架构时建的默认角色：能交资料、能用内部问答（开着「只开资料夹」时只有资料夹）。按需在这里改。",
            };
            db.Roles.Add(role);
        }

        // ── 账号：先和已有的对上号（账号名和姓名都看，见 OrgMatch）。已有的：口令、账号名、角色都不动，只把部门和职位对上名单；
        //    新的：默认口令、登录后必须先改；拿不准是不是同一个人的：不建也不改，列出来给人核对 ──
        var hash = hasher.Hash(defaultPassword!);   // 同一个默认口令，算一次就行；本人第一次登录就得改掉
        var incoming = new List<OrgImportUser>();
        foreach (var u in data.Users.GroupBy(r => r.Key).Select(g => g.First()))
        {
            if (UsernameRe().IsMatch(u.Username.Trim())) incoming.Add(u);
            else problems.Add($"「{u.DisplayName}」的账号名「{u.Username.Trim()}」不合规（3–32 位字母、数字或 _ . -），没建");
        }
        var names = incoming.Select(u => u.Username.Trim().ToLower()).ToList();
        var users = await db.Users
            .Where(u => names.Contains(u.Username.ToLower()) || (u.CompanyId == me.CompanyId && u.Kind == UserKind.Employee))
            .ToListAsync(ct);
        var usersById = users.ToDictionary(u => u.Id);
        var matches = OrgMatch.Match(
            incoming.Select(u => new OrgMatch.Incoming(u.Key, u.Username, u.DisplayName)).ToList(),
            users.Select(u => new OrgMatch.Existing(u.Id, u.Username, u.DisplayName)).ToList()).ToDictionary(m => m.Key);
        var positions = await db.Positions.Where(p => p.CompanyId == me.CompanyId).ToListAsync(ct);
        var staffRoleId = role.Id;
        var userId = new Dictionary<string, Guid>();
        var existingNames = new List<string>();
        var moved = new List<string>();
        var matched = new HashSet<Guid>();
        int usersCreated = 0, positionsCreated = 0, titlesSet = 0;
        var deptNames = existing.ToDictionary(d => d.Id, d => d.Name);
        foreach (var u in incoming)
        {
            var m = matches[u.Key];
            if (m.Kind == OrgMatch.Kind.Conflict) { problems.Add($"「{u.DisplayName.Trim()}」没建也没改：{m.Why}"); continue; }
            Guid? dept = u.DeptKey is not null && deptId.TryGetValue(u.DeptKey, out var id) ? id : null;
            AppUser user;
            if (m.Kind == OrgMatch.Kind.New)
            {
                user = new AppUser
                {
                    Id = Guid.NewGuid(), Username = u.Username.Trim(), DisplayName = u.DisplayName.Trim(), PasswordHash = hash, MustChangePassword = true,
                    Kind = UserKind.Employee, RoleId = staffRoleId, CompanyId = me.CompanyId, DepartmentId = dept,
                    Department = dept is null ? null : deptNames.GetValueOrDefault(dept.Value), IsActive = true, CreatedAt = DateTimeOffset.UtcNow,
                };
                db.Users.Add(user);
                usersCreated++;
            }
            else
            {
                user = usersById[m.UserId!.Value];
                if (user.Kind != UserKind.Employee || user.CompanyId != me.CompanyId)
                {
                    problems.Add($"「{u.DisplayName.Trim()}」没建也没改：账号 {user.Username} 不是本公司的员工账号");
                    continue;
                }
                matched.Add(user.Id);
                existingNames.Add($"{user.Username}（{user.DisplayName}）");
                // 一个人在名单里挂几个部门时，现在的部门是其中之一就不挪（管理员特意挑过的，不来回改）
                var stays = user.DepartmentId is Guid cur && u.DeptKeys is not null && u.DeptKeys.Any(k => deptId.TryGetValue(k, out var x) && x == cur);
                if (dept is not null && user.DepartmentId != dept && !stays)
                {
                    var was = user.DepartmentId is Guid old ? deptNames.GetValueOrDefault(old) ?? "（部门已删）" : "未分配";
                    var now = deptNames.GetValueOrDefault(dept.Value);
                    moved.Add($"{user.DisplayName}（{user.Username}）：{was} → {now}");
                    user.DepartmentId = dept;
                    user.Department = now;
                }
            }
            userId[u.Key] = user.Id;

            // 职位：名单里写了才设。按「部门 + 职位名」找，没有就建一个（通过后的角色先给「员工」，管理岗不勾，以后在职位里改）
            var title = (u.Title ?? "").Trim();
            if (title.Length > 60) title = title[..60];
            if (title.Length > 0 && user.DepartmentId is Guid at)
            {
                var pos = positions.FirstOrDefault(p => p.DepartmentId == at && string.Equals(p.Name, title, StringComparison.OrdinalIgnoreCase));
                if (pos is null)
                {
                    pos = new Position
                    {
                        Id = Guid.NewGuid(), CompanyId = me.CompanyId, Name = title, DepartmentId = at, RoleId = staffRoleId,
                        IsActive = true, SortOrder = positions.Count, CreatedAt = DateTimeOffset.UtcNow,
                    };
                    db.Positions.Add(pos);
                    positions.Add(pos);
                    positionsCreated++;
                }
                if (user.PositionId != pos.Id) { user.PositionId = pos.Id; titlesSet++; }
            }
        }
        // 系统里在用、这次名单没对上的员工账号：只列出来，不停用也不删
        var notInSource = users
            .Where(x => x.CompanyId == me.CompanyId && x.Kind == UserKind.Employee && x.IsActive && !matched.Contains(x.Id))
            .OrderBy(x => x.Username).Select(x => $"{x.Username}（{x.DisplayName}）").ToList();

        // ── 主管 ──
        int heads = 0;
        foreach (var d in data.Departments.Where(d => d.HeadKey is not null))
        {
            if (!deptId.TryGetValue(d.Key, out var id)) continue;
            if (!userId.TryGetValue(d.HeadKey!, out var head)) { problems.Add($"「{d.Name}」的主管不在这批账号里，没设"); continue; }
            var dept = existing.First(x => x.Id == id);
            if (dept.HeadUserId == head) continue;
            dept.HeadUserId = head;
            heads++;
        }

        if (dryRun) await tx.RollbackAsync(ct);
        else
        {
            await db.SaveChangesAsync(ct);
            await tx.CommitAsync(ct);
            await audit.WriteAsync(new AuditEntry("org.import", AuditResult.Success, UserId: me.UserId, Username: me.Username, CompanyId: me.CompanyId,
                Detail: new { deptsCreated = created, usersCreated, heads, existing = existingNames.Count, roleCreated,
                    moved = moved.Count, positionsCreated, titlesSet }), ct);
        }
        return new OrgImportReport(dryRun, created, reused, usersCreated, existingNames, heads, role.Name, roleCreated, problems,
            moved, positionsCreated, titlesSet, notInSource);
    }

    [GeneratedRegex(@"^[A-Za-z0-9_.\-]{3,32}$")]
    private static partial Regex UsernameRe();
}
