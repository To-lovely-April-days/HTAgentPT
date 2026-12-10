using System.Text.Json;
using System.Text.Json.Nodes;
using HT.Agent.Application.Abstractions;
using HT.Agent.Application.Logic;
using HT.Agent.Domain;
using HT.Agent.Domain.Entities;
using HT.Agent.Infrastructure.Persistence;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;

namespace HT.Agent.Api.Controllers;

/// <summary>文献任务：在对话里的卡片上点「开始文献任务」后开（范围用户确认过），后台跑（LitTaskWorker）；
/// 界面每几秒取一次进度，可以停下（先把已经读到的整理出来）。只看得到自己的。</summary>
[ApiController]
[Route("api/lit-tasks")]
[Authorize]
public class LitTasksController(AppDbContext db, ICurrentUser me) : ControllerBase
{
    /// <summary>同时排着、在跑的最多几个（一个人）。</summary>
    private const int MaxActive = 3;

    public record CreateBody(Guid SessionId, Guid? OfferMessageId, LitPlan.Spec Spec);

    [HttpPost]
    public async Task<IActionResult> Create([FromBody] CreateBody body, CancellationToken ct)
    {
        if (me.Permissions.Contains(PermissionKeys.CustomerSelf)) return StatusCode(403, new { code = "FORBIDDEN", message = "客户账号不能开文献任务。" });
        var owns = await db.QaSessions.AnyAsync(s => s.Id == body.SessionId && s.UserId == me.UserId, ct);
        if (!owns) return NotFound(new { code = "NOT_FOUND", message = "这条对话找不到了。" });
        var spec = (body.Spec ?? new LitPlan.Spec()).Clamp();
        if (spec.Topic.Length == 0) return BadRequest(new { code = "BAD_REQUEST", message = "写一下查什么。" });
        var active = await db.LitTasks.CountAsync(t => t.UserId == me.UserId
            && (t.Status == LitTaskStatus.Queued || t.Status == LitTaskStatus.Running || t.Status == LitTaskStatus.Stopping), ct);
        if (active >= MaxActive) return BadRequest(new { code = "TOO_MANY", message = $"你已经有 {active} 个文献任务在跑或排着，等做完一个再开。" });

        var task = new LitTask
        {
            Id = Guid.NewGuid(), CompanyId = me.CompanyId, UserId = me.UserId, SessionId = body.SessionId, OfferMessageId = body.OfferMessageId,
            Title = LitPlan.Clip(spec.Topic, 60), Status = LitTaskStatus.Queued, Spec = JsonSerializer.Serialize(spec, LitPlan.Json),
            CreatedAt = DateTimeOffset.UtcNow,
        };
        db.LitTasks.Add(task);

        // 出卡片的那条回答记上开了哪个任务：打开历史对话时卡片就是任务进度，不会再让人点一次「开始」
        if (body.OfferMessageId is { } mid)
        {
            var msg = await db.QaMessages.FirstOrDefaultAsync(m => m.Id == mid && m.SessionId == body.SessionId, ct);
            if (msg?.Payload is { Length: > 0 } payload && JsonNode.Parse(payload) is JsonObject o && o["artifacts"] is JsonArray arr)
            {
                foreach (var a in arr.OfType<JsonObject>().Where(a => a["kind"]?.ToString() == "lit_offer")) a["taskId"] = task.Id.ToString();
                msg.Payload = o.ToJsonString();
            }
        }
        await db.SaveChangesAsync(ct);
        return Ok(Dto(task, withItems: false));
    }

    /// <summary>我的文献任务：sessionId 给了就只要这条对话的；active=true 只要排着、在跑的和最近 1 小时做完的（顶栏提醒用）。</summary>
    [HttpGet]
    public async Task<IActionResult> List([FromQuery] Guid? sessionId, [FromQuery] bool active, CancellationToken ct)
    {
        var q = db.LitTasks.AsNoTracking().Where(t => t.UserId == me.UserId);
        if (sessionId is { } sid) q = q.Where(t => t.SessionId == sid);
        if (active)
        {
            var since = DateTimeOffset.UtcNow.AddHours(-1);
            q = q.Where(t => t.Status == LitTaskStatus.Queued || t.Status == LitTaskStatus.Running || t.Status == LitTaskStatus.Stopping
                || (t.FinishedAt != null && t.FinishedAt > since));
        }
        var rows = await q.OrderByDescending(t => t.CreatedAt).Take(20).ToListAsync(ct);
        return Ok(rows.Select(t => Dto(t, withItems: false)));
    }

    [HttpGet("{id:guid}")]
    public async Task<IActionResult> Get(Guid id, CancellationToken ct)
    {
        var t = await db.LitTasks.AsNoTracking().FirstOrDefaultAsync(x => x.Id == id && x.UserId == me.UserId, ct);
        return t is null ? NotFound() : Ok(Dto(t, withItems: true));
    }

    /// <summary>停下：在跑的先把已经读到的整理出来再结束；还在排队的直接取消。</summary>
    [HttpPost("{id:guid}/stop")]
    public async Task<IActionResult> Stop(Guid id, CancellationToken ct)
    {
        var t = await db.LitTasks.FirstOrDefaultAsync(x => x.Id == id && x.UserId == me.UserId, ct);
        if (t is null) return NotFound();
        if (t.Status == LitTaskStatus.Running) t.Status = LitTaskStatus.Stopping;
        else if (t.Status == LitTaskStatus.Queued)
        {
            t.Status = LitTaskStatus.Failed;
            t.Error = "还没开始就取消了";
            t.FinishedAt = DateTimeOffset.UtcNow;
        }
        await db.SaveChangesAsync(ct);
        return Ok(Dto(t, withItems: false));
    }

    /// <summary>给界面的样子。进度里每篇的摘要、链接只在看单个任务时给（列表里不带，省流量）。</summary>
    private static object Dto(LitTask t, bool withItems)
    {
        var spec = JsonSerializer.Deserialize<LitPlan.Spec>(t.Spec, LitPlan.Json) ?? new LitPlan.Spec();
        var p = t.Progress is { Length: > 0 } raw ? JsonSerializer.Deserialize<LitPlan.Progress>(raw, LitPlan.Json) ?? new LitPlan.Progress() : new LitPlan.Progress();
        var items = withItems
            ? p.Items.Where(i => i.Relevant || i.Read).Select(i => new { i.N, i.Kind, i.Title, i.Year, i.Url, i.Full, i.Read, i.Why, i.Note, i.Rows }).ToList<object>()
            : [];
        return new
        {
            t.Id, t.SessionId, t.Title, Status = t.Status.ToString(), t.Error, t.CreatedAt, t.StartedAt, t.FinishedAt, t.ResultMessageId,
            Spec = spec,
            Progress = new { p.Stage, p.Found, p.Relevant, p.FullWanted, p.Downloaded, p.Read, p.Bytes, p.Sandbox, p.Notes, p.Logs, Items = items },
        };
    }
}
