using HT.Agent.Infrastructure.Services;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;

namespace HT.Agent.Infrastructure.Workers;

/// <summary>每天找一轮商机线索（见 LeadService）。每半小时看一眼到没到点：找成了的 20 小时后再找，没找成的 2 小时后再试，都由 LeadService 自己把着。
/// 程序自己出了错（比如存不进文件）就歇 2 小时再来，不会一直连着去搜。</summary>
public class LeadWorker(LeadService leads, ILogger<LeadWorker> logger) : BackgroundService
{
    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        try { await Task.Delay(TimeSpan.FromMinutes(6), stoppingToken); }
        catch (OperationCanceledException) { return; }
        while (!stoppingToken.IsCancellationRequested)
        {
            var wait = TimeSpan.FromMinutes(30);
            try { await leads.RefreshIfDueAsync(stoppingToken); }
            catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested) { }
            catch (Exception ex)
            {
                logger.LogError(ex, "商机线索：找线索出错");
                wait = TimeSpan.FromHours(2);
            }
            try { await Task.Delay(wait, stoppingToken); }
            catch (OperationCanceledException) { return; }
        }
    }
}
