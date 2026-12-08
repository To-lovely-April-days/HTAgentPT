using HT.Agent.Application.Abstractions;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;

namespace HT.Agent.Api.Controllers;

[ApiController]
[Route("api/auth")]
public class AuthController(IAuthService auth, ISignupService signups, ICurrentUser me) : ControllerBase
{
    public record LoginBody(string Username, string Password, string? TerminalId, string? TerminalName);

    [HttpPost("login")]
    [AllowAnonymous]
    public async Task<IActionResult> Login([FromBody] LoginBody body, CancellationToken ct)
    {
        var terminalId = body.TerminalId
            ?? Request.Headers["X-Terminal-Id"].FirstOrDefault()
            ?? "unknown";
        var result = await auth.LoginAsync(new LoginRequest(
            body.Username, body.Password, terminalId, body.TerminalName,
            HttpContext.Connection.RemoteIpAddress?.ToString()), ct);
        if (!result.Ok)
            return Unauthorized(new { code = result.ReasonCode, message = result.Message, signup = result.Signup });
        return Ok(new { token = result.Token, profile = result.Profile, supersededOther = result.SupersededOther });
    }

    /// <summary>登录页要的：能不能自己注册、是不是只开资料夹。</summary>
    [HttpGet("options")]
    [AllowAnonymous]
    public async Task<IActionResult> Options(CancellationToken ct) => Ok(await signups.OptionsAsync(ct));

    /// <summary>注册时能选的职位（不开放注册时是空的）。</summary>
    [HttpGet("positions")]
    [AllowAnonymous]
    public async Task<IActionResult> Positions(CancellationToken ct) => Ok(await signups.PickListAsync(ct));

    public record SignupBody(string DisplayName, string Username, string Password, string? EmployeeNo, Guid PositionId);

    /// <summary>员工自己注册：提交后等审批，通过才能登录。</summary>
    [HttpPost("signup")]
    [AllowAnonymous]
    public async Task<IActionResult> Signup([FromBody] SignupBody b, CancellationToken ct)
        => Ok(await signups.SubmitAsync(new SignupRequest(b.DisplayName, b.Username, b.Password, b.EmployeeNo, b.PositionId,
            HttpContext.Connection.RemoteIpAddress?.ToString()), ct));

    public record ChangePasswordBody(string OldPassword, string NewPassword);

    /// <summary>登录后必须先改口令时用（默认口令、被管理员重置过的）。</summary>
    [HttpPost("change-password")]
    [Authorize]
    public async Task<IActionResult> ChangePassword([FromBody] ChangePasswordBody b, CancellationToken ct)
    {
        await auth.ChangePasswordAsync(me.UserId, b.OldPassword, b.NewPassword, ct);
        return Ok(await auth.ProfileAsync(me.UserId, ct));
    }

    [HttpPost("logout")]
    [Authorize]
    public async Task<IActionResult> Logout(CancellationToken ct)
    {
        await auth.LogoutAsync(me.UserId, ct);
        return NoContent();
    }

    /// <summary>当前身份与权限（C2 框架启动时拉取；C3 个人中心「我的信息」）。
    /// 与登录返回的 profile 同构，前端刷新页面后凭令牌直接恢复工作台。</summary>
    [HttpGet("me")]
    [Authorize]
    public async Task<IActionResult> Me(CancellationToken ct)
    {
        var profile = await auth.ProfileAsync(me.UserId, ct);
        if (profile is null)
            return Unauthorized(new { code = "SESSION_EXPIRED", message = "会话已失效，请重新登录" });
        return Ok(profile);
    }
}
