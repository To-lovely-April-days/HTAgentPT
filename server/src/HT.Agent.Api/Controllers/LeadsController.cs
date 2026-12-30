using HT.Agent.Application.Abstractions;
using HT.Agent.Application.Logic;
using HT.Agent.Domain;
using HT.Agent.Infrastructure.Services;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;

namespace HT.Agent.Api.Controllers;

/// <summary>「商机线索」页：每天用联网搜索找到的招标、采购、采购意向、环评公告（LeadService），销售在这里看、点开原文。
/// 内部员工都能看；改关键词、手动找一轮要有「系统设置」的权限。</summary>
[ApiController]
[Route("api/leads")]
[Authorize]
public class LeadsController(LeadService leads, ICurrentUser me, IRuntimeConfig config, ILogger<LeadsController> logger) : ControllerBase
{
    private bool CanView => me.Permissions.Contains(PermissionKeys.QaInternal);
    private bool CanManage => me.Permissions.Contains(PermissionKeys.SystemConfig);

    private static readonly Dictionary<string, string> EngineNames = new() { ["bing"] = "必应", ["baidu"] = "百度", ["sogou"] = "搜狗", ["360search"] = "360" };

    private static string When(DateTimeOffset t) => t.ToOffset(TimeSpan.FromHours(8)).ToString("M 月 d 日 HH:mm");

    [HttpGet]
    public async Task<IActionResult> Get(CancellationToken ct)
    {
        if (!CanView) return StatusCode(StatusCodes.Status403Forbidden, new { code = "FORBIDDEN", message = "你的账号看不了商机线索。" });
        var enabled = await leads.EnabledAsync(ct);
        var st = await leads.StatusAsync(ct);
        var rows = await leads.LeadsAsync(ct);
        // 页面顶上那句说明：什么时候找的、有没有没找成、哪些搜索引擎没回应
        var notes = new List<string>();
        if (!enabled) notes.Add("商机线索在后台关着，不会自动去找。");
        else if (st.LastTry is null) notes.Add("还没有找过。服务启动几分钟后会自动找第一轮，要几分钟。");
        else if (st.Error is not null)
            notes.Add($"上一次（{When(st.LastTry.Value)}）没找成：{st.Error}。" + (rows.Count > 0 ? "下面是之前找到的。" : ""));
        else notes.Add($"上次找是 {When(st.LastTry.Value)}，新找到 {st.Added} 条。每天自动找一轮。");
        if (st.EnginesDown.Count > 0)
            notes.Add("这几个搜索引擎上次没回应：" + string.Join("、", st.EnginesDown.Select(e => EngineNames.GetValueOrDefault(e, e))) + "，所以能搜到的会少一些。");
        return Ok(new
        {
            enabled,
            canManage = CanManage,
            running = leads.Running,
            keywords = await leads.KeywordsAsync(ct),
            note = string.Join("", notes),
            // 页面自己排版用的：上次去找的时间、上次找成的时间、没找成的原因、上一轮新找到几条、没回应的搜索引擎（中文名）
            lastTry = st.LastTry,
            lastOk = st.LastOk,
            error = st.Error,
            added = st.Added,
            // 上一轮因为公告日期太早没收、或者从已有的里清掉的条数
            dropped = st.Dropped,
            // 公告日期超过这么多天的不收（页面上照这个数说）
            maxAgeDays = LeadRules.MaxAgeDays,
            enginesDown = st.EnginesDown.Select(e => EngineNames.GetValueOrDefault(e, e)).ToList(),
            counts = LeadRules.Types.ToDictionary(t => t, t => rows.Count(r => r.Type == t)),
            leads = rows,
        });
    }

    /// <summary>现在找一轮（要几分钟，在后台跑，页面过一会儿再取）。正在找、或者半小时内找过，就不找并说明原因。</summary>
    [HttpPost("refresh")]
    public async Task<IActionResult> Refresh(CancellationToken ct)
    {
        if (!CanManage) return StatusCode(StatusCodes.Status403Forbidden, new { code = "FORBIDDEN", message = "手动找一轮要有系统设置的权限。" });
        if (await leads.WhyNotNowAsync(ct) is { } why) return Ok(new { started = false, message = why });
        // 请求先回去，找线索在后台接着跑（LeadService 是全站一份的，不跟着这个请求结束）
        _ = Task.Run(async () =>
        {
            try { await leads.RefreshNowAsync(CancellationToken.None); }
            catch (Exception ex) { logger.LogError(ex, "商机线索：手动找一轮出错"); }
        }, CancellationToken.None);
        return Ok(new { started = true, message = "开始找了，要几分钟，过一会儿这一页会自己更新。" });
    }

    public record KeywordsBody(string? Keywords);

    /// <summary>改关键词（逗号、顿号、换行隔开，最多 12 个，每个 2 到 20 个字）。空着就恢复默认的那几个。下一轮开始用。</summary>
    [HttpPut("keywords")]
    public async Task<IActionResult> SetKeywords([FromBody] KeywordsBody body, CancellationToken ct)
    {
        if (!CanManage) return StatusCode(StatusCodes.Status403Forbidden, new { code = "FORBIDDEN", message = "改关键词要有系统设置的权限。" });
        var raw = (body.Keywords ?? "").Trim();
        var list = LeadRules.Keywords(raw);
        await config.SetAsync(ConfigKeys.LeadsKeywords, raw.Length == 0 ? "" : string.Join(",", list), me.UserId, ct);
        return Ok(new { keywords = list });
    }
}
