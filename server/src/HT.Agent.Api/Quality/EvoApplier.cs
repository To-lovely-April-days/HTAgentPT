using System.Text.Json;
using HT.Agent.Application.Abstractions;
using HT.Agent.Application.Logic;
using HT.Agent.Domain;
using HT.Agent.Domain.Entities;
using HT.Agent.Infrastructure.Persistence;
using Microsoft.EntityFrameworkCore;

namespace HT.Agent.Api.Quality;

/// <summary>自我改进的「采用」和「撤回」：把改法真的改上去（别名进词表、技能加一版、公司规则加一行、记忆记到那个人那里），
/// 改之前的样子记在 Before 里，撤回时照着恢复。采用时把错题存成测试题、把错题标成已处理（要告诉提问人的照旧会告诉）。</summary>
public static class EvoApplier
{
    private const string CommonTerm = "common_term";

    private sealed class BeforeState
    {
        public Guid? TermId { get; set; }
        public bool Created { get; set; }
        public string? Aliases { get; set; }
        public List<string> Added { get; set; } = [];
        public Guid? SkillId { get; set; }
        public string? Block { get; set; }
        public string? Rule { get; set; }
        public Guid? MemoryId { get; set; }
    }

    public static async Task AdoptAsync(AppDbContext db, IRuntimeConfig config, Improvement imp, Guid? byUserId, bool auto, CancellationToken ct)
    {
        if (imp.Status is not (ImprovementStatus.Ready or ImprovementStatus.Failed or ImprovementStatus.Proposed))
            throw new DomainRuleException("EVO_STATE", "这条改法现在不能采用");
        var c = JsonSerializer.Deserialize<EvoPlan.Change>(imp.Change, EvoPlan.Json) ?? new EvoPlan.Change();
        var before = new BeforeState();
        var now = DateTimeOffset.UtcNow;
        switch (imp.Type)
        {
            case "alias":
            {
                var term = await db.VocabTerms.FirstOrDefaultAsync(v => v.VocabKey == CommonTerm && v.Value == c.Value, ct);
                if (term is null)
                {
                    term = new VocabTerm { Id = Guid.NewGuid(), VocabKey = CommonTerm, Value = c.Value!, Aliases = string.Join("、", c.Aliases), IsActive = true };
                    db.VocabTerms.Add(term);
                    before.Created = true;
                    before.Added = [.. c.Aliases];
                }
                else
                {
                    before.Aliases = term.Aliases;
                    var list = QuestionHints.SplitAliases(term.Aliases).ToList();
                    foreach (var a in c.Aliases.Where(a => !list.Contains(a))) { list.Add(a); before.Added.Add(a); }
                    term.Aliases = string.Join("、", list);
                    term.IsActive = true;
                }
                before.TermId = term.Id;
                break;
            }
            case "skill":
            {
                var s = await db.AssistantSkills.FirstOrDefaultAsync(x => x.Id == c.SkillId && x.CompanyId == imp.CompanyId, ct)
                        ?? throw new DomainRuleException("EVO_SKILL", "要改的技能已经不在了");
                var block = $"\n\n## 补充（自我改进 {imp.Code}）\n- {c.Add}";
                s.Body += block;
                s.Version++;
                s.UpdatedAt = now;
                s.UpdatedById = byUserId;
                db.AssistantSkillVersions.Add(new AssistantSkillVersion
                {
                    SkillId = s.Id, Version = s.Version, Name = s.Name, Description = s.Description, Body = s.Body,
                    Note = $"自我改进 {imp.Code}", EditedById = byUserId, EditedAt = now,
                });
                before.SkillId = s.Id;
                before.Block = block;
                break;
            }
            case "rule":
            {
                var rules = EvoPlan.Rules(await config.GetStringAsync(ConfigKeys.CompanyRules, "", ct));
                if (!rules.Contains(c.Text!)) rules.Add(c.Text!);
                await config.SetAsync(ConfigKeys.CompanyRules, string.Join("\n", rules), byUserId, ct);
                before.Rule = c.Text;
                break;
            }
            case "memory":
            {
                var m = new UserMemory { Id = Guid.NewGuid(), UserId = c.UserId!.Value, Kind = c.Kind ?? "工作", Text = c.Text!, Source = "manual", CreatedAt = now, UpdatedAt = now };
                db.UserMemories.Add(m);
                before.MemoryId = m.Id;
                break;
            }
            default: throw new DomainRuleException("EVO_TYPE", "不认识的改法类型");
        }

        imp.Before = JsonSerializer.Serialize(before, EvoPlan.Json);
        imp.Status = ImprovementStatus.Adopted;
        imp.Auto = auto;
        imp.DecidedById = byUserId;
        imp.DecidedAt = now;

        // 错题存成测试题（写了应该查到什么或答案要点才存，不然存了也判不了对错），错题标成已处理
        var issues = await db.AnswerIssues.Include(i => i.Message).Where(i => imp.IssueIds.Contains(i.Id)).ToListAsync(ct);
        var first = issues.FirstOrDefault(i => i.EvalQuestionId is null && i.Message is not null && i.Message.Question.Length > 0);
        if (first is not null && (imp.ExpectDoc is not null || imp.ExpectPoint is not null))
        {
            var codes = await db.EvalQuestions.Where(q => q.CompanyId == imp.CompanyId).Select(q => q.Code).ToListAsync(ct);
            var max = codes.Select(x => x.StartsWith('Q') && int.TryParse(x[1..], out var v) ? v : 0).DefaultIfEmpty(0).Max();
            var q = new EvalQuestion
            {
                Id = Guid.NewGuid(), CompanyId = imp.CompanyId, Code = $"Q{max + 1:000}", Question = LitPlan.Clip(first.Message!.Question, 1000),
                ExpectDocs = imp.ExpectDoc is null ? [] : [imp.ExpectDoc], ExpectPoints = imp.ExpectPoint is null ? [] : [imp.ExpectPoint],
                Source = "issue", IssueId = first.Id, CreatedById = byUserId ?? Guid.Empty, CreatedAt = now,
            };
            db.EvalQuestions.Add(q);
            first.EvalQuestionId = q.Id;
            imp.EvalQuestionId = q.Id;
        }
        foreach (var i in issues.Where(i => i.Status == IssueStatus.Open))
        {
            i.Status = IssueStatus.Resolved;
            i.Category ??= imp.Category;
            i.ResolveNote = LitPlan.Clip($"按改法 {imp.Code} 改了：{imp.Title}", 200);
            i.ResolvedAt = now;
            i.ResolvedById = byUserId;
            i.SeenAt = null;
        }
        await db.SaveChangesAsync(ct);
    }

    public static async Task RevertAsync(AppDbContext db, IRuntimeConfig config, Improvement imp, Guid? byUserId, CancellationToken ct)
    {
        if (imp.Status != ImprovementStatus.Adopted) throw new DomainRuleException("EVO_STATE", "只有采用了的改法能撤回");
        var b = imp.Before is { Length: > 0 } raw ? JsonSerializer.Deserialize<BeforeState>(raw, EvoPlan.Json) ?? new BeforeState() : new BeforeState();
        var now = DateTimeOffset.UtcNow;
        switch (imp.Type)
        {
            case "alias":
                if (b.TermId is { } tid && await db.VocabTerms.FirstOrDefaultAsync(v => v.Id == tid, ct) is { } term)
                {
                    if (b.Created) term.IsActive = false;
                    else term.Aliases = string.Join("、", QuestionHints.SplitAliases(term.Aliases).Where(a => !b.Added.Contains(a)));
                }
                break;
            case "skill":
                if (b.SkillId is { } sid && b.Block is { Length: > 0 } block
                    && await db.AssistantSkills.FirstOrDefaultAsync(x => x.Id == sid, ct) is { } s && s.Body.Contains(block))
                {
                    s.Body = s.Body.Replace(block, "");
                    s.Version++;
                    s.UpdatedAt = now;
                    s.UpdatedById = byUserId;
                    db.AssistantSkillVersions.Add(new AssistantSkillVersion
                    {
                        SkillId = s.Id, Version = s.Version, Name = s.Name, Description = s.Description, Body = s.Body,
                        Note = $"撤回自我改进 {imp.Code}", EditedById = byUserId, EditedAt = now,
                    });
                }
                break;
            case "rule":
                if (b.Rule is { Length: > 0 } rule)
                {
                    var rules = EvoPlan.Rules(await config.GetStringAsync(ConfigKeys.CompanyRules, "", ct)).Where(r => r != rule);
                    await config.SetAsync(ConfigKeys.CompanyRules, string.Join("\n", rules), byUserId, ct);
                }
                break;
            case "memory":
                if (b.MemoryId is { } mid) await db.UserMemories.Where(m => m.Id == mid).ExecuteDeleteAsync(ct);
                break;
        }
        imp.Status = ImprovementStatus.Reverted;
        imp.RevertedAt = now;
        await db.SaveChangesAsync(ct);
    }
}
