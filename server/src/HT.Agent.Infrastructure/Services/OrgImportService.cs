using System.Text.RegularExpressions;
using HT.Agent.Application.Abstractions;
using HT.Agent.Domain;
using HT.Agent.Domain.Entities;
using HT.Agent.Infrastructure.Persistence;
using Microsoft.EntityFrameworkCore;

namespace HT.Agent.Infrastructure.Services;

/// <summary>整批导入组织架构（见 IOrgImportService）。新建的账号都是「员工」角色（没有就建一个：能交资料、能用内部问答，
/// 以后在「角色与功能权限」里改），默认口令，登录后必须先改。全部在一个事务里，出错整批不落。</summary>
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

        // ── 账号：已有的账号名照旧用（补上部门），新的用默认口令、登录后必须先改 ──
        var hash = hasher.Hash(defaultPassword!);   // 同一个默认口令，算一次就行；本人第一次登录就得改掉
        var names = data.Users.Select(u => u.Username.Trim().ToLower()).ToList();
        var users = await db.Users.Where(u => names.Contains(u.Username.ToLower())).ToListAsync(ct);
        var userId = new Dictionary<string, Guid>();
        var existingNames = new List<string>();
        int usersCreated = 0;
        var deptNames = existing.ToDictionary(d => d.Id, d => d.Name);
        foreach (var u in data.Users)
        {
            var username = u.Username.Trim();
            if (!UsernameRe().IsMatch(username)) { problems.Add($"「{u.DisplayName}」的账号名「{username}」不合规（3–32 位字母、数字或 _ . -），没建"); continue; }
            Guid? dept = u.DeptKey is not null && deptId.TryGetValue(u.DeptKey, out var id) ? id : null;
            var hit = users.FirstOrDefault(x => x.Username.Equals(username, StringComparison.OrdinalIgnoreCase));
            if (hit is not null)
            {
                existingNames.Add($"{username}（{hit.DisplayName}）");
                if (hit.DepartmentId is null && dept is not null) { hit.DepartmentId = dept; hit.Department = deptNames.GetValueOrDefault(dept.Value); }
                userId[u.Key] = hit.Id;
                continue;
            }
            var user = new AppUser
            {
                Id = Guid.NewGuid(), Username = username, DisplayName = u.DisplayName.Trim(), PasswordHash = hash, MustChangePassword = true,
                Kind = UserKind.Employee, RoleId = role.Id, CompanyId = me.CompanyId, DepartmentId = dept,
                Department = dept is null ? null : deptNames.GetValueOrDefault(dept.Value), IsActive = true, CreatedAt = DateTimeOffset.UtcNow,
            };
            db.Users.Add(user);
            users.Add(user);
            userId[u.Key] = user.Id;
            usersCreated++;
        }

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
                Detail: new { deptsCreated = created, usersCreated, heads, existing = existingNames.Count, roleCreated }), ct);
        }
        return new OrgImportReport(dryRun, created, reused, usersCreated, existingNames, heads, role.Name, roleCreated, problems);
    }

    [GeneratedRegex(@"^[A-Za-z0-9_.\-]{3,32}$")]
    private static partial Regex UsernameRe();
}
