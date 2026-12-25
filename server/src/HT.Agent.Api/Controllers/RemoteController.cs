using HT.Agent.Api.Security;
using HT.Agent.Application.Abstractions;
using HT.Agent.Domain;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;

namespace HT.Agent.Api.Controllers;

/// <summary>
/// 桌面客户端（在外面用）：登录换钥匙。客户端里带着一把人人相同的门铃钥匙，只够得着这一个入口；
/// 账号口令对了，就发一把只属于这个人这台电脑的钥匙，客户端换上它再进系统。
/// </summary>
[ApiController]
[Route("api/remote")]
public class RemoteController(IAuthService auth, IRemoteKeyService keys, LoginThrottle throttle) : ControllerBase
{
    public record EnrollBody(string? Username, string? Password, string? TerminalId, string? TerminalName, string? DeviceId, string? DeviceName);

    [HttpPost("enroll")]
    [AllowAnonymous]
    public async Task<IActionResult> Enroll([FromBody] EnrollBody body, CancellationToken ct)
    {
        // 只认从门铃钥匙的通道地址来的：服务器要是看不到通道地址（前面的转发没把地址带过来），门铃的限制就不起作用，这里宁可不发钥匙
        var ip = Request.Headers["X-Real-IP"].FirstOrDefault();
        var gate = await keys.GateAsync(ct);
        if (string.IsNullOrEmpty(ip) || !gate.Doors.Contains(ip))
            return StatusCode(StatusCodes.Status403Forbidden, new { code = "NOT_FROM_CLIENT", message = "这个入口只给 RTQEN 客户端第一次登录时用" });

        var username = (body.Username ?? "").Trim();
        if (username.Length == 0 || string.IsNullOrEmpty(body.Password))
            return BadRequest(new { code = "BAD_REQUEST", message = "账号和口令都要填" });

        var wait = throttle.MinutesToWait(username);
        if (wait > 0)
            return StatusCode(StatusCodes.Status429TooManyRequests, new { code = "TOO_MANY_ATTEMPTS", message = $"口令输错的次数太多了，请 {wait} 分钟后再试" });

        var terminalId = body.TerminalId ?? Request.Headers["X-Terminal-Id"].FirstOrDefault() ?? "unknown";
        var result = await auth.LoginAsync(new LoginRequest(username, body.Password, terminalId, body.TerminalName, ip), ct);
        if (!result.Ok || result.Profile is null)
        {
            if (result.ReasonCode == LoginReasonCodes.BadCredentials) throttle.Fail(username);
            return Unauthorized(new { code = result.ReasonCode, message = result.Message });
        }
        throttle.Clear(username);

        var conf = await keys.IssueAsync(result.Profile.Id, result.Profile.Username, body.DeviceId ?? "", body.DeviceName, ip, ct);
        return Ok(new { token = result.Token, profile = result.Profile, supersededOther = result.SupersededOther, conf });
    }
}

/// <summary>后台「备份与远程接入」里管客户端钥匙：看还剩几把、发给了谁、导入、收回。</summary>
[ApiController]
[Route("api/ops/remote-keys")]
[Authorize]
[RequirePermission(PermissionKeys.SystemConfig)]
public class RemoteKeysController(IRemoteKeyService keys) : ControllerBase
{
    [HttpGet]
    public async Task<IActionResult> Overview(CancellationToken ct) => Ok(await keys.OverviewAsync(ct));

    [HttpPost("import")]
    [RequestSizeLimit(2 * 1024 * 1024)]
    public async Task<IActionResult> Import([FromBody] RemoteKeyImport file, CancellationToken ct) => Ok(await keys.ImportAsync(file, ct));

    [HttpPost("{id:guid}/revoke")]
    public async Task<IActionResult> Revoke(Guid id, CancellationToken ct)
    {
        await keys.RevokeAsync(id, ct);
        return NoContent();
    }
}
