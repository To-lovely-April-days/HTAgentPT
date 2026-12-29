using HT.Agent.Infrastructure.Services;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;

namespace HT.Agent.Infrastructure.Workers;

/// <summary>每天去化工学报、化工进展的官网取一次新论文（见 CnJournalService）。
/// 每半小时看一眼到没到点：取成了的 20 小时后再取，没取成的 2 小时后再试，都由 CnJournalService 自己把着。
/// 程序自己出了错（比如存不进文件）就歇 2 小时再来，不会一直连着去敲官网。</summary>
public class CnJournalWorker(CnJournalService journals, ILogger<CnJournalWorker> logger) : BackgroundService
{
    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        try { await Task.Delay(TimeSpan.FromMinutes(3), stoppingToken); }
        catch (OperationCanceledException) { return; }
        while (!stoppingToken.IsCancellationRequested)
        {
            var wait = TimeSpan.FromMinutes(30);
            try { await journals.RefreshIfDueAsync(stoppingToken); }
            catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested) { }
            catch (Exception ex)
            {
                logger.LogError(ex, "中文期刊：取新论文出错");
                wait = TimeSpan.FromHours(2);
            }
            try { await Task.Delay(wait, stoppingToken); }
            catch (OperationCanceledException) { return; }
        }
    }
}
