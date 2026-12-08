using HT.Agent.Application.Abstractions;
using HT.Agent.Application.Logic;
using HT.Agent.Domain;
using HT.Agent.Domain.Entities;
using HT.Agent.Infrastructure.Persistence;
using Microsoft.EntityFrameworkCore;

namespace HT.Agent.Infrastructure.Services;

/// <summary>算一次「我能看谁的资料夹资料」，同一个请求里复用（检索一轮要查好几次）。</summary>
public class DocAccess(AppDbContext db, IOrgService org, ICurrentUser me) : IDocAccess
{
    private readonly SemaphoreSlim gate = new(1, 1);
    private DocViewer? cached;

    public async Task<DocViewer> ViewerAsync(CancellationToken ct = default)
    {
        if (cached is not null) return cached;
        await gate.WaitAsync(ct);
        try
        {
            if (cached is not null) return cached;
            var scope = await org.ScopeAsync(ct);
            var dept = await db.Users.AsNoTracking().Where(u => u.Id == me.UserId).Select(u => u.DepartmentId).FirstOrDefaultAsync(ct);
            var mates = dept is null ? []
                : await db.Users.AsNoTracking().Where(u => u.DepartmentId == dept).Select(u => u.Id).ToListAsync(ct);
            return cached = DocViewer.Of(me.UserId, scope.UserIds, mates);
        }
        finally { gate.Release(); }
    }
}

public static class DocVisibilityQuery
{
    /// <summary>只留这个人能查到的（资料夹里的资料按可见范围）。</summary>
    public static IQueryable<Document> VisibleTo(this IQueryable<Document> q, DocViewer v)
    {
        var owner = v.OwnerOk;
        var dept = v.DeptOk;
        return q.Where(d => d.Visibility == DocVisibility.Company
            || (d.Visibility == DocVisibility.Owner && owner.Contains(d.UploadedById))
            || (d.Visibility == DocVisibility.Department && dept.Contains(d.UploadedById)));
    }
}
