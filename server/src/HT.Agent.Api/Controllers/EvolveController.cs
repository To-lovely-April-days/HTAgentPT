using System.Text.Json;
using HT.Agent.Api.Quality;
using HT.Agent.Api.Security;
using HT.Agent.Application.Abstractions;
using HT.Agent.Application.Logic;
using HT.Agent.Domain;
using HT.Agent.Domain.Entities;
using HT.Agent.Infrastructure.Persistence;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;

namespace HT.Agent.Api.Controllers;

/// <summary>后台「自我改进」：闭环总览（收集 → 找原因 → 提改法 → 测试题通过 → 等你定 → 已采用）、等你定的改法、
/// 一条改法的来龙去脉和测试结果、采用 / 不采用 / 改一下再测 / 撤回、自动程度。和「回答质量」同一个权限。</summary>
[ApiController]
[Route("api/evolve")]
[Authorize]
[RequirePermission(PermissionKeys.CorpusManage)]
public class EvolveController(AppDbContext db, ICurrentUser me, IRuntimeConfig config, IAuditWriter audit, EvoWorker worker) : ControllerBase
{
    private static readonly ImprovementStatus[] Pending = [ImprovementStatus.Proposed, ImprovementStatus.Testing, ImprovementStatus.Ready, ImprovementStatus.Failed];

    [HttpGet("overview")]
    public async Task<IActionResult> Overview([FromQuery] int days = 30, CancellationToken ct = default)
    {
        days = Math.Clamp(days, 1, 3650);
        var from = DateTimeOffset.UtcNow.AddDays(-days);
        var issues = db.AnswerIssues.AsNoTracking().Where(i => i.CompanyId == me.CompanyId && i.CreatedAt >= from);
        var collected = await issues.CountAsync(ct);
        var feedback = await issues.CountAsync(i => i.Source == IssueSource.Feedback, ct);
        var causes = await issues.CountAsync(i => i.Category != null, ct);
        var imps = await db.Improvements.AsNoTracking().Where(i => i.CompanyId == me.CompanyId).OrderByDescending(i => i.CreatedAt).ToListAsync(ct);
        var recent = imps.Where(i => i.CreatedAt >= from).ToList();
        var passed = recent.Count(i => i.Test is not null && Worse(i.Test) == 0 && i.Status != ImprovementStatus.Testing);
        var adopted = imps.Count(i => i.Status == ImprovementStatus.Adopted && i.DecidedAt >= from);

        // 测试题：最近几次跑分（走势），和采用改法的时间（走势图上的虚线）
        var runs = await db.EvalRuns.AsNoTracking().Where(r => r.CompanyId == me.CompanyId && r.Status == EvalRunStatus.Done)
            .OrderByDescending(r => r.StartedAt).Take(12)
            .Select(r => new { r.Id, r.StartedAt, r.RetrievalTotal, r.RetrievalOk, r.AnswerTotal, r.AnswerOk, r.Changes }).ToListAsync(ct);
        var latestId = runs.FirstOrDefault()?.Id;
        double? askPct = null;
        if (latestId is { } lid)
        {
            var asks = await db.EvalResults.AsNoTracking().Where(x => x.RunId == lid)
                .Join(db.EvalQuestions.AsNoTracking().Where(q => q.ExpectAsk), x => x.QuestionId, q => q.Id, (x, q) => x.AskOk).ToListAsync(ct);
            if (asks.Count > 0) askPct = Math.Round(100.0 * asks.Count(a => a) / asks.Count, 1);
        }
        var questions = await db.EvalQuestions.CountAsync(q => q.CompanyId == me.CompanyId && q.IsActive, ct);
        var weekFrom = DateTimeOffset.UtcNow.AddDays(-7);
        var week = await db.AnswerIssues.AsNoTracking().Where(i => i.CompanyId == me.CompanyId && i.CreatedAt >= weekFrom)
            .GroupBy(i => i.Category).Select(g => new { category = g.Key, n = g.Count() }).ToListAsync(ct);

        return Ok(new
        {
            days,
            loop = new
            {
                collected, feedback, system = collected - feedback, causes,
                proposed = recent.Count, byType = EvoPlan.Types.ToDictionary(t => t, t => recent.Count(i => i.Type == t)),
                passed, pending = imps.Count(i => Pending.Contains(i.Status)), adopted,
            },
            pending = imps.Where(i => Pending.Contains(i.Status)).Select(Row).ToList(),
            eval = new
            {
                questions,
                runs = runs.OrderBy(r => r.StartedAt).Select(r => new
                {
                    r.Id, r.StartedAt, r.Changes,
                    retrieval = r.RetrievalTotal == 0 ? (double?)null : Math.Round(100.0 * r.RetrievalOk / r.RetrievalTotal, 1),
                    answer = r.AnswerTotal == 0 ? (double?)null : Math.Round(100.0 * r.AnswerOk / r.AnswerTotal, 1),
                }),
                ask = askPct,
            },
            marks = imps.Where(i => i.DecidedAt != null && i.Status is ImprovementStatus.Adopted or ImprovementStatus.Reverted)
                .Select(i => new { i.Code, at = i.DecidedAt, reverted = i.Status == ImprovementStatus.Reverted }).ToList(),
            week = week.OrderByDescending(w => w.n).ToList(),
            settings = await SettingsAsync(ct),
            doing = EvoWorker.Doing,
        });
    }

    /// <summary>采用过的（含撤回了的）：改动记录。</summary>
    [HttpGet("history")]
    public async Task<IActionResult> History(CancellationToken ct)
    {
        var rows = await db.Improvements.AsNoTracking()
            .Where(i => i.CompanyId == me.CompanyId && (i.Status == ImprovementStatus.Adopted || i.Status == ImprovementStatus.Reverted || i.Status == ImprovementStatus.Rejected))
            .OrderByDescending(i => i.DecidedAt ?? i.CreatedAt).Take(200).ToListAsync(ct);
        var ids = rows.Where(r => r.DecidedById != null).Select(r => r.DecidedById!.Value).Distinct().ToList();
        var names = await db.Users.AsNoTracking().Where(u => ids.Contains(u.Id)).ToDictionaryAsync(u => u.Id, u => u.DisplayName, ct);
        return Ok(rows.Select(i => new
        {
            i.Id, i.Code, i.Type, i.Title, Status = i.Status.ToString(), i.DecidedAt, i.RevertedAt, i.Auto,
            by = i.Auto ? "自动" : i.DecidedById is { } d && names.TryGetValue(d, out var n) ? n : null,
            gain = Gain(i.Test),
        }));
    }

    [HttpGet("items/{id:guid}")]
    public async Task<IActionResult> Item(Guid id, CancellationToken ct)
    {
        var i = await db.Improvements.AsNoTracking().FirstOrDefaultAsync(x => x.Id == id && x.CompanyId == me.CompanyId, ct);
        if (i is null) return NotFound();
        var src = await db.AnswerIssues.AsNoTracking().Where(x => i.IssueIds.Contains(x.Id))
            .Select(x => new
            {
                x.Id, x.Source, x.Reason, x.Comment, x.CreatedAt, x.ReporterId, x.Message!.Question, x.Message.Answer,
                askerId = x.Message.Session!.UserId,
            }).ToListAsync(ct);
        var people = src.Select(x => x.ReporterId ?? x.askerId).Distinct().ToList();
        var names = await db.Users.AsNoTracking().Where(u => people.Contains(u.Id)).ToDictionaryAsync(u => u.Id, u => u.DisplayName, ct);
        // 改别名、技能时，给界面看改之前的样子（像改文件一样标出加了哪几行）
        object? current = null;
        var change = JsonSerializer.Deserialize<EvoPlan.Change>(i.Change, EvoPlan.Json) ?? new EvoPlan.Change();
        if (i.Type == "alias")
            current = await db.VocabTerms.AsNoTracking().Where(v => v.VocabKey == "common_term" && v.Value == change.Value)
                .Select(v => new { v.Value, v.Aliases, v.IsActive }).FirstOrDefaultAsync(ct);
        else if (i.Type == "skill" && change.SkillId is { } sid)
            current = await db.AssistantSkills.AsNoTracking().Where(s => s.Id == sid).Select(s => new { s.Name, s.Version, body = s.Body }).FirstOrDefaultAsync(ct);
        else if (i.Type == "rule")
            current = new { rules = EvoPlan.Rules(await config.GetStringAsync(ConfigKeys.CompanyRules, "", ct)) };
        var question = i.EvalQuestionId is { } qid
            ? await db.EvalQuestions.AsNoTracking().Where(q => q.Id == qid).Select(q => q.Code).FirstOrDefaultAsync(ct) : null;
        return Ok(new
        {
            i.Id, i.Code, i.Type, i.Title, Status = i.Status.ToString(), i.Diagnosis, i.Category, i.ExpectDoc, i.ExpectPoint, i.Error, i.Auto,
            i.CreatedAt, i.TestedAt, i.DecidedAt, i.RevertedAt, evalQuestion = question,
            change, evidence = Json(i.Evidence), test = Json(i.Test), current,
            sources = src.Select(x => new
            {
                x.Id, x.Question, answer = LitPlan.Clip(x.Answer ?? "", 300), x.Comment, x.CreatedAt,
                reason = x.Reason is null ? null : EvoPlan.ReasonLabel(x.Reason),
                who = x.Source == IssueSource.Feedback ? names.GetValueOrDefault(x.ReporterId ?? x.askerId, "同事") : "系统发现",
            }),
            doing = EvoWorker.Doing,
        });
    }

    /// <summary>现在找一遍改法（平时每晚 03:00 自动找）。</summary>
    [HttpPost("propose")]
    public async Task<IActionResult> Propose(CancellationToken ct)
    {
        await worker.ProposeAsync(me.CompanyId);
        await Log("evolve.propose", null, ct);
        return Ok(new { queued = true });
    }

    public record RetestBody(EvoPlan.Change? Change, string? ExpectDoc, string? ExpectPoint);

    /// <summary>改一下再测：改了内容就按新的再试一遍。</summary>
    [HttpPost("items/{id:guid}/test")]
    public async Task<IActionResult> Retest(Guid id, [FromBody] RetestBody? body, CancellationToken ct)
    {
        var i = await Load(id, ct);
        if (i.Status is not (ImprovementStatus.Ready or ImprovementStatus.Failed or ImprovementStatus.Proposed))
            throw new DomainRuleException("EVO_STATE", "这条改法现在不能再测");
        if (body?.Change is { } c)
        {
            var old = JsonSerializer.Deserialize<EvoPlan.Change>(i.Change, EvoPlan.Json) ?? new EvoPlan.Change();
            // 技能、记忆的对象不让改（只改内容）
            c.SkillId = old.SkillId; c.SkillName = old.SkillName; c.UserId = old.UserId; c.UserName = old.UserName;
            var clean = EvoPlan.Clean(i.Type, c) ?? throw new DomainRuleException("EVO_CHANGE", "改法写得不完整");
            i.Change = JsonSerializer.Serialize(clean, EvoPlan.Json);
            i.Title = LitPlan.Clip(EvoPlan.Title(i.Type, clean), 300);
        }
        if (body is not null)
        {
            i.ExpectDoc = string.IsNullOrWhiteSpace(body.ExpectDoc) ? i.ExpectDoc : LitPlan.Clip(body.ExpectDoc.Trim(), 80);
            i.ExpectPoint = string.IsNullOrWhiteSpace(body.ExpectPoint) ? i.ExpectPoint : LitPlan.Clip(body.ExpectPoint.Trim(), 80);
        }
        i.Status = i.Type == "memory" ? ImprovementStatus.Ready : ImprovementStatus.Proposed;
        await db.SaveChangesAsync(ct);
        if (i.Type != "memory") await worker.TestAsync(i.Id);
        await Log("evolve.retest", i, ct);
        return Ok(new { i.Status });
    }

    [HttpPost("items/{id:guid}/adopt")]
    public async Task<IActionResult> Adopt(Guid id, CancellationToken ct)
    {
        var i = await Load(id, ct);
        await EvoApplier.AdoptAsync(db, config, i, me.UserId, false, ct);
        await Log("evolve.adopt", i, ct);
        return Ok(new { Status = i.Status.ToString() });
    }

    [HttpPost("items/{id:guid}/reject")]
    public async Task<IActionResult> Reject(Guid id, CancellationToken ct)
    {
        var i = await Load(id, ct);
        if (!Pending.Contains(i.Status)) throw new DomainRuleException("EVO_STATE", "这条改法已经定过了");
        i.Status = ImprovementStatus.Rejected;
        i.DecidedById = me.UserId;
        i.DecidedAt = DateTimeOffset.UtcNow;
        await db.SaveChangesAsync(ct);
        await Log("evolve.reject", i, ct);
        return Ok(new { Status = i.Status.ToString() });
    }

    [HttpPost("items/{id:guid}/revert")]
    public async Task<IActionResult> Revert(Guid id, CancellationToken ct)
    {
        var i = await Load(id, ct);
        await EvoApplier.RevertAsync(db, config, i, me.UserId, ct);
        await Log("evolve.revert", i, ct);
        return Ok(new { Status = i.Status.ToString() });
    }

    /// <summary>全部按建议处理：测试没变差、有变对的采用，变差的不采用；没变化的留着等你看。</summary>
    [HttpPost("accept-suggested")]
    public async Task<IActionResult> AcceptSuggested(CancellationToken ct)
    {
        var ready = await db.Improvements.Where(i => i.CompanyId == me.CompanyId && i.Status == ImprovementStatus.Ready).ToListAsync(ct);
        int adopted = 0, rejected = 0;
        foreach (var i in ready)
        {
            var (better, worse) = (Better(i.Test), Worse(i.Test));
            if (worse > 0) { i.Status = ImprovementStatus.Rejected; i.DecidedById = me.UserId; i.DecidedAt = DateTimeOffset.UtcNow; rejected++; }
            else if (better > 0) { await EvoApplier.AdoptAsync(db, config, i, me.UserId, false, ct); adopted++; }
        }
        await db.SaveChangesAsync(ct);
        await Log("evolve.accept_suggested", null, ct);
        return Ok(new { adopted, rejected });
    }

    // ── 意图识别小模型：攒例子 ───────────────────────

    private sealed record Example(Guid Id, string Question, IntentData.Label Label, bool? Helpful, bool Issue, DateTimeOffset At);

    /// <summary>近半年本公司的问答里能当训练例子的（最多 2 万条）：读出怎么处理、用了哪些工具，按反馈分好坏。</summary>
    private async Task<List<Example>> ExamplesAsync(CancellationToken ct)
    {
        var since = DateTimeOffset.UtcNow.AddDays(-180);
        var rows = await db.QaMessages.AsNoTracking()
            .Where(m => m.Session!.CompanyId == me.CompanyId && m.At >= since && m.Question != "" && m.Payload != null)
            .OrderByDescending(m => m.At).Take(20000)
            .Select(m => new { m.Id, m.Question, m.Payload, m.Helpful, m.At }).ToListAsync(ct);
        var ids = rows.Select(r => r.Id).ToList();
        var issues = (await db.AnswerIssues.AsNoTracking().Where(i => i.CompanyId == me.CompanyId && i.CreatedAt >= since)
            .Select(i => i.MessageId).ToListAsync(ct)).ToHashSet();
        var list = new List<Example>();
        foreach (var r in rows)
            if (IntentData.From(r.Payload) is { } label)
                list.Add(new Example(r.Id, r.Question, label, r.Helpful, issues.Contains(r.Id), r.At));
        return list;
    }

    [HttpGet("intent-data")]
    public async Task<IActionResult> IntentSummary(CancellationToken ct)
    {
        var all = await ExamplesAsync(ct);
        var good = all.Where(e => e.Helpful != false && !e.Issue).ToList();
        return Ok(new
        {
            target = IntentData.Target,
            usable = good.Count,
            confirmed = good.Count(e => e.Helpful == true),
            unconfirmed = good.Count(e => e.Helpful is null),
            excluded = all.Count - good.Count,
            routes = good.GroupBy(e => e.Label.Route).OrderByDescending(g => g.Count())
                .Select(g => new { route = g.Key, label = IntentData.RouteLabel(g.Key), n = g.Count() }),
            tools = good.SelectMany(e => e.Label.Tools).GroupBy(t => t).OrderByDescending(g => g.Count()).Take(10)
                .Select(g => new { tool = g.Key, label = AssistantLoop.ToolLabel(g.Key), n = g.Count() }),
            since = all.Count == 0 ? (DateTimeOffset?)null : all.Min(e => e.At),
        });
    }

    /// <summary>导出训练数据（JSONL，一行一条）：问题、怎么处理、用了哪些工具、有没有确认过。题目里可能有客户信息，只在公司内部用。</summary>
    [HttpGet("intent-data/export")]
    public async Task<IActionResult> IntentExport(CancellationToken ct)
    {
        var good = (await ExamplesAsync(ct)).Where(e => e.Helpful != false && !e.Issue).ToList();
        var sb = new System.Text.StringBuilder();
        foreach (var e in good)
            sb.AppendLine(JsonSerializer.Serialize(new { question = e.Question, route = e.Label.Route, tools = e.Label.Tools, confirmed = e.Helpful == true }, EvoPlan.Json));
        await audit.WriteAsync(new AuditEntry("evolve.intent_export", AuditResult.Success, UserId: me.UserId, Username: me.Username, CompanyId: me.CompanyId,
            Detail: new { rows = good.Count }), ct);
        return File(System.Text.Encoding.UTF8.GetBytes(sb.ToString()), "application/x-ndjson", $"intent-examples-{DateTime.UtcNow:yyyyMMdd}.jsonl");
    }

    public record SettingsBody(string? Auto, string? Nightly);

    [HttpPut("settings")]
    public async Task<IActionResult> Settings([FromBody] SettingsBody body, CancellationToken ct)
    {
        if (body.Auto is "suggest" or "alias") await config.SetAsync(ConfigKeys.EvoAuto, body.Auto, me.UserId, ct);
        if (body.Nightly is "on" or "off") await config.SetAsync(ConfigKeys.EvoNightly, body.Nightly, me.UserId, ct);
        await Log("evolve.settings", null, ct);
        return Ok(await SettingsAsync(ct));
    }

    // ── 小工具 ───────────────────────────────────────
    private async Task<object> SettingsAsync(CancellationToken ct)
    {
        var evalUser = (await config.GetStringAsync(ConfigKeys.QualityEvalUser, "", ct)).Trim();
        if (evalUser.Length == 0)
            evalUser = await db.EvalRuns.AsNoTracking().Where(r => r.CompanyId == me.CompanyId).OrderByDescending(r => r.StartedAt).Select(r => r.RunAs).FirstOrDefaultAsync(ct) ?? "";
        return new
        {
            auto = (await config.GetStringAsync(ConfigKeys.EvoAuto, "suggest", ct)).Trim(),
            nightly = (await config.GetStringAsync(ConfigKeys.EvoNightly, "on", ct)).Trim(),
            evalUser = evalUser.Length > 0 ? evalUser : null,
        };
    }

    private async Task<Improvement> Load(Guid id, CancellationToken ct)
        => await db.Improvements.FirstOrDefaultAsync(x => x.Id == id && x.CompanyId == me.CompanyId, ct)
           ?? throw new DomainRuleException("EVO_NOT_FOUND", "这条改法找不到了");

    private static object Row(Improvement i) => new
    {
        i.Id, i.Code, i.Type, i.Title, Status = i.Status.ToString(), issues = i.IssueIds.Count, i.CreatedAt, i.TestedAt, i.Error,
        better = Better(i.Test), worse = Worse(i.Test), note = Note(i.Test),
    };

    private static int Better(string? test) => Int(test, "better");
    private static int Worse(string? test) => Int(test, "worse");

    private static int Int(string? test, string key)
    {
        if (string.IsNullOrEmpty(test)) return 0;
        try { return JsonDocument.Parse(test).RootElement.TryGetProperty(key, out var v) && v.TryGetInt32(out var n) ? n : 0; }
        catch (JsonException) { return 0; }
    }

    private static string? Note(string? test)
    {
        if (string.IsNullOrEmpty(test)) return null;
        try { return JsonDocument.Parse(test).RootElement.TryGetProperty("note", out var v) && v.ValueKind == JsonValueKind.String ? v.GetString() : null; }
        catch (JsonException) { return null; }
    }

    /// <summary>查得准改前改后差多少（改动记录里写 +2.1 %）。</summary>
    private static double? Gain(string? test)
    {
        if (string.IsNullOrEmpty(test)) return null;
        try
        {
            var r = JsonDocument.Parse(test).RootElement;
            if (!r.TryGetProperty("retrieval", out var x) || x.ValueKind != JsonValueKind.Object) return null;
            return x.TryGetProperty("before", out var b) && b.TryGetDouble(out var bv) && x.TryGetProperty("after", out var a) && a.TryGetDouble(out var av)
                ? Math.Round(av - bv, 1) : null;
        }
        catch (JsonException) { return null; }
    }

    private static JsonElement? Json(string? raw)
    {
        if (string.IsNullOrEmpty(raw)) return null;
        try { return JsonDocument.Parse(raw).RootElement.Clone(); }
        catch (JsonException) { return null; }
    }

    private Task Log(string action, Improvement? i, CancellationToken ct)
        => audit.WriteAsync(new AuditEntry(action, AuditResult.Success, UserId: me.UserId, Username: me.Username, CompanyId: me.CompanyId,
            TargetType: "improvement", TargetId: i?.Id.ToString(), Detail: i is null ? null : new { i.Code, i.Type, i.Title }), ct);
}
