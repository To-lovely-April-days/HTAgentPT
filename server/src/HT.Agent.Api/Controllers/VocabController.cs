using HT.Agent.Api.Security;
using HT.Agent.Application.Abstractions;
using HT.Agent.Application.Logic;
using HT.Agent.Domain;
using HT.Agent.Infrastructure.Services;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;

namespace HT.Agent.Api.Controllers;

[ApiController]
[Route("api/vocab")]
[Authorize]
public class VocabController(IVocabService vocab, ICurrentUser me, IAuditWriter audit) : ControllerBase
{
    /// <summary>读词表限员工侧权限——客户名称词表就是全公司客户名册（含别名），
    /// 外部客户角色（仅 qa.public + customer.self）不得枚举（3.4）；整份客户名单只给后台（维护词表、管理资料），
    /// 其余员工用 customer_name/match 核对自己填的那一个。维护动作另要求 meta.manage。</summary>
    [HttpGet("{key}")]
    public async Task<IActionResult> List(string key, CancellationToken ct)
    {
        if (!EmployeeFacing)
        {
            await audit.WriteAsync(new AuditEntry("authz.denied", AuditResult.Denied,
                UserId: me.UserId, Username: me.Username, CompanyId: me.CompanyId,
                Detail: new { path = $"/api/vocab/{key}" }, Ip: me.Ip, TerminalId: me.TerminalId), ct);
            return StatusCode(403, new { code = "FORBIDDEN", message = "你的角色不能读取词表。本次请求已被记录。" });
        }
        if (key == VocabKeys.CustomerName && !me.Permissions.Contains(PermissionKeys.CorpusManage) && !me.Permissions.Contains(PermissionKeys.MetaManage))
            return StatusCode(403, new { code = "FORBIDDEN", message = "客户名单只在管理后台里看。" });
        return Ok(await vocab.ListAsync(key, ct));
    }

    private bool EmployeeFacing => me.Permissions.Contains(PermissionKeys.QaInternal) ||
                                   me.Permissions.Contains(PermissionKeys.CorpusManage) ||
                                   me.Permissions.Contains(PermissionKeys.MetaManage) ||
                                   me.Permissions.Contains(PermissionKeys.ProjectSearch);

    public record MatchBody(string? Name);

    /// <summary>上传资料时核对客户名称：名单里有没有这个名字，没有的话最多提示 3 个相近的。用 POST 是不让客户名留在访问日志的地址里。</summary>
    [HttpPost("customer_name/match")]
    public async Task<IActionResult> MatchCustomer([FromBody] MatchBody body, CancellationToken ct)
        => EmployeeFacing || me.Permissions.Contains(PermissionKeys.CorpusUpload)
            ? Ok(CustomerNameMatch.Of(body.Name, (await vocab.ListAsync(VocabKeys.CustomerName, ct)).Where(v => v.IsActive).Select(v => (v.Value, v.Aliases))))
            : StatusCode(403, new { code = "FORBIDDEN", message = "你的角色不能核对客户名称。" });

    public record AddBody(string Value, string? Aliases);

    [HttpPost("{key}")]
    [RequirePermission(PermissionKeys.MetaManage)]
    public async Task<IActionResult> Add(string key, [FromBody] AddBody body, CancellationToken ct)
        => Ok(new { id = await vocab.AddAsync(key, body.Value, body.Aliases, ct) });

    public record AliasBody(string? Aliases);

    [HttpPut("items/{id:guid}")]
    [RequirePermission(PermissionKeys.MetaManage)]
    public async Task<IActionResult> UpdateAliases(Guid id, [FromBody] AliasBody body, CancellationToken ct)
    {
        await vocab.UpdateAliasesAsync(id, body.Aliases, ct);
        return NoContent();
    }

    [HttpDelete("items/{id:guid}")]
    [RequirePermission(PermissionKeys.MetaManage)]
    public async Task<IActionResult> Disable(Guid id, CancellationToken ct)
    {
        await vocab.DisableAsync(id, ct);
        return NoContent();
    }
}
