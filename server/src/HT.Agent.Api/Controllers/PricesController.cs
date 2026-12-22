using HT.Agent.Application.Abstractions;
using HT.Agent.Domain;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;

namespace HT.Agent.Api.Controllers;

/// <summary>价格库。权限在服务里校验：看 = 查看采购价格，导入 / 删除 = 管理价格库。
/// 在页面上查价格、点开某一条都写审计（助手查价格另有 qa.tool 记录，所以记在这里、不记在服务里，免得一次查询记两笔）。</summary>
[ApiController]
[Route("api/prices")]
[Authorize]
public class PricesController(IPriceService prices, ICurrentUser me, IAuditWriter audit) : ControllerBase
{
    [HttpGet]
    public async Task<IActionResult> Overview(CancellationToken ct)
    {
        await LogIfDeniedAsync("overview");
        return Ok(await prices.OverviewAsync(ct));
    }

    [HttpGet("search")]
    public async Task<IActionResult> Search([FromQuery] string? q, [FromQuery] Guid? table, [FromQuery] string? material, [FromQuery] string? supplier,
        [FromQuery] int take = 50, CancellationToken ct = default)
    {
        await LogIfDeniedAsync("search");
        var hits = await prices.SearchAsync(q, table, material, supplier, take, ct);
        // 记查的条件、看到几条、涉及哪几张价格表；没填条件就是翻看列表
        await LogAsync("price.search", table?.ToString(), new { q, material, supplier, rows = hits.Count, tables = hits.Select(h => h.TableName).Distinct().Take(20) });
        return Ok(hits);
    }

    [HttpGet("items/{id:long}/history")]
    public async Task<IActionResult> History(long id, CancellationToken ct)
    {
        await LogIfDeniedAsync("history");
        var points = await prices.HistoryAsync(id, ct);
        var hit = (await prices.GetAsync([id], ct)).FirstOrDefault();
        // 点开一条价格：记下是哪张表的哪个物料、哪家供应商。价格数字不写进日志，免得能看日志的人从这里看到价格
        await LogAsync("price.view", hit?.TableId.ToString(), new { itemId = id, table = hit?.TableName, name = hit?.Name, spec = hit?.Spec, supplier = hit?.Supplier });
        return Ok(points);
    }

    [HttpPost("upload")]
    [RequestSizeLimit(32 * 1024 * 1024)]
    public async Task<IActionResult> Upload([FromForm] IFormFile file, CancellationToken ct)
    {
        await using var s = file.OpenReadStream();
        return Ok(await prices.UploadAsync(s, file.FileName, ct));
    }

    [HttpPost("preview")]
    public async Task<IActionResult> Preview([FromBody] PricePreviewRequest req, CancellationToken ct) => Ok(await prices.PreviewAsync(req, ct));

    [HttpPost("commit")]
    public async Task<IActionResult> Commit([FromBody] PriceCommitRequest req, CancellationToken ct) => Ok(new { id = await prices.CommitAsync(req, ct) });

    [HttpDelete("{id:guid}")]
    public async Task<IActionResult> Delete(Guid id, CancellationToken ct)
    {
        await prices.DeleteTableAsync(id, ct);
        return NoContent();
    }

    // 价格已经读出来了，对方中途断开也要记，所以不跟着请求取消
    private Task LogAsync(string action, string? tableId, object detail)
        => audit.WriteAsync(new AuditEntry(action, AuditResult.Success, UserId: me.UserId, Username: me.Username, CompanyId: me.CompanyId,
            TargetType: "price_table", TargetId: tableId, Detail: detail, Ip: me.Ip, TerminalId: me.TerminalId), CancellationToken.None);

    /// <summary>没有价格权限的人来看：记一条越权，随后由服务拒绝。</summary>
    private Task LogIfDeniedAsync(string what)
        => prices.CanView ? Task.CompletedTask
            : audit.WriteAsync(new AuditEntry("authz.denied", AuditResult.Denied, UserId: me.UserId, Username: me.Username, CompanyId: me.CompanyId,
                TargetType: "price_table", Detail: new { permission = PermissionKeys.PriceView, via = "prices." + what }, Ip: me.Ip, TerminalId: me.TerminalId), CancellationToken.None);
}
