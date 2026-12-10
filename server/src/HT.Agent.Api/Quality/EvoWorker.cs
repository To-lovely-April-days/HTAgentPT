using System.Diagnostics;
using System.Text.Json;
using System.Threading.Channels;
using HT.Agent.Application.Abstractions;
using HT.Agent.Application.Logic;
using HT.Agent.Domain;
using HT.Agent.Domain.Entities;
using HT.Agent.Infrastructure.Persistence;
using HT.Agent.Infrastructure.Services;
using Microsoft.EntityFrameworkCore;

namespace HT.Agent.Api.Quality;

/// <summary>自我改进的后台：
/// ① 找原因、提改法：看还没处理的错题（员工点「没帮上」的、系统发现的），模型按检索记录里核对出来的事实判断错在哪一步，能修的提一条改法（同一件事合并成一条）；
/// ② 试改法：挑受影响的测试题和那几道错题，用测试账号各问两遍——不带改法、带改法（只在这次问答里生效，不上线）——比哪些题变对、哪些变差；
/// ③ 每晚 03:00（北京时间）：找改法、试改法，再把全部测试题跑一遍。
/// 一次只做一件事（和在线问答共用模型）。别名这种小改动，自动程度设成「测试通过就上」时，没变差、有变对的自动采用。</summary>
public sealed class EvoWorker(IServiceScopeFactory scopes, EvalRunner runner, IToolChatClient model, ILogger<EvoWorker> logger) : BackgroundService
{
    private readonly Channel<(string Kind, Guid Id)> _queue = Channel.CreateUnbounded<(string, Guid)>();

    /// <summary>正在做什么（界面上显示）；空 = 闲着。</summary>
    public static volatile string? Doing;

    public ValueTask ProposeAsync(Guid companyId) => _queue.Writer.WriteAsync(("propose", companyId));
    public ValueTask TestAsync(Guid improvementId) => _queue.Writer.WriteAsync(("test", improvementId));

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        try
        {
            await using var scope = scopes.CreateAsyncScope();
            var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();
            await db.Improvements.Where(i => i.Status == ImprovementStatus.Testing)
                .ExecuteUpdateAsync(u => u.SetProperty(i => i.Status, ImprovementStatus.Failed).SetProperty(i => i.Error, "服务重启，没试完，可以再试一次"), stoppingToken);
        }
        catch (Exception ex) when (ex is not OperationCanceledException) { logger.LogWarning(ex, "自我改进：启动时清理没试完的改法失败"); }

        _ = NightlyAsync(stoppingToken);
        await foreach (var (kind, id) in _queue.Reader.ReadAllAsync(stoppingToken))
        {
            try
            {
                if (kind == "propose") await ProposeJobAsync(id, stoppingToken);
                else await TestJobAsync(id, stoppingToken);
            }
            catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested) { return; }
            catch (Exception ex) { logger.LogError(ex, "自我改进：{Kind} {Id} 出错", kind, id); }
            finally { Doing = null; }
        }
    }

    // ── 每晚 ─────────────────────────────────────────
    private async Task NightlyAsync(CancellationToken ct)
    {
        DateOnly? done = null;
        while (!ct.IsCancellationRequested)
        {
            try
            {
                await Task.Delay(TimeSpan.FromMinutes(10), ct);
                var now = HomeService.Now;
                var today = DateOnly.FromDateTime(now.DateTime);
                if (now.Hour != 3 || done == today) continue;
                done = today;
                await using var scope = scopes.CreateAsyncScope();
                var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();
                var config = scope.ServiceProvider.GetRequiredService<IRuntimeConfig>();
                if (!(await config.GetStringAsync(ConfigKeys.EvoNightly, "on", ct)).Trim().Equals("on", StringComparison.OrdinalIgnoreCase)) continue;
                foreach (var company in await db.Companies.AsNoTracking().Select(c => c.Id).ToListAsync(ct))
                {
                    await ProposeAsync(company);
                    await StartFullRunAsync(db, config, company, ct);
                }
            }
            catch (OperationCanceledException) when (ct.IsCancellationRequested) { return; }
            catch (Exception ex) { logger.LogWarning(ex, "自我改进：每晚的任务出错"); }
        }
    }

    /// <summary>每晚把全部测试题跑一遍（和后台「跑一遍」一样，用测试账号；没配测试账号、没有题、正在跑的就不跑）。</summary>
    private async Task StartFullRunAsync(AppDbContext db, IRuntimeConfig config, Guid companyId, CancellationToken ct)
    {
        if (await db.EvalRuns.AnyAsync(r => r.CompanyId == companyId && r.Status == EvalRunStatus.Running, ct)) return;
        var total = await db.EvalQuestions.CountAsync(q => q.CompanyId == companyId && q.IsActive, ct);
        if (total == 0) return;
        var runAs = await RunAsUserAsync(db, config, companyId, ct);
        if (runAs is null) return;
        var run = new EvalRun
        {
            Id = Guid.NewGuid(), CompanyId = companyId, Total = total, RunAs = runAs.Username, StartedById = Guid.Empty, StartedAt = DateTimeOffset.UtcNow,
            Config = JsonSerializer.Serialize(new Dictionary<string, string> { ["eval.level"] = "auto", ["evo.nightly"] = "on" }),
            Changes = "每晚自动跑",
        };
        db.EvalRuns.Add(run);
        await db.SaveChangesAsync(ct);
        await runner.EnqueueAsync(run.Id);
    }

    /// <summary>用哪个账号问：系统设置里的测试账号；没配就用最近一次「跑一遍」用的账号。</summary>
    private static async Task<AppUser?> RunAsUserAsync(AppDbContext db, IRuntimeConfig config, Guid companyId, CancellationToken ct)
    {
        var name = (await config.GetStringAsync(ConfigKeys.QualityEvalUser, "", ct)).Trim();
        if (name.Length == 0)
            name = await db.EvalRuns.AsNoTracking().Where(r => r.CompanyId == companyId).OrderByDescending(r => r.StartedAt).Select(r => r.RunAs).FirstOrDefaultAsync(ct) ?? "";
        if (name.Length == 0) return null;
        return await db.Users.Include(u => u.Role).AsNoTracking()
            .FirstOrDefaultAsync(u => u.Username == name && u.CompanyId == companyId && u.IsActive && u.Role != null, ct);
    }

    // ── ① 找原因、提改法 ─────────────────────────────
    private async Task ProposeJobAsync(Guid companyId, CancellationToken ct)
    {
        Doing = "找原因、提改法";
        await using var scope = scopes.CreateAsyncScope();
        var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();
        var config = scope.ServiceProvider.GetRequiredService<IRuntimeConfig>();
        var since = DateTimeOffset.UtcNow.AddDays(-60);
        var all = await db.Improvements.Where(i => i.CompanyId == companyId).ToListAsync(ct);
        var used = all.SelectMany(i => i.IssueIds).ToHashSet();
        var issues = (await db.AnswerIssues.Include(i => i.Message).ThenInclude(m => m!.Session)
                .Where(i => i.CompanyId == companyId && i.Status == IssueStatus.Open && i.CreatedAt >= since)
                .OrderByDescending(i => i.CreatedAt).Take(60).ToListAsync(ct))
            .Where(i => !used.Contains(i.Id) && i.Message is not null).Take(10).ToList();
        if (issues.Count == 0) return;

        var skills = (await db.AssistantSkills.AsNoTracking().Where(s => s.CompanyId == companyId && s.Status == SkillStatus.Enabled)
                .Select(s => new { s.Name, s.Id }).ToListAsync(ct))
            .GroupBy(s => s.Name).ToDictionary(g => g.Key, g => g.First().Id);
        var rules = EvoPlan.Rules(await config.GetStringAsync(ConfigKeys.CompanyRules, "", ct));
        var threshold = await config.GetDoubleAsync(ConfigKeys.ScoreThreshold, 0.62, ct);
        var askerIds = issues.Select(i => i.Message!.Session?.UserId ?? Guid.Empty).Distinct().ToList();
        var names = await db.Users.AsNoTracking().Where(u => askerIds.Contains(u.Id)).ToDictionaryAsync(u => u.Id, u => u.DisplayName, ct);
        var open = all.Where(i => i.Status is ImprovementStatus.Proposed or ImprovementStatus.Testing or ImprovementStatus.Ready or ImprovementStatus.Failed).ToList();
        var next = all.Select(i => i.Code.StartsWith("E-") && int.TryParse(i.Code[2..], out var v) ? v : 0).DefaultIfEmpty(0).Max();
        var created = new List<Improvement>();

        foreach (var issue in issues)
        {
            var msg = issue.Message!;
            var askerId = msg.Session?.UserId ?? Guid.Empty;
            var asker = names.GetValueOrDefault(askerId, "同事");
            var facts = IssueFacts.From(msg.Payload, threshold);
            var input = EvoPlan.ProposeInput(new EvoPlan.IssueInput(asker, msg.Question, msg.Answer ?? "", issue.Reason, issue.Comment, facts), skills.Keys, rules);
            var p = EvoPlan.ParsePropose(await AskAsync(EvoPlan.ProposePrompt, input, 800, ct), skills);
            if (p is null) continue;
            issue.Category ??= p.Category;
            var change = p.Change;
            if (p.Type == "memory" && change is not null)
            {
                change.UserId = askerId == Guid.Empty ? null : askerId;
                change.UserName = asker;
                change = EvoPlan.Clean("memory", change);
            }
            if (p.Type is null || change is null) { await db.SaveChangesAsync(ct); continue; }

            // 同一件事已经有一条在等着：并进去
            var key = EvoPlan.Key(p.Type, change);
            var same = open.Concat(created).FirstOrDefault(x => x.Type == p.Type
                && JsonSerializer.Deserialize<EvoPlan.Change>(x.Change, EvoPlan.Json) is { } xc && EvoPlan.Key(x.Type, xc) == key);
            if (same is not null)
            {
                same.IssueIds = [.. same.IssueIds, issue.Id];
                same.ExpectDoc ??= p.ExpectDoc;
                same.ExpectPoint ??= p.ExpectPoint;
                await db.SaveChangesAsync(ct);
                continue;
            }
            var imp = new Improvement
            {
                Id = Guid.NewGuid(), CompanyId = companyId, Code = $"E-{++next:000}", Type = p.Type, Title = LitPlan.Clip(EvoPlan.Title(p.Type, change), 300),
                Change = JsonSerializer.Serialize(change, EvoPlan.Json), Diagnosis = p.Diagnosis, Category = p.Category,
                Evidence = JsonSerializer.Serialize(facts.Take(12), EvoPlan.Json), IssueIds = [issue.Id],
                ExpectDoc = p.ExpectDoc, ExpectPoint = p.ExpectPoint, Status = ImprovementStatus.Proposed, CreatedAt = DateTimeOffset.UtcNow,
            };
            // 记忆只影响提问人自己，不拿测试题试
            if (imp.Type == "memory")
            {
                imp.Status = ImprovementStatus.Ready;
                imp.TestedAt = DateTimeOffset.UtcNow;
                imp.Test = JsonSerializer.Serialize(new { rows = Array.Empty<object>(), better = 0, worse = 0, note = $"只影响{asker}自己，不用拿测试题试" }, EvoPlan.Json);
            }
            db.Improvements.Add(imp);
            created.Add(imp);
            await db.SaveChangesAsync(ct);
        }
        foreach (var imp in created.Where(i => i.Status == ImprovementStatus.Proposed)) await TestAsync(imp.Id);
    }

    // ── ② 试改法 ─────────────────────────────────────
    private async Task TestJobAsync(Guid id, CancellationToken ct)
    {
        await using var scope = scopes.CreateAsyncScope();
        var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();
        var config = scope.ServiceProvider.GetRequiredService<IRuntimeConfig>();
        var imp = await db.Improvements.FirstOrDefaultAsync(i => i.Id == id, ct);
        if (imp is null || imp.Status is not (ImprovementStatus.Proposed or ImprovementStatus.Failed or ImprovementStatus.Ready)) return;
        Doing = $"试改法 {imp.Code}";
        imp.Status = ImprovementStatus.Testing;
        imp.Error = null;
        await db.SaveChangesAsync(ct);
        try
        {
            var user = await RunAsUserAsync(db, config, imp.CompanyId, ct);
            if (user is null) throw new InvalidOperationException("没有测试账号：在「回答质量 → 测试题」里先跑一遍，或在系统设置里配测试账号");
            var change = JsonSerializer.Deserialize<EvoPlan.Change>(imp.Change, EvoPlan.Json) ?? new EvoPlan.Change();
            var trial = new EvoPlan.Trial(imp.Type, change);

            var bank = await db.EvalQuestions.AsNoTracking().Where(q => q.CompanyId == imp.CompanyId && q.IsActive).OrderBy(q => q.Code).ToListAsync(ct);
            var picked = EvoPlan.Affected(imp.Type, change, bank.Select(q => new EvoPlan.Q(q.Id, q.Code, q.Question)).ToList()).Select(q => q.Id).ToHashSet();
            var list = bank.Where(q => picked.Contains(q.Id)).Select(q => (Q: q, Source: "test")).ToList();
            // 那几道错题本身也问一遍（最多 3 道）：写了应该查到什么的按那个判，没写的按用没用上资料判
            var issueQs = await db.AnswerIssues.AsNoTracking().Where(i => imp.IssueIds.Contains(i.Id) && i.Message != null)
                .Select(i => i.Message!.Question).Where(q => q.Length > 0).Distinct().Take(3).ToListAsync(ct);
            list.AddRange(issueQs.Select(q => (Q: new EvalQuestion
            {
                Id = Guid.NewGuid(), CompanyId = imp.CompanyId, Code = "错题", Question = q, Source = "issue", CreatedById = Guid.Empty,
                ExpectDocs = imp.ExpectDoc is null ? [] : [imp.ExpectDoc], ExpectPoints = imp.ExpectPoint is null ? [] : [imp.ExpectPoint],
            }, Source: "issue")));

            var sw = Stopwatch.StartNew();
            var rows = new List<Row>();
            var n = 0;
            foreach (var (q, source) in list)
            {
                n++;
                Doing = $"试改法 {imp.Code} · 第 {n} / {list.Count} 题";
                var (b, ub) = await runner.AskOneAsync(user, q, null, null, ct);
                var (a, ua) = await runner.AskOneAsync(user, q, null, sp => sp.GetRequiredService<EvoOverlay>().Trial = trial, ct);
                var judged = q.ExpectDocs.Count > 0 || q.ExpectPoints.Count > 0 || q.ExpectProjects.Count > 0 || q.ExpectAsk;
                bool Pass(EvalResult r, int used) => r.Error is null && (judged ? r.RetrievalOk != false && r.AnswerOk != false : used > 0);
                rows.Add(new Row(q.Code, LitPlan.Clip(q.Question, 200), source, Pass(b, ub), Pass(a, ua),
                    b.RetrievalOk, a.RetrievalOk, b.AnswerOk, a.AnswerOk, LitPlan.Clip(a.Answer ?? "", 400)));
            }
            static double? Pct(IEnumerable<bool?> xs) { var l = xs.Where(x => x is not null).ToList(); return l.Count == 0 ? null : Math.Round(100.0 * l.Count(x => x == true) / l.Count, 1); }
            var better = rows.Count(r => !r.Before && r.After);
            var worse = rows.Count(r => r.Before && !r.After);
            imp.Test = JsonSerializer.Serialize(new
            {
                rows, better, worse, total = rows.Count, seconds = Math.Round(sw.Elapsed.TotalSeconds),
                retrieval = new { before = Pct(rows.Select(r => r.RetrievalBefore)), after = Pct(rows.Select(r => r.RetrievalAfter)) },
                answer = new { before = Pct(rows.Select(r => r.AnswerBefore)), after = Pct(rows.Select(r => r.AnswerAfter)) },
                note = rows.Count == 0 ? "没有受影响的测试题，也没有能问的错题" : null,
            }, EvoPlan.Json);
            imp.TestedAt = DateTimeOffset.UtcNow;
            imp.Status = ImprovementStatus.Ready;
            await db.SaveChangesAsync(ct);

            // 自动程度：别名测试没变差、有变对的，自动上线
            var auto = (await config.GetStringAsync(ConfigKeys.EvoAuto, "suggest", ct)).Trim();
            if (auto == "alias" && imp.Type == "alias" && worse == 0 && better > 0)
                await EvoApplier.AdoptAsync(db, config, imp, null, true, ct);
        }
        catch (Exception ex) when (ex is not OperationCanceledException || !ct.IsCancellationRequested)
        {
            logger.LogWarning(ex, "自我改进：试改法 {Code} 出错", imp.Code);
            imp.Status = ImprovementStatus.Failed;
            imp.Error = LitPlan.Clip(ex.Message, 300);
            await db.SaveChangesAsync(CancellationToken.None);
        }
    }

    private sealed record Row(string Code, string Question, string Source, bool Before, bool After,
        bool? RetrievalBefore, bool? RetrievalAfter, bool? AnswerBefore, bool? AnswerAfter, string Answer);

    /// <summary>一次快速的模型调用（不思考、不给工具），2 分钟没回来就算了。</summary>
    private async Task<string> AskAsync(string system, string user, int maxTokens, CancellationToken ct)
    {
        using var cts = CancellationTokenSource.CreateLinkedTokenSource(ct);
        cts.CancelAfter(TimeSpan.FromMinutes(2));
        try
        {
            var r = await model.RunRoundAsync([new AgentMessage("system", system), new AgentMessage("user", user)], [],
                new ToolRoundOptions(AllowTools: false, Think: false, MaxTokens: maxTokens, Temperature: 0.1), null, cts.Token);
            return r.Content;
        }
        catch (Exception ex) when (!ct.IsCancellationRequested)
        {
            logger.LogInformation("自我改进：模型没回（{Error}）", ex.Message);
            return "";
        }
    }
}
