using System.Text.Json;
using HT.Agent.Application.Abstractions;
using HT.Agent.Domain;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;

namespace HT.Agent.Api.Controllers;

[ApiController]
[Route("api/chat")]
[Authorize]
public class ChatController(IQaService qa, ICurrentUser me, IAuditWriter audit, IRuntimeConfig config, ILogger<ChatController> logger,
    HT.Agent.Infrastructure.Persistence.AppDbContext db, IFileStorage storage) : ControllerBase
{
    /// <summary>「＋ → 插件」里的技能：已启用、放进清单的、这个人的角色能用的技能，按分类。
    /// ppt：技能里用到「做 PPT」，选了它就顺手请用户挑模板（可以不挑）。</summary>
    [HttpGet("skills")]
    public async Task<IActionResult> Skills(CancellationToken ct)
    {
        var rows = await Microsoft.EntityFrameworkCore.EntityFrameworkQueryableExtensions.ToListAsync(
            db.AssistantSkills.Where(s => s.CompanyId == me.CompanyId && s.Status == HT.Agent.Domain.Entities.SkillStatus.Enabled && s.InMenu)
                .OrderBy(s => s.Category).ThenBy(s => s.Name)
                .Select(s => new { s.Code, s.Name, s.Category, s.Description, s.Roles, Ppt = s.Body.Contains("make_ppt") }), ct);
        var internalUser = me.Permissions.Contains(PermissionKeys.QaInternal);
        // 「技能库」里卸载了的不列
        var off = CodeList.Parse(await Microsoft.EntityFrameworkCore.EntityFrameworkQueryableExtensions.FirstOrDefaultAsync(
            db.Users.Where(u => u.Id == me.UserId).Select(u => u.SkillsOff), ct));
        return Ok(rows.Where(r => r.Roles.Count == 0 ? internalUser : r.Roles.Contains(me.RoleCode, StringComparer.OrdinalIgnoreCase))
            .Where(r => !off.Contains(r.Code))
            .Select(r => new { r.Code, r.Name, r.Category, r.Description, r.Ppt }));
    }

    /// <summary>「＋ → 插件」里的开关：这个人能用的联网搜索、内置浏览器这类替员工去外面办事的。关掉的随提问带上 off，那一问不给助手。
    /// 助手答题时自己用的本事（查物性、看图片、列计划……）不摆出来。</summary>
    [HttpGet("plugins")]
    public async Task<IActionResult> Plugins(CancellationToken ct)
    {
        async Task<bool> Can(string t) => await HT.Agent.Infrastructure.Services.AssistantService.ToolAllowedAsync(config, me, t, ct);
        var list = new List<object>();
        if (await Can("web_search")) list.Add(new { code = "web", label = "联网搜索", summary = "公司资料里没有、或问的是外面的公开信息时上网查，读网页" });
        foreach (var g in HT.Agent.Application.Logic.ToolCatalog.Groups)
        {
            if (!HT.Agent.Application.Logic.ToolCatalog.UserSwitches.Contains(g.Code)) continue;
            var ok = false;
            foreach (var t in g.Tools) if (await Can(t.StartsWith("browser_") ? "browser" : t)) { ok = true; break; } // 浏览器几个工具共用一个开关
            if (ok) list.Add(new { code = g.Code, label = g.Label, summary = g.Summary });
        }
        return Ok(list);
    }

    /// <summary>下载助手做的文件（Excel、Word……）。只有让助手做文件的那个人能下；过了保留期文件就删了。</summary>
    [HttpGet("made-files/{id:guid}")]
    public async Task<IActionResult> MadeFile(Guid id, CancellationToken ct)
    {
        var f = await Microsoft.EntityFrameworkCore.EntityFrameworkQueryableExtensions.FirstOrDefaultAsync(
            db.MadeFiles, x => x.Id == id && x.UserId == me.UserId && x.CompanyId == me.CompanyId && x.Ok, ct);
        if (f is null) return NotFound(new { code = "NOT_FOUND", message = "找不到这个文件" });
        if (f.FileKey is null || f.ExpiresAt < DateTimeOffset.UtcNow)
            return StatusCode(410, new { code = "EXPIRED", message = "这个文件已经过了保留期，删掉了。可以让助手再做一份。" });
        var type = f.Kind switch
        {
            "xlsx" => "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            "docx" => "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
            "pptx" => "application/vnd.openxmlformats-officedocument.presentationml.presentation",
            "pdf" => "application/pdf",
            "csv" => "text/csv",
            "png" => "image/png",
            "dxf" => "application/dxf",
            "step" => "model/step",
            _ => "application/octet-stream"
        };
        var st = await storage.OpenAsync(f.FileKey, ct);
        return File(st, type, f.FileName);
    }

    /// <summary>助手做的三维模型（STEP）转成网页上能看的网格：第一次看时在代码解释器里转，之后直接取存好的。只有做这个文件的人能看。</summary>
    [HttpGet("made-files/{id:guid}/mesh")]
    public async Task<IActionResult> MadeFileMesh(Guid id, [FromServices] HT.Agent.Infrastructure.Services.ModelMeshService meshes, CancellationToken ct)
    {
        var f = await Microsoft.EntityFrameworkCore.EntityFrameworkQueryableExtensions.FirstOrDefaultAsync(
            db.MadeFiles, x => x.Id == id && x.UserId == me.UserId && x.CompanyId == me.CompanyId && x.Ok, ct);
        if (f is null || f.Kind != "step") return NotFound(new { code = "NOT_FOUND", message = "找不到这个三维模型" });
        if (f.FileKey is null || f.ExpiresAt < DateTimeOffset.UtcNow)
            return StatusCode(410, new { code = "EXPIRED", message = "这个文件已经过了保留期，删掉了。可以让助手再做一份。" });
        var (mesh, error, unavailable) = await meshes.GetAsync(f.Id, f.FileKey, ct);
        if (mesh is null) return StatusCode(unavailable ? 503 : 422, new { code = unavailable ? "SANDBOX_UNAVAILABLE" : "MESH_FAILED", message = error });
        Response.Headers.CacheControl = "private, max-age=86400";
        return File(mesh, "application/json");
    }

    /// <summary>助手做的 PPT 每页的预览图（文件卡上那一排）。</summary>
    [HttpGet("made-files/{id:guid}/pages/{n:int}")]
    public async Task<IActionResult> MadeFilePage(Guid id, int n, CancellationToken ct)
    {
        var f = await Microsoft.EntityFrameworkCore.EntityFrameworkQueryableExtensions.FirstOrDefaultAsync(
            db.MadeFiles, x => x.Id == id && x.UserId == me.UserId && x.CompanyId == me.CompanyId && x.Ok, ct);
        if (f is null || n < 1 || n > 60) return NotFound(new { code = "NOT_FOUND", message = "找不到这一页" });
        var key = $"made/{f.Id:N}-p{n}.jpg";
        if (f.FileKey is null || f.ExpiresAt < DateTimeOffset.UtcNow || !await storage.ExistsAsync(key, ct))
            return StatusCode(410, new { code = "EXPIRED", message = "预览图已经过了保留期" });
        Response.Headers.CacheControl = "private, max-age=86400";
        return File(await storage.OpenAsync(key, ct), "image/jpeg");
    }

    /// <summary>输入框里的「思考」：默认档位、能不能自己选、深度档开没开（模型服务上下文到 32K 才开），
    /// 以及现在的模型有哪几档（options，从低到高）：每档的名字、用的思考强度、最多查几轮、这一档现在能不能选。
    /// modelLevels = 档位跟着模型自带的四档走（强度由模型定，后台不能改）。</summary>
    [HttpGet("levels")]
    public async Task<IActionResult> Levels(CancellationToken ct)
    {
        var c = await HT.Agent.Infrastructure.Services.LevelConfig.LoadAsync(config, ct,
            HttpContext.RequestServices.GetService(typeof(HT.Agent.Infrastructure.Services.ModelContextProbe)) as HT.Agent.Infrastructure.Services.ModelContextProbe);
        var options = c.Shown.Select(l => new
        {
            code = HT.Agent.Application.Logic.ThinkLevels.Code(l), label = HT.Agent.Application.Logic.ThinkLevels.Label(l),
            effort = c.Levels[l].Effort, rounds = c.Levels[l].MaxRounds,
            available = l is not (HT.Agent.Application.Logic.ThinkLevel.Deep or HT.Agent.Application.Logic.ThinkLevel.Max) || c.DeepAvailable,
        });
        return Ok(new { @default = c.Default, userChoice = c.UserChoice, deepAvailable = c.DeepAvailable, contextTokens = c.ContextTokens, modelLevels = c.ModelLevels, options });
    }

    // SSE 手写响应不走 MVC 序列化管道，枚举转字符串要在这里单独配，否则密级/交付状态吐出来是数字
    private static readonly JsonSerializerOptions JsonOpts = new(JsonSerializerDefaults.Web)
    {
        Converters = { new System.Text.Json.Serialization.JsonStringEnumConverter() }
    };

    public record AskBody(Guid? SessionId, string Question, RetrievalRequest? Filters, string? ForcedIntent,
        List<Guid>? AttachmentIds = null, SkillTest? SkillTest = null, string? Level = null, string? BrowserTab = null,
        Guid? ProjectId = null, string? Skill = null, Guid? PptTemplate = null, List<string>? Off = null, string? Drawing = null, bool Pc = false);

    /// <summary>问答（表 8-1 POST /api/chat/completions）：SSE 流式。
    /// 事件：meta（改写与命中）→ delta*（增量）→ sources → done；或 meta → no_result。</summary>
    [HttpPost("completions")]
    public async Task Ask([FromBody] AskBody body, CancellationToken ct)
    {
        if (!me.Permissions.Contains(PermissionKeys.QaInternal) &&
            !me.Permissions.Contains(PermissionKeys.QaPublic))
        {
            await audit.WriteAsync(new AuditEntry("authz.denied", AuditResult.Denied,
                UserId: me.UserId, Username: me.Username, CompanyId: me.CompanyId,
                Detail: new { permission = "qa.*", path = "/api/chat/completions" }, Ip: me.Ip), ct);
            Response.StatusCode = 403;
            await Response.WriteAsJsonAsync(new { code = "FORBIDDEN", message = "你的角色没有问答权限。本次请求已被记录。" }, ct);
            return;
        }

        Response.Headers.ContentType = "text/event-stream; charset=utf-8";
        Response.Headers.CacheControl = "no-cache";
        Response.Headers["X-Accel-Buffering"] = "no";

        var retrieval = (body.Filters ?? new RetrievalRequest(body.Question)) with { Query = body.Question, AllowBelowThreshold = false };
        try
        {
            await foreach (var ev in qa.AskStreamAsync(new QaRequest(body.SessionId, body.Question, retrieval, body.ForcedIntent, body.AttachmentIds, body.SkillTest, body.Level, BrowserTab: body.BrowserTab, ProjectId: body.ProjectId, Skill: body.Skill, PptTemplate: body.PptTemplate, Off: body.Off, Drawing: body.Drawing, Pc: body.Pc), ct))
            {
                await Response.WriteAsync($"event: {ev.Kind}\n", ct);
                await Response.WriteAsync($"data: {JsonSerializer.Serialize(ev.Payload, JsonOpts)}\n\n", ct);
                await Response.Body.FlushAsync(ct);
            }
        }
        catch (OperationCanceledException) when (ct.IsCancellationRequested)
        {
            // 客户端主动断开：QaService 的 finally 已做残答落库，这里安静收场
        }
        catch (Exception ex)
        {
            // 响应头已发出，中间件管不到已开始的流——错误必须作为 SSE 事件送达，
            // 否则客户端只看到连接被硬掐，分不清是网络断了还是服务出错（10.3：明确提示）
            logger.LogError(ex, "问答流中断 {Question}", body.Question);
            var (code, message) = ex switch
            {
                DomainRuleException dre => (dre.Code, dre.Message),
                ForbiddenException fe => (fe.Code, fe.Message),
                _ => ("INTERNAL_ERROR", "服务处理出错，这一轮中断了。可以点「接着做」从断的地方继续，或稍后重试。")
            };
            await Response.WriteAsync("event: error\n", CancellationToken.None);
            await Response.WriteAsync($"data: {JsonSerializer.Serialize(new { code, message }, JsonOpts)}\n\n", CancellationToken.None);
            await Response.Body.FlushAsync(CancellationToken.None);
        }
    }
}
