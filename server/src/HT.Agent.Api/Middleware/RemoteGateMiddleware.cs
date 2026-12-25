using HT.Agent.Application.Abstractions;

namespace HT.Agent.Api.Middleware;

/// <summary>
/// 桌面客户端的通道把关。经云服务器中转进来的请求，来源地址就是那把钥匙在通道里的地址（中转保证了每把钥匙只能用自己的地址；
/// 前面的 nginx 把它写在 X-Real-IP 里）。按这个地址拦两种：
/// 门铃钥匙（编在客户端里、人人相同）只能碰「登录换钥匙」这一个入口；没发出去的、已经收回的钥匙什么都碰不了。
/// 不是从通道来的请求（公司内网）地址对不上任何一把钥匙，不受影响。
/// </summary>
public class RemoteGateMiddleware(RequestDelegate next)
{
    public const string EnrollPath = "/api/remote/enroll";

    public async Task InvokeAsync(HttpContext ctx, IRemoteKeyService keys)
    {
        var ip = ctx.Request.Headers["X-Real-IP"].FirstOrDefault();
        if (!string.IsNullOrEmpty(ip))
        {
            var gate = await keys.GateAsync(ctx.RequestAborted);
            if (gate.Doors.Contains(ip))
            {
                var enroll = HttpMethods.IsPost(ctx.Request.Method)
                    && string.Equals(ctx.Request.Path.Value?.TrimEnd('/'), EnrollPath, StringComparison.OrdinalIgnoreCase);
                if (!enroll)
                {
                    ctx.Response.StatusCode = StatusCodes.Status403Forbidden;
                    await ctx.Response.WriteAsJsonAsync(new { code = "DOORBELL_ONLY", message = "请先在 RTQEN 客户端里登录" });
                    return;
                }
            }
            else if (gate.Blocked.Contains(ip))
            {
                // 客户端看到这个头，就知道是自己的钥匙被收回了，会把钥匙删掉、回到登录页
                ctx.Response.Headers["X-Rtqen-Key"] = "revoked";
                ctx.Response.StatusCode = StatusCodes.Status403Forbidden;
                await ctx.Response.WriteAsJsonAsync(new { code = "REMOTE_KEY_REVOKED", message = "这台电脑的使用资格已经被收回了，请联系管理员" });
                return;
            }
        }
        await next(ctx);
    }
}
