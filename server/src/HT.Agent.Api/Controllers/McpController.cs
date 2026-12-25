using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using HT.Agent.Infrastructure.Clients;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;

namespace HT.Agent.Api.Controllers;

/// <summary>后端自带的 MCP 服务（钉钉通讯录、ERP 物料价格）：POST /mcp/{名字}，JSON-RPC 的 initialize、tools/list、tools/call。
/// 不走登录：只认进程里随机生成的口令（X-MCP-Token），只有助手自己的 MCP 客户端拿得到，别人连上来一律 401。</summary>
[ApiController]
[Route("mcp")]
[AllowAnonymous]
public class McpController(ConnectorMcpServer server, ConnectorMcpSecret secret) : ControllerBase
{
    [HttpPost("{name}")]
    public async Task<IActionResult> Rpc(string name, [FromBody] JsonElement body, CancellationToken ct)
    {
        if (!secret.Matches(Request.Headers["X-MCP-Token"].ToString())) return Unauthorized();
        if (!ConnectorMcpServer.Servers.Contains(name)) return NotFound();
        if (body.ValueKind != JsonValueKind.Object || JsonObject.Create(body) is not { } message) return BadRequest();
        var reply = await server.HandleAsync(name, message, ct);
        if (reply is null) return Accepted();
        return Content(reply.ToJsonString(), "application/json", Encoding.UTF8);
    }
}
