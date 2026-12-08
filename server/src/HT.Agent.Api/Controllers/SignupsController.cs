using HT.Agent.Api.Security;
using HT.Agent.Application.Abstractions;
using HT.Agent.Domain;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;

namespace HT.Agent.Api.Controllers;

/// <summary>注册审批：部门主管审本部门（含下级）非管理岗的，系统管理员审管理岗和没主管可找的。
/// 不挂固定权限：归不归你审由组织架构定（服务里过滤，越界的拒绝并留痕）。</summary>
[ApiController]
[Route("api/signups")]
[Authorize]
public class SignupsController(ISignupService signups) : ControllerBase
{
    [HttpGet]
    public async Task<IActionResult> Pending([FromQuery] bool all, CancellationToken ct) => Ok(await signups.PendingAsync(all, ct));

    public record ApproveBody(bool SetHead);
    [HttpPost("{id:guid}/approve")]
    public async Task<IActionResult> Approve(Guid id, [FromBody] ApproveBody b, CancellationToken ct)
    {
        await signups.ApproveAsync(id, b.SetHead, ct);
        return NoContent();
    }

    public record RejectBody(string Reason);
    [HttpPost("{id:guid}/reject")]
    public async Task<IActionResult> Reject(Guid id, [FromBody] RejectBody b, CancellationToken ct)
    {
        await signups.RejectAsync(id, b.Reason, ct);
        return NoContent();
    }
}

/// <summary>职位表（系统管理员维护）：员工注册时从这里选。</summary>
[ApiController]
[Route("api/positions")]
[Authorize]
[RequirePermission(PermissionKeys.UserManage)]
public class PositionsController(IPositionService positions) : ControllerBase
{
    [HttpGet]
    public async Task<IActionResult> List(CancellationToken ct) => Ok(await positions.ListAsync(ct));

    [HttpPost]
    public async Task<IActionResult> Create([FromBody] PositionEdit b, CancellationToken ct) => Ok(await positions.SaveAsync(null, b, ct));

    [HttpPut("{id:guid}")]
    public async Task<IActionResult> Update(Guid id, [FromBody] PositionEdit b, CancellationToken ct) => Ok(await positions.SaveAsync(id, b, ct));

    [HttpDelete("{id:guid}")]
    public async Task<IActionResult> Delete(Guid id, CancellationToken ct)
    {
        await positions.DeleteAsync(id, ct);
        return NoContent();
    }
}
