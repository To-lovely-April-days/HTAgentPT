using System.Security.Cryptography;
using System.Text;
using HT.Agent.Api.Security;
using HT.Agent.Application.Abstractions;
using HT.Agent.Domain;
using HT.Agent.Infrastructure.Auth;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.Extensions.Options;

namespace HT.Agent.Api.Controllers;

/// <summary>
/// 桌面客户端（在外面用）：登录换钥匙。客户端里带着一把人人相同的门铃钥匙，只够得着这一个入口；
/// 账号口令对了，就发一把只属于这个人这台电脑的钥匙，客户端换上它再进系统。
/// </summary>
[ApiController]
[Route("api/remote")]
public class RemoteController(IAuthService auth, IRemoteKeyService keys, LoginThrottle throttle,
    IRuntimeConfig config, ICurrentUser me, IOptions<JwtOptions> jwt) : ControllerBase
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

    // ── 在公司里直连内网 ──────────────────────────────
    // 客户端在外面走中转（慢）；人在公司时同步资料夹可以直接连内网的这台服务器。难处是客户端怎么知道内网里那个地址上的
    // 真是公司服务器（在外面的网络里，可能恰好有别的电脑用着同一个内网地址），不能把登录状态交给认错的机器。办法是对暗号：
    // 客户端登录后经中转来问（中转这条路是加密的、认得准的），拿到内网地址和一个只属于这个账号的暗号；
    // 再去连内网地址，出一道题（一串随机数），对方用暗号算出答案才算数。暗号本身不在内网上传。

    /// <summary>这个账号的暗号：由服务器自己的密钥和账号编号算出来，不用存。</summary>
    private byte[] LanKey(Guid userId)
        => HMACSHA256.HashData(Encoding.UTF8.GetBytes(jwt.Value.SigningKey), Encoding.UTF8.GetBytes("rtqen-lan:" + userId.ToString("D")));

    /// <summary>登录后问：内网地址是什么、我的暗号是什么。没填内网地址时 urls 是空的，客户端就一直走中转。</summary>
    [HttpGet("lan")]
    [Authorize]
    public async Task<IActionResult> Lan(CancellationToken ct)
    {
        var url = (await config.GetStringAsync(ConfigKeys.RemoteLanUrl, "", ct)).Trim();
        return Ok(new
        {
            urls = url.Length == 0 ? Array.Empty<string>() : new[] { url },
            uid = me.UserId.ToString("D"),
            key = Convert.ToHexString(LanKey(me.UserId)).ToLowerInvariant()
        });
    }

    /// <summary>
    /// 登录后问：客户端最新是哪一版、去哪拿新版（管理员在后台填的）。网页开在更旧的客户端里时，据此出一条提醒。
    /// 提醒做在网页里、不做在客户端里：已经发出去的旧客户端不用换也能看到。后台没填就是空的，不提醒。
    /// </summary>
    [HttpGet("client")]
    [Authorize]
    public async Task<IActionResult> ClientVersion(CancellationToken ct)
    {
        var version = (await config.GetStringAsync(ConfigKeys.RemoteClientVersion, "", ct)).Trim();
        var note = (await config.GetStringAsync(ConfigKeys.RemoteClientNote, "", ct)).Trim();
        return Ok(new { version, note });
    }

    public record LanProofBody(string? Uid, string? Nonce);

    /// <summary>
    /// 答题：证明自己是公司服务器。不用登录（客户端要先确认是真服务器，才肯把登录状态交出来）。
    /// 只答从内网直接来的；经中转进来的一律不答。不然有人可以在外面的网络里冒充公司服务器的内网地址，
    /// 把收到的题经自己的通道转给真服务器来答，再把答案转回去。
    /// </summary>
    [HttpPost("lan-proof")]
    [AllowAnonymous]
    public async Task<IActionResult> LanProof([FromBody] LanProofBody body, CancellationToken ct)
    {
        var ip = Request.Headers["X-Real-IP"].FirstOrDefault();
        var gate = await keys.GateAsync(ct);
        // 没导入过钥匙的节点不答：没有钥匙就没有客户端，用不着答题；而且它不知道通道是哪个网段，分不清请求是不是经中转来的。
        // （总部节点和公司节点用同一个密钥、算出的暗号一样，可它没有钥匙表，不能让它替人答。）
        if (string.IsNullOrEmpty(ip) || gate.Nets is null || gate.Nets.Count == 0 || gate.FromTunnel(ip))
            return StatusCode(StatusCodes.Status403Forbidden, new { code = "NOT_ON_LAN", message = "只答从公司内网直接来的" });
        var nonce = body.Nonce ?? "";
        if (!Guid.TryParse(body.Uid, out var uid) || nonce.Length < 32 || nonce.Length > 128 || !nonce.All(Uri.IsHexDigit))
            return BadRequest(new { code = "BAD_REQUEST", message = "题目不对" });
        var proof = HMACSHA256.HashData(LanKey(uid), Encoding.UTF8.GetBytes(nonce));
        return Ok(new { proof = Convert.ToHexString(proof).ToLowerInvariant() });
    }
}

/// <summary>后台「备份与远程接入」里管客户端钥匙：看还剩几把、发给了谁、导入、收回。</summary>
[ApiController]
[Route("api/ops/remote-keys")]
[Authorize]
[RequirePermission(PermissionKeys.SystemConfig)]
public class RemoteKeysController(IRemoteKeyService keys, IRuntimeConfig config, ICurrentUser me, IAuditWriter audit) : ControllerBase
{
    /// <summary>公司服务器在内网的地址（客户端在公司里直连用）。</summary>
    [HttpGet("lan")]
    public async Task<IActionResult> GetLan(CancellationToken ct)
        => Ok(new { url = (await config.GetStringAsync(ConfigKeys.RemoteLanUrl, "", ct)).Trim() });

    public record LanBody(string? Url);

    /// <summary>填内网地址：只收 http://主机:端口 这个样子（不带后面的路径）；空的就是不直连。</summary>
    [HttpPut("lan")]
    public async Task<IActionResult> SetLan([FromBody] LanBody body, CancellationToken ct)
    {
        var url = (body.Url ?? "").Trim().TrimEnd('/');
        if (url.Length > 0)
        {
            if (url.Length > 200 || !Uri.TryCreate(url, UriKind.Absolute, out var u) || u.Scheme != Uri.UriSchemeHttp
                || u.AbsolutePath != "/" || u.Query.Length > 0 || u.UserInfo.Length > 0 || u.IsLoopback)
                return BadRequest(new { code = "BAD_LAN_URL", message = "地址要写成 http://192.168.1.20:8080 这个样子：http 开头，后面是内网地址和端口，不带别的" });
            url = u.GetLeftPart(UriPartial.Authority);
        }
        await config.SetAsync(ConfigKeys.RemoteLanUrl, url, me.UserId, ct);
        await audit.WriteAsync(new AuditEntry("remote.lan_url", AuditResult.Success, UserId: me.UserId, Username: me.Username,
            CompanyId: me.CompanyId, Detail: new { url }, Ip: me.Ip, TerminalId: me.TerminalId), ct);
        return Ok(new { url });
    }

    public record ClientBody(string? Version, string? Note);

    /// <summary>
    /// 填客户端最新的版本号和「去哪拿新版」那句话（读是 GET /api/remote/client，登录了都能读）。
    /// 版本号只收 2026.12.28 这个样子：两到四段数字，用点隔开；空的就是不提醒。
    /// </summary>
    [HttpPut("client")]
    public async Task<IActionResult> SetClient([FromBody] ClientBody body, CancellationToken ct)
    {
        var version = (body.Version ?? "").Trim();
        var note = (body.Note ?? "").Trim();
        if (version.Length > 0)
        {
            var parts = version.Split('.');
            var ok = parts.Length >= 2 && parts.Length <= 4
                && parts.All(p => p.Length >= 1 && p.Length <= 4 && p.All(c => c >= '0' && c <= '9'));
            if (!ok)
                return BadRequest(new { code = "BAD_CLIENT_VERSION", message = "版本号要写成 2026.12.28 这个样子（客户端「关于」里显示的那个）" });
        }
        if (note.Length > 200)
            return BadRequest(new { code = "BAD_CLIENT_NOTE", message = "「去哪拿新版」那句话写短一点，200 个字以内" });
        await config.SetAsync(ConfigKeys.RemoteClientVersion, version, me.UserId, ct);
        await config.SetAsync(ConfigKeys.RemoteClientNote, note, me.UserId, ct);
        await audit.WriteAsync(new AuditEntry("remote.client_version", AuditResult.Success, UserId: me.UserId, Username: me.Username,
            CompanyId: me.CompanyId, Detail: new { version, note }, Ip: me.Ip, TerminalId: me.TerminalId), ct);
        return Ok(new { version, note });
    }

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
