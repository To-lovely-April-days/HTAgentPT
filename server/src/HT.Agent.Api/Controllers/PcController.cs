using System.Text.Json;
using HT.Agent.Application.Abstractions;
using HT.Agent.Domain;
using HT.Agent.Infrastructure.Services;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;

namespace HT.Agent.Api.Controllers;

/// <summary>「电脑助手」：桌面端的小窗口里说一件事，助手替用户在那台电脑上一步一步做。
/// run 是一条流：服务器要桌面端截屏、动手、问用户时发 need 事件；网页一收到先用 seen 回一声「收到了」，让桌面端做完，再用 reply 把结果送回来。</summary>
[ApiController]
[Route("api/pc")]
[Authorize]
public class PcController(PcAgentService agent, PcBridge bridge, ICurrentUser me, ILogger<PcController> logger) : ControllerBase
{
    private static readonly JsonSerializerOptions JsonOpts = new(JsonSerializerDefaults.Web);

    private bool Allowed => me.Permissions.Contains(PermissionKeys.QaInternal) || me.Permissions.Contains(PermissionKeys.QaPublic);

    /// <summary>这个人能不能用（后台开着、有问答权限）。</summary>
    [HttpGet("status")]
    public async Task<IActionResult> Status(CancellationToken ct) => Ok(new { enabled = Allowed && await agent.EnabledAsync(ct) });

    /// <summary>Ack：页面会不会对每个 need 先回一声「收到了」（新页面带 true；没带的是服务器更新前就开着的旧页面）。</summary>
    public record RunBody(string? What, bool Ack = false);

    /// <summary>做一件事（SSE）。事件：need / step / end，见 PcAgentService.RunAsync；出错是 error。</summary>
    [HttpPost("run")]
    public async Task Run([FromBody] RunBody body, CancellationToken ct)
    {
        var what = (body.What ?? "").Trim();
        if (!Allowed || !await agent.EnabledAsync(ct))
        {
            Response.StatusCode = 403;
            await Response.WriteAsJsonAsync(new { code = "FORBIDDEN", message = "电脑助手没有开，或者你的账号用不了。" }, ct);
            return;
        }
        if (what.Length is 0 or > 2000)
        {
            Response.StatusCode = 400;
            await Response.WriteAsJsonAsync(new { code = "BAD_REQUEST", message = what.Length == 0 ? "先说要做什么。" : "话太长了，说短一点。" }, ct);
            return;
        }
        Response.Headers.ContentType = "text/event-stream; charset=utf-8";
        Response.Headers.CacheControl = "no-cache";
        Response.Headers["X-Accel-Buffering"] = "no";

        async Task Send(QaEvent ev)
        {
            await Response.WriteAsync($"event: {ev.Kind}\n", ct);
            await Response.WriteAsync($"data: {JsonSerializer.Serialize(ev.Payload, JsonOpts)}\n\n", ct);
            await Response.Body.FlushAsync(ct);
        }
        try { await agent.RunAsync(what, body.Ack, Send, ct); }
        catch (OperationCanceledException) when (ct.IsCancellationRequested)
        {
            // 用户按了停止、关了小窗口：安静收场
        }
        catch (Exception ex)
        {
            logger.LogError(ex, "电脑助手中断");
            await Response.WriteAsync("event: error\n", CancellationToken.None);
            await Response.WriteAsync($"data: {JsonSerializer.Serialize(new { message = "服务出错了，这件事中断了。" }, JsonOpts)}\n\n", CancellationToken.None);
            await Response.Body.FlushAsync(CancellationToken.None);
        }
    }

    public record SeenBody(string? Id);

    /// <summary>桌面端说「这件事收到了，正在做」。服务器靠它分清「那台电脑联系不上了」和「那一步做得慢」。</summary>
    [HttpPost("seen")]
    public IActionResult Seen([FromBody] SeenBody body)
        => Ok(new { ok = !string.IsNullOrEmpty(body.Id) && bridge.MarkSeen(me.UserId, body.Id) });

    /// <summary>问答助手正在替用户操作电脑时，用户在小窗口里点了「停下」或按了 Esc：只停电脑上的这一段，回答接着写完。</summary>
    [HttpPost("stop")]
    public IActionResult Stop() => Ok(new { ok = bridge.Stop(me.UserId) });

    /// <summary>桌面端的回话。image 是截屏（JPEG 的 base64）。</summary>
    public record ReplyBody(string? Id, bool Ok, string? Error, string? Image, bool Moved, string? Text);

    [HttpPost("reply")]
    [RequestSizeLimit(12 * 1024 * 1024)]
    public IActionResult Reply([FromBody] ReplyBody body)
    {
        if (string.IsNullOrEmpty(body.Id)) return BadRequest(new { code = "BAD_REQUEST", message = "少了编号" });
        byte[]? image = null;
        if (!string.IsNullOrEmpty(body.Image))
        {
            try { image = Convert.FromBase64String(body.Image); }
            catch (FormatException) { return BadRequest(new { code = "BAD_REQUEST", message = "截屏读不了" }); }
        }
        var text = body.Text is { Length: > 2000 } t ? t[..2000] : body.Text;
        return bridge.Answer(me.UserId, body.Id, new PcBridge.Reply(body.Ok, body.Error, image, body.Moved, text))
            ? (IActionResult)Ok(new { ok = true })
            : NotFound(new { code = "NOT_FOUND", message = "这一步已经过了（等太久，或者已经回过了）" });
    }
}
