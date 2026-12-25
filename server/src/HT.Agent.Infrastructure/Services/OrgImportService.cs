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
public partial class OrgImportService(AppDbContext db, IPasswordHasher hasher, IAuditWriter audit, ICurrentUser me, IFileStorage storage) : IOrgImportService
{
    public const string StaffRole = "staff";

    public async Task<OrgImportReport> ImportAsync(OrgImportData data, string defaultPassword, bool dryRun, CancellationToken ct = default)
    {
        if ((defaultPassword ?? "").Length < 8) throw new DomainRuleException("PASSWORD_TOO_SHORT", "默认口令至少 8 位");
        // 钉钉接口同步：Key 是钉钉里的编号，认上了就记在账号和部门上，以后按编号认
        var ding = data.Source == OrgImportData.DingTalk;
        var problems = new List<string>();
        var deptChanges = new List<string>();
        await using var tx = await db.Database.BeginTransactionAsync(ct);

        // ── 部门：先上级后下级。导入文件：同一上级下同名的照旧用。
        //    钉钉同步：先按钉钉的部门编号认（钉钉里改名、挪位置，这里跟着改）；还没编号的按「上级 + 名字」认，认上了记下编号 ──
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
            var hit = ding ? existing.FirstOrDefault(x => x.DingDeptId == key) : null;
            if (hit is not null)
            {
                if (hit.Name != name) { deptChanges.Add($"部门改名：{hit.Name} → {name}"); hit.Name = name; }
                if (hit.ParentId != parent)
                {
                    var parentName = parent is Guid pid ? existing.FirstOrDefault(x => x.Id == pid)?.Name : null;
                    deptChanges.Add($"部门「{name}」挪到「{parentName ?? "最上层"}」下面");
                    hit.ParentId = parent;
                }
                reused++;
            }
            else
            {
                hit = existing.FirstOrDefault(x => x.ParentId == parent && x.Name == name && (!ding || x.DingDeptId is null));
                // 公司本身（最上面那层）名字对不上时：系统里最上层只有一个还没对上号的部门，就认它，名字改成钉钉里的
                if (hit is null && ding && d.ParentKey is null)
                {
                    var tops = existing.Where(x => x.ParentId is null && x.DingDeptId is null).ToList();
                    if (tops.Count == 1)
                    {
                        hit = tops[0];
                        deptChanges.Add($"部门改名：{hit.Name} → {name}");
                        hit.Name = name;
                    }
                }
                if (hit is null)
                {
                    hit = new Department
                    {
                        Id = Guid.NewGuid(), CompanyId = me.CompanyId, Name = name, ParentId = parent, DingDeptId = ding ? key : null,
                        SortOrder = order++, CreatedAt = DateTimeOffset.UtcNow,
                    };
                    db.Departments.Add(hit);
                    existing.Add(hit);
                    created++;
                }
                else
                {
                    reused++;
                    if (ding) hit.DingDeptId = key;
                }
            }
            deptId[key] = hit.Id;
            return hit.Id;
        }
        foreach (var d in data.Departments) Resolve(d.Key, []);
        if (ding)
        {
            var gone = existing.Where(x => x.DingDeptId is not null && !byKey.ContainsKey(x.DingDeptId)).Select(x => x.Name).ToList();
            if (gone.Count > 0) deptChanges.Add($"钉钉里已经没有、系统里还在的部门（没动）：{string.Join("、", gone)}");
        }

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

        // ── 账号：先和已有的对上号。已有的：口令、账号名、角色都不动，只把部门和职位对上名单；
        //    新的：默认口令、登录后必须先改；拿不准是不是同一个人的：不建也不改，列出来给人核对。
        //    认人：钉钉同步先看账号上记的钉钉编号；没记过的（第一次）和导入文件一样看账号名 + 姓名（见 OrgMatch） ──
        var hash = hasher.Hash(defaultPassword!);   // 同一个默认口令，算一次就行；本人第一次登录就得改掉
        var incoming = new List<OrgImportUser>();
        foreach (var u in data.Users.GroupBy(r => r.Key).Select(g => g.First()))
        {
            // 钉钉同步的账号名是按姓名现算的，要新建时再挑一个没被占的；导入文件的账号名是定好的，先看合不合规
            if (ding || UsernameRe().IsMatch(u.Username.Trim())) incoming.Add(u);
            else problems.Add($"「{u.DisplayName}」的账号名「{u.Username.Trim()}」不合规（3–32 位字母、数字或 _ . -），没建");
        }
        var names = incoming.Select(u => u.Username.Trim().ToLower()).ToList();
        var users = await db.Users
            .Where(u => names.Contains(u.Username.ToLower()) || (u.CompanyId == me.CompanyId && u.Kind == UserKind.Employee))
            .ToListAsync(ct);
        var usersById = users.ToDictionary(u => u.Id);
        var myCompany = me.CompanyId;
        bool Mine(AppUser x) => x.CompanyId == myCompany && x.Kind == UserKind.Employee;

        // 钉钉编号 → 账号。先处理人工指定的对应关系（重名分不清时用），再收已经记过编号的
        var linked = new Dictionary<string, AppUser>();
        var takenNames = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        if (ding)
        {
            var keys = incoming.Select(u => u.Key).ToHashSet();
            foreach (var bind in data.Binds ?? new Dictionary<string, string>())
            {
                var bindName = bind.Key.Trim();
                var bindId = bind.Value.Trim();
                var acct = users.FirstOrDefault(x => Mine(x) && x.Username.Equals(bindName, StringComparison.OrdinalIgnoreCase));
                if (acct is null) problems.Add($"指定「{bindName} = {bindId}」没处理：系统里没有 {bindName} 这个员工账号");
                else if (!keys.Contains(bindId)) problems.Add($"指定「{bindName} = {bindId}」没处理：钉钉名单里没有这个编号");
                else if (users.Any(x => x.Id != acct.Id && x.DingUserId == bindId)) problems.Add($"指定「{bindName} = {bindId}」没处理：这个钉钉编号已经对到别的账号上了");
                else acct.DingUserId = bindId;
            }
            foreach (var x in users.Where(x => Mine(x) && !string.IsNullOrEmpty(x.DingUserId)))
                linked.TryAdd(x.DingUserId!, x);
            foreach (var n in await db.Users.Select(u => u.Username).ToListAsync(ct)) takenNames.Add(n);
        }
        var toMatch = incoming.Where(u => !linked.ContainsKey(u.Key)).ToList();
        var candidates = ding ? users.Where(x => Mine(x) && string.IsNullOrEmpty(x.DingUserId)).ToList() : users;
        var matches = OrgMatch.Match(
            toMatch.Select(u => new OrgMatch.Incoming(u.Key, u.Username, u.DisplayName)).ToList(),
            candidates.Select(x => new OrgMatch.Existing(x.Id, x.Username, x.DisplayName)).ToList(),
            guessed: ding).ToDictionary(m => m.Key);

        var positions = await db.Positions.Where(p => p.CompanyId == me.CompanyId).ToListAsync(ct);
        var staffRoleId = role.Id;
        var userId = new Dictionary<string, Guid>();
        var existingNames = new List<string>();
        var newNames = new List<string>();
        var moved = new List<string>();
        var matched = new HashSet<Guid>();
        int usersCreated = 0, positionsCreated = 0, titlesSet = 0, avatarsSet = 0;
        var staleAvatars = new List<string>();   // 换了、清掉了头像的：服务器存的旧图，落库以后删
        var deptNames = existing.ToDictionary(d => d.Id, d => d.Name);
        foreach (var u in incoming)
        {
            var person = u.DisplayName.Trim();
            var who = ding ? $"「{person}」（钉钉编号 {u.Key}）" : $"「{person}」";
            Guid? dept = u.DeptKey is not null && deptId.TryGetValue(u.DeptKey, out var id) ? id : null;
            AppUser user;
            var isNew = false;
            if (linked.TryGetValue(u.Key, out var known)) user = known;
            else
            {
                var m = matches[u.Key];
                if (m.Kind == OrgMatch.Kind.Conflict) { problems.Add($"{who}没建也没改：{m.Why}"); continue; }
                if (m.Kind == OrgMatch.Kind.New)
                {
                    var account = ding ? OrgNames.Free(u.Username.Trim(), takenNames) : u.Username.Trim();
                    if (!UsernameRe().IsMatch(account)) { problems.Add($"{who}没建：算出来的账号名「{account}」不合规（3–32 位字母、数字或 _ . -）"); continue; }
                    user = new AppUser
                    {
                        Id = Guid.NewGuid(), Username = account, DisplayName = person, PasswordHash = hash, MustChangePassword = true,
                        Kind = UserKind.Employee, RoleId = staffRoleId, CompanyId = me.CompanyId, DepartmentId = dept,
                        Department = dept is null ? null : deptNames.GetValueOrDefault(dept.Value), DingUserId = ding ? u.Key : null,
                        IsActive = true, CreatedAt = DateTimeOffset.UtcNow,
                    };
                    db.Users.Add(user);
                    usersCreated++;
                    newNames.Add($"{account}（{person}）");
                    isNew = true;
                }
                else user = usersById[m.UserId!.Value];
            }
            if (!isNew)
            {
                if (!Mine(user)) { problems.Add($"{who}没建也没改：账号 {user.Username} 不是本公司的员工账号"); continue; }
                matched.Add(user.Id);
                existingNames.Add($"{user.Username}（{user.DisplayName}）");
                if (ding && string.IsNullOrEmpty(user.DingUserId)) user.DingUserId = u.Key;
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

            // 头像：名单里带了才动（钉钉同步带，表格导入不带）。只记地址，图片等第一次有人看时再下载存一份
            if (u.Avatar is not null)
            {
                var avatar = Avatars.Usable(u.Avatar) ? u.Avatar.Trim() : null;
                if (user.AvatarUrl != avatar)
                {
                    if (Avatars.Token(user.Id, user.AvatarUrl) is { } staleToken) staleAvatars.Add(staleToken);
                    user.AvatarUrl = avatar;
                    avatarsSet++;
                }
            }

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
        // 部门改了名的，账号上记的部门名跟着改
        foreach (var x in users.Where(x => Mine(x)))
            if (x.DepartmentId is Guid g && deptNames.TryGetValue(g, out var dn) && x.Department != dn) x.Department = dn;
        // 系统里在用、这次名单没对上的员工账号：只列出来，不停用也不删
        var notInSource = users
            .Where(x => Mine(x) && x.IsActive && !matched.Contains(x.Id))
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
                Detail: new { source = ding ? "dingtalk" : "file", deptsCreated = created, usersCreated, heads, existing = existingNames.Count, roleCreated,
                    moved = moved.Count, positionsCreated, titlesSet, deptChanges = deptChanges.Count, avatarsSet }), ct);
            foreach (var stale in staleAvatars) await storage.DeleteAsync(Avatars.Key(stale), ct);
        }
        return new OrgImportReport(dryRun, created, reused, usersCreated, existingNames, heads, role.Name, roleCreated, problems,
            moved, positionsCreated, titlesSet, notInSource, newNames, deptChanges, avatarsSet);
    }

    [GeneratedRegex(@"^[A-Za-z0-9_.\-]{3,32}$")]
    private static partial Regex UsernameRe();
}
