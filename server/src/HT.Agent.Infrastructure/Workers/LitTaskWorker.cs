using System.Text;
using System.Text.Json;
using HT.Agent.Application.Abstractions;
using HT.Agent.Application.Logic;
using HT.Agent.Domain;
using HT.Agent.Domain.Entities;
using HT.Agent.Infrastructure.Clients;
using HT.Agent.Infrastructure.Persistence;
using HT.Agent.Infrastructure.Services;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;

namespace HT.Agent.Infrastructure.Workers;

/// <summary>文献任务：一次跑一个（和在线问答共用模型，不抢），五段：检索 → 筛选 → 下全文 → 读全文 → 整理。
/// 「文献沙箱」：只连论文库（OpenAlex）、专利库（欧洲专利局）和论文库给的开放全文网址（内网地址一律不连）；
/// 下载的 PDF 交给没网、只读的代码沙箱解析，不进公司资料库。发出去的关键词先去掉客户名、项目编号、金额。
/// 每一步都存进度（界面每几秒取一次）；到了时间上限或用户点了「停下」，就用已经读到的整理。
/// 做完往发起的那条对话里加一条回答：结论、对比表（每篇一行，标读了全文还是只读了摘要）、Excel 对比表和 Word 报告。</summary>
public class LitTaskWorker(
    IServiceScopeFactory scopeFactory,
    IToolChatClient model,
    LiteratureClient literature,
    SandboxClient sandbox,
    IHttpClientFactory http,
    ILogger<LitTaskWorker> logger) : BackgroundService
{
    private static readonly TimeSpan PollInterval = TimeSpan.FromSeconds(5);
    private const int MaxPdfBytes = 25 * 1024 * 1024;
    private const int ReadChars = 24000;

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        // 重启前没跑完的：进度还在，但模型和下载都断了，记成没做成（可以重新开一个）
        try
        {
            await using var scope = scopeFactory.CreateAsyncScope();
            var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();
            await db.LitTasks.Where(t => t.Status == LitTaskStatus.Running || t.Status == LitTaskStatus.Stopping)
                .ExecuteUpdateAsync(u => u.SetProperty(t => t.Status, LitTaskStatus.Failed)
                    .SetProperty(t => t.Error, "服务重启时中断了，可以重新开一个")
                    .SetProperty(t => t.FinishedAt, DateTimeOffset.UtcNow), stoppingToken);
        }
        catch (Exception ex) when (ex is not OperationCanceledException) { logger.LogWarning(ex, "文献任务：启动时清理中断的任务失败"); }

        while (!stoppingToken.IsCancellationRequested)
        {
            try
            {
                Guid? next;
                await using (var scope = scopeFactory.CreateAsyncScope())
                {
                    var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();
                    next = await db.LitTasks.Where(t => t.Status == LitTaskStatus.Queued).OrderBy(t => t.CreatedAt)
                        .Select(t => (Guid?)t.Id).FirstOrDefaultAsync(stoppingToken);
                }
                if (next is { } id) await RunAsync(id, stoppingToken);
                else await Task.Delay(PollInterval, stoppingToken);
            }
            catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested) { }
            catch (Exception ex)
            {
                logger.LogError(ex, "文献任务工作器循环异常");
                await Task.Delay(PollInterval, stoppingToken);
            }
        }
    }

    private async Task RunAsync(Guid id, CancellationToken stop)
    {
        await using var scope = scopeFactory.CreateAsyncScope();
        var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();
        var config = scope.ServiceProvider.GetRequiredService<IRuntimeConfig>();
        var storage = scope.ServiceProvider.GetRequiredService<IFileStorage>();
        var task = await db.LitTasks.FirstOrDefaultAsync(t => t.Id == id, stop);
        if (task is null || task.Status != LitTaskStatus.Queued) return;

        var spec = (JsonSerializer.Deserialize<LitPlan.Spec>(task.Spec, LitPlan.Json) ?? new LitPlan.Spec()).Clamp();
        var p = new LitPlan.Progress();
        task.Status = LitTaskStatus.Running;
        task.StartedAt = DateTimeOffset.UtcNow;
        task.Progress = JsonSerializer.Serialize(p, LitPlan.Json);
        await db.SaveChangesAsync(stop);
        var deadline = task.StartedAt.Value.AddMinutes(spec.Minutes);

        async Task SaveAsync()
        {
            task.Progress = JsonSerializer.Serialize(p, LitPlan.Json);
            await db.SaveChangesAsync(stop);
        }
        // 用户点了「停下」或到了时间上限：后面几段跳过，用已经读到的整理
        async Task<bool> EnoughAsync()
        {
            if (DateTimeOffset.UtcNow >= deadline) return true;
            var st = await db.LitTasks.AsNoTracking().Where(t => t.Id == id).Select(t => t.Status).FirstAsync(stop);
            return st == LitTaskStatus.Stopping;
        }

        try
        {
            // ① 检索
            await SearchAsync(db, config, task, spec, p, stop);
            await SaveAsync();

            // ② 筛选
            if (!await EnoughAsync())
            {
                p.Stage = "screen";
                await SaveAsync();
                await ScreenAsync(spec, p, stop);
                await SaveAsync();
            }
            else foreach (var it in p.Items) it.Relevant = true;

            // ③ 下全文、④ 读全文
            var pdfs = new Dictionary<int, byte[]>();
            var relevant = p.Items.Where(i => i.Relevant).ToList();
            var wanted = relevant.Where(i => i.Kind == "论文" && i.FullUrl is not null).Take(spec.MaxFull).ToList();
            p.FullWanted = wanted.Count;
            if (wanted.Count > 0 && !await EnoughAsync())
            {
                p.Stage = "download";
                await SaveAsync();
                foreach (var it in wanted)
                {
                    if (await EnoughAsync()) break;
                    var (pdf, why) = await DownloadAsync(it.FullUrl!, stop);
                    if (pdf is null) { p.Add($"[{it.N}] 没下到全文，只读摘要", why); await SaveAsync(); continue; }
                    pdfs[it.N] = pdf;
                    p.Downloaded++;
                    p.Bytes += pdf.Length;
                    p.Add($"下载 [{it.N}] {LitPlan.Clip(it.Title, 40)}", $"{pdf.Length / 1024} KB");
                    await SaveAsync();
                }
            }

            var sandboxUrl = await config.GetStringAsync(ConfigKeys.SandboxUrl, "http://sandbox:8000", stop);
            p.Stage = "read";
            await SaveAsync();
            foreach (var it in relevant.Where(i => pdfs.ContainsKey(i.N)))
            {
                if (await EnoughAsync()) break;
                var (text, pages) = await PdfTextAsync(sandboxUrl, pdfs[it.N], p, stop);
                if (text.Length < 200) { p.Add($"[{it.N}] 全文读不出字（可能是扫描件），只读摘要"); await SaveAsync(); continue; }
                it.Pages = pages;
                p.Add($"正在读 [{it.N}] {LitPlan.Clip(it.Title, 40)}", pages > 0 ? $"{pages} 页" : null);
                await SaveAsync();
                var source = $"{it.Title}\n{LitPlan.Clip(text, ReadChars)}";
                var raw = await AskAsync(LitPlan.ExtractPrompt(spec), source, 1200, stop);
                (it.Rows, it.Note) = LitPlan.ParseExtract(raw, spec.Fields, source);
                it.Full = true;
                it.Read = true;
                p.Read++;
                p.Add($"读完 [{it.N}] {LitPlan.Clip(it.Title, 40)} · 全文", it.Rows.Count > 0 ? LitPlan.RowBrief(it.Rows[0], spec.Fields) : it.Note);
                await SaveAsync();
            }
            // 相关但没读全文的：从摘要里摘（标「只读了摘要」）
            foreach (var it in relevant.Where(i => !i.Read))
            {
                if (DateTimeOffset.UtcNow >= deadline.AddMinutes(5)) break;
                if (it.Abstract.Length < 40) continue;
                var source = $"{it.Title}\n{it.Abstract}";
                var raw = await AskAsync(LitPlan.ExtractPrompt(spec), source, 600, stop);
                (it.Rows, it.Note) = LitPlan.ParseExtract(raw, spec.Fields, source);
                it.Read = true;
                if (it.Rows.Count > 0) p.Add($"[{it.N}] 只读了摘要", LitPlan.RowBrief(it.Rows[0], spec.Fields));
                await SaveAsync();
            }

            // ⑤ 整理
            p.Stage = "organize";
            p.Add("整理对比表和报告");
            await SaveAsync();
            await FinishAsync(db, config, storage, task, spec, p, sandboxUrl, stop);
        }
        catch (OperationCanceledException) when (stop.IsCancellationRequested) { throw; }
        catch (Exception ex)
        {
            logger.LogError(ex, "文献任务 {Id} 出错", id);
            task.Status = LitTaskStatus.Failed;
            task.Error = LitPlan.Clip(ex.Message, 300);
            task.FinishedAt = DateTimeOffset.UtcNow;
            try { await SaveAsync(); } catch (Exception e2) when (e2 is not OperationCanceledException) { logger.LogWarning(e2, "文献任务：记失败没存上"); }
        }
    }

    // ── ① 检索 ───────────────────────────────────────────
    private async Task SearchAsync(AppDbContext db, IRuntimeConfig config, LitTask task, LitPlan.Spec spec, LitPlan.Progress p, CancellationToken ct)
    {
        // 发到外网的关键词先去掉客户名、项目编号、金额
        var names = await db.VocabTerms.AsNoTracking().Where(v => v.VocabKey == VocabKeys.CustomerName).Select(v => v.Value).ToListAsync(ct);
        names.AddRange(await db.Projects.AsNoTracking().Where(x => x.CompanyId == task.CompanyId).Select(x => x.CustomerName).Distinct().Take(2000).ToListAsync(ct));
        var nos = await db.Projects.AsNoTracking().Where(x => x.CompanyId == task.CompanyId).Select(x => x.ProjectNo).Take(5000).ToListAsync(ct);
        var pattern = await config.GetStringAsync(ConfigKeys.IntentProjectNoPattern, "", ct);
        var mailto = await config.GetStringAsync(ConfigKeys.OpenAlexMailto, "", ct);
        var key = (await config.GetStringAsync(ConfigKeys.EpoKey, "", ct)).Trim();
        var secret = (await config.GetStringAsync(ConfigKeys.EpoSecret, "", ct)).Trim();
        if (spec.Patents && (key.Length == 0 || secret.Length == 0)) p.Notes.Add("专利检索还没配置欧洲专利局密钥，这次只查了论文");

        var seen = new HashSet<string>();
        var perKeyword = Math.Clamp(spec.MaxPapers / Math.Max(1, spec.Keywords.Count) + 6, 10, 25);
        foreach (var kw in spec.Keywords)
        {
            if (p.Items.Count >= spec.MaxPapers) break;
            var (q, _) = Redactor.Redact(kw, names.Distinct(), nos, pattern);
            var got = new List<LiteratureClient.Item>();
            if (spec.Papers)
                try { got.AddRange(await literature.PapersAsync(q, perKeyword, mailto, ct)); }
                catch (Exception ex) when (ex is HttpRequestException or TaskCanceledException or JsonException) { p.Add($"论文库没连上（{LitPlan.Clip(q, 30)}）"); }
            if (spec.Patents && key.Length > 0 && secret.Length > 0)
                try { got.AddRange(await literature.PatentsAsync(q, 8, key, secret, ct)); }
                catch (Exception ex) when (ex is HttpRequestException or TaskCanceledException or JsonException or InvalidOperationException) { p.Add($"专利库没查成（{LitPlan.Clip(q, 30)}）"); }
            var added = 0;
            foreach (var g in got)
            {
                if (p.Items.Count >= spec.MaxPapers) break;
                if (!seen.Add(LitPlan.TitleKey(g.Title))) continue;
                p.Items.Add(new LitPlan.Item
                {
                    N = p.Items.Count + 1, Kind = g.Kind, Title = LitPlan.Clip(g.Title, 200), Meta = LitPlan.Clip(g.Meta, 120), Year = LitPlan.YearOf(g.Meta),
                    Abstract = LitPlan.Clip(g.Abstract, 1200), Url = g.Url, FullUrl = g.FullText,
                });
                added++;
            }
            p.Found = p.Items.Count;
            p.Add($"检索「{LitPlan.Clip(q, 40)}」", $"新增 {added} 篇，共 {p.Found} 篇");
        }
    }

    // ── ② 筛选 ───────────────────────────────────────────
    private async Task ScreenAsync(LitPlan.Spec spec, LitPlan.Progress p, CancellationToken ct)
    {
        foreach (var batch in p.Items.Chunk(15))
        {
            var map = LitPlan.ParseScreen(await AskAsync(LitPlan.ScreenPrompt(spec), LitPlan.ScreenInput(batch), 1200, ct));
            foreach (var it in batch)
            {
                // 判断不了的（模型没回、漏了这篇）先当相关，读的时候再看
                if (map.TryGetValue(it.N, out var r)) { it.Relevant = r.Relevant; it.Why = r.Why; }
                else it.Relevant = map.Count == 0;
            }
        }
        // 相关的最多留 25 篇（按检索顺序，越靠前越相关）
        foreach (var it in p.Items.Where(i => i.Relevant).Skip(25)) it.Relevant = false;
        p.Relevant = p.Items.Count(i => i.Relevant);
        p.Add("筛选完", $"相关 {p.Relevant} 篇");
    }

    // ── ③ 下全文：只连论文库给的开放全文网址；内网地址在连接前就拦（webfetch 的处理器） ──
    private async Task<(byte[]? Pdf, string? Why)> DownloadAsync(string url, CancellationToken ct)
    {
        if (!Uri.TryCreate(url, UriKind.Absolute, out var uri) || !NetGuard.IsAllowedUrl(uri)) return (null, "网址不对");
        var client = http.CreateClient("litfetch");
        try
        {
            for (var hop = 0; hop < 5; hop++)
            {
                using var req = new HttpRequestMessage(HttpMethod.Get, uri);
                req.Headers.UserAgent.ParseAdd("Mozilla/5.0 (compatible; HTLAB-Literature/1.0)");
                req.Headers.Accept.ParseAdd("application/pdf,*/*;q=0.5");
                using var resp = await client.SendAsync(req, HttpCompletionOption.ResponseHeadersRead, ct);
                if ((int)resp.StatusCode is >= 300 and < 400 && resp.Headers.Location is { } loc)
                {
                    uri = loc.IsAbsoluteUri ? loc : new Uri(uri, loc);
                    if (!NetGuard.IsAllowedUrl(uri)) return (null, "跳到了不允许的地址");
                    continue;
                }
                if ((int)resp.StatusCode is 401 or 403) return (null, "出版社要订阅");
                if (!resp.IsSuccessStatusCode) return (null, $"网站回了 {(int)resp.StatusCode}");
                if (resp.Content.Headers.ContentLength is > MaxPdfBytes) return (null, "PDF 超过 25MB");
                await using var st = await resp.Content.ReadAsStreamAsync(ct);
                using var ms = new MemoryStream();
                var buf = new byte[81920];
                int n;
                while ((n = await st.ReadAsync(buf, ct)) > 0)
                {
                    ms.Write(buf, 0, n);
                    if (ms.Length > MaxPdfBytes) return (null, "PDF 超过 25MB");
                }
                var bytes = ms.ToArray();
                // 开放全文有时是出版社的网页（不是 PDF），这种只读摘要
                return bytes.Length > 4 && bytes[0] == '%' && bytes[1] == 'P' && bytes[2] == 'D' && bytes[3] == 'F'
                    ? (bytes, null) : (null, "只有网页版，没有 PDF");
            }
            return (null, "跳转太多次");
        }
        catch (Exception ex) when (ex is HttpRequestException or InvalidOperationException || (ex is TaskCanceledException && !ct.IsCancellationRequested))
        {
            return (null, LitPlan.Clip(ex.Message, 60));
        }
    }

    // ── ④ 读全文：PDF 在沙箱里解析（没网、只读）；沙箱连不上才在后端解析 ──
    private const string PdfCode = """
        from pypdf import PdfReader
        r = PdfReader('in/paper.pdf')
        out = []
        for i, pg in enumerate(r.pages[:40]):
            try:
                t = pg.extract_text() or ''
            except Exception:
                t = ''
            out.append('[第 %d 页]\n%s' % (i + 1, t))
        print(len(r.pages))
        print('\n'.join(out)[:60000])
        """;

    private async Task<(string Text, int Pages)> PdfTextAsync(string sandboxUrl, byte[] pdf, LitPlan.Progress p, CancellationToken ct)
    {
        try
        {
            var r = await sandbox.RunAsync(sandboxUrl, PdfCode, 60, ct, [new SandboxClient.InFile("paper.pdf", pdf)]);
            if (r.Error is null && r.Stdout.Length > 0)
            {
                var nl = r.Stdout.IndexOf('\n');
                var pages = nl > 0 && int.TryParse(r.Stdout[..nl].Trim(), out var pg) ? pg : 0;
                return (nl > 0 ? r.Stdout[(nl + 1)..] : "", pages);
            }
        }
        catch (Exception ex) when (ex is HttpRequestException or TaskCanceledException or JsonException) { }
        // 沙箱连不上：在后端解析（只抽文字），进度里记一笔
        if (p.Sandbox) { p.Sandbox = false; p.Notes.Add("文献沙箱这次没连上，PDF 在后端解析（只抽文字）"); }
        var (text, _) = WebFetcher.PdfText.Extract(pdf, 40);
        return (text, 0);
    }

    // ── ⑤ 整理：结论（模型写）、对比表（每篇一行）、Excel 和 Word（沙箱里做），加到对话里 ──
    private async Task FinishAsync(AppDbContext db, IRuntimeConfig config, IFileStorage storage, LitTask task, LitPlan.Spec spec,
        LitPlan.Progress p, string sandboxUrl, CancellationToken ct)
    {
        var read = p.Items.Where(i => i.Read && (i.Rows.Count > 0 || i.Full)).ToList();
        var stopped = await db.LitTasks.AsNoTracking().Where(t => t.Id == task.Id).Select(t => t.Status).FirstAsync(ct) == LitTaskStatus.Stopping;
        string answer;
        if (read.Count == 0)
            answer = "这次没读到能用的文献：检索到的要么和调研关系不大，要么没有开放全文、摘要里也没写具体条件。可以换几个关键词（英文效果更好）再开一次。";
        else
        {
            answer = (await AskAsync(LitPlan.SummaryPrompt(spec), LitPlan.SummaryInput(spec, read), 1600, ct)).Trim();
            if (answer.Length < 20)
                answer = $"这次读了 {read.Count} 篇（全文 {read.Count(i => i.Full)} 篇），各篇的条件都列在下面的对比表里；结论这次没写成，请直接看表。";
        }
        var minutes = (int)Math.Round(((DateTimeOffset.UtcNow - (task.StartedAt ?? task.CreatedAt)).TotalMinutes));
        var full = read.Count(i => i.Full);
        var abstractOnly = read.Count - full;
        if (stopped) answer = $"（你点了停下，下面按已经读到的 {read.Count} 篇整理）\n\n" + answer;

        var messageId = Guid.NewGuid();
        var rows = read.SelectMany(i => (i.Rows.Count > 0 ? i.Rows : [new Dictionary<string, string>()]).Select(r => new
        {
            n = i.N, kind = i.Kind, year = i.Year, title = i.Title, url = i.Url, full = i.Full,
            values = spec.Fields.ToDictionary(f => f, f => r.GetValueOrDefault(f, "—")), page = r.GetValueOrDefault("page"),
        })).ToList();
        var artifacts = new List<object>
        {
            new
            {
                kind = "lit_result", taskId = task.Id, title = task.Title, fields = spec.Fields, rows, stopped,
                stats = new { found = p.Found, relevant = p.Relevant, full, abstractOnly, minutes },
                notes = p.Notes,
            },
        };

        // Excel 对比表、Word 报告：在沙箱里做；做不成就只给对话里的表
        var keepDays = Math.Clamp(await config.GetIntAsync(ConfigKeys.FileKeepDays, 7, ct), 1, 90);
        var data = JsonSerializer.Serialize(new
        {
            title = task.Title, topic = spec.Topic, fields = spec.Fields, summary = answer,
            rows = rows.Select(r => new { r.n, r.kind, r.year, r.title, r.url, read = r.full ? "读了全文" : "只读了摘要", r.values, page = r.page ?? "" }),
            refs = read.Select(i => new { n = i.N, kind = i.Kind, title = i.Title, meta = i.Meta, url = i.Url, full = i.Full }),
            stats = $"检索 {p.Found} 篇 · 相关 {p.Relevant} 篇 · 读全文 {full} 篇 · 只读摘要 {abstractOnly} 篇 · 用时 {minutes} min",
        }, LitPlan.Json);
        var safe = new string(task.Title.Where(c => !Path.GetInvalidFileNameChars().Contains(c) && c is not ('/' or '\\')).ToArray());
        if (safe.Length == 0) safe = "文献调研";
        if (safe.Length > 40) safe = safe[..40];
        try
        {
            var code = FilesCode.Replace("__DATA__", Convert.ToBase64String(Encoding.UTF8.GetBytes(data)))
                .Replace("__XLSX__", safe + " 条件对比.xlsx").Replace("__DOCX__", safe + " 文献调研.docx");
            var r = await sandbox.RunAsync(sandboxUrl, code, 90, ct);
            foreach (var f in r.Files ?? [])
            {
                var kind = MadeFiles.KindOf(f.Name) ?? "xlsx";
                var row = new MadeFile
                {
                    Id = Guid.NewGuid(), CompanyId = task.CompanyId, UserId = task.UserId, SessionId = task.SessionId, MessageId = messageId,
                    FileName = f.Name.Length > 200 ? f.Name[..200] : f.Name, Kind = kind, Size = f.Data.Length, Ok = true,
                    CreatedAt = DateTimeOffset.UtcNow, ExpiresAt = DateTimeOffset.UtcNow.AddDays(keepDays),
                };
                row.FileKey = await storage.SaveAsync(new MemoryStream(f.Data), $"made/{row.Id:N}{Path.GetExtension(f.Name)}", ct);
                db.MadeFiles.Add(row);
                artifacts.Add(new
                {
                    kind = "file", title = row.FileName, url = $"/api/chat/made-files/{row.Id}", ok = true,
                    detail = kind == "xlsx" ? $"{read.Count} 篇 · 每篇一行 · 带出处" : "结论、对比、参考文献",
                });
            }
            if (r.Error is not null) logger.LogWarning("文献任务 {Id}：做文件出错 {Error}", task.Id, r.Error);
        }
        catch (Exception ex) when (ex is HttpRequestException or TaskCanceledException or JsonException or FormatException)
        {
            logger.LogWarning(ex, "文献任务 {Id}：沙箱做文件没成功", task.Id);
            p.Notes.Add("Excel 和 Word 这次没做成（文献沙箱没连上），对比表在对话里");
        }

        // 右侧「这次用到的」：每篇一条（网上的资料，标读了全文还是只读了摘要）
        var used = read.Select(i => new
        {
            n = i.N, kind = "web", title = $"{i.Kind}：{i.Title}", docId = (string?)null, chunkId = (long?)null, section = i.Full ? "全文" : "摘要",
            pageNo = (int?)null, docCategory = (string?)null, fileName = (string?)null, projectNo = (string?)null, classification = "Public", url = i.Url,
            text = LitPlan.Clip(string.Join("\n", i.Rows.Select(r => LitPlan.RowBrief(r, spec.Fields)).Where(x => x.Length > 0).DefaultIfEmpty(i.Abstract)), 1200),
            highlights = Array.Empty<object>(),
        }).ToList();
        var message = new QaMessage
        {
            Id = messageId, SessionId = task.SessionId, Question = "", Intent = "assistant", Answer = answer, At = DateTimeOffset.UtcNow,
            Payload = JsonSerializer.Serialize(new
            {
                kind = "assistant", steps = Array.Empty<object>(), evidence = new { used, other = Array.Empty<object>() },
                artifacts, seconds = minutes * 60, litTaskId = task.Id,
            }, LitPlan.Json),
        };
        db.QaMessages.Add(message);
        var session = await db.QaSessions.FirstOrDefaultAsync(s => s.Id == task.SessionId, ct);
        if (session is not null) session.UpdatedAt = DateTimeOffset.UtcNow;

        p.Stage = "done";
        p.Add("做完了", $"读全文 {full} 篇 · 只读摘要 {abstractOnly} 篇");
        task.Progress = JsonSerializer.Serialize(p, LitPlan.Json);
        task.Status = LitTaskStatus.Done;
        task.ResultMessageId = messageId;
        task.FinishedAt = DateTimeOffset.UtcNow;
        await db.SaveChangesAsync(ct);
    }

    /// <summary>做文件的代码：数据用 base64 嵌进去（不用担心引号），Excel 一篇一行，Word 是结论 + 对比表 + 参考文献。</summary>
    private const string FilesCode = """
        import base64, json, re
        from openpyxl import Workbook
        from openpyxl.styles import Font, Alignment, PatternFill
        from docx import Document
        from docx.shared import Pt

        d = json.loads(base64.b64decode('__DATA__').decode('utf-8'))
        fields = d['fields']

        wb = Workbook()
        ws = wb.active
        ws.title = '条件对比'
        head = ['编号', '来源', '年份', '标题'] + fields + ['页', '读的是', '链接']
        ws.append(head)
        for c in ws[1]:
            c.font = Font(bold=True, color='FFFFFF')
            c.fill = PatternFill('solid', fgColor='3B33A6')
            c.alignment = Alignment(vertical='center')
        for r in d['rows']:
            ws.append([r['n'], r['kind'], r['year'], r['title']] + [r['values'].get(f, '—') for f in fields] + [r['page'], r['read'], r['url']])
        widths = [6, 8, 8, 50] + [16] * len(fields) + [6, 12, 40]
        for i, w in enumerate(widths):
            ws.column_dimensions[ws.cell(row=1, column=i + 1).column_letter].width = w
        ws.freeze_panes = 'A2'
        ws2 = wb.create_sheet('说明')
        ws2.append(['调研', d['topic']])
        ws2.append(['统计', d['stats']])
        ws2.append(['说明', '数值照原文摘录；「只读了摘要」的那几篇没读到全文，数值仅供参考。'])
        ws2.column_dimensions['A'].width = 10
        ws2.column_dimensions['B'].width = 90
        wb.save('out/__XLSX__')

        doc = Document()
        st = doc.styles['Normal']
        st.font.size = Pt(10.5)
        doc.add_heading(d['title'], level=1)
        doc.add_paragraph(d['stats'])
        for line in d['summary'].splitlines():
            line = line.rstrip()
            if not line:
                continue
            if line.startswith('### '):
                doc.add_heading(line[4:], level=2)
            elif line.startswith('- '):
                doc.add_paragraph(line[2:], style='List Bullet')
            else:
                doc.add_paragraph(re.sub(r'\*\*(.+?)\*\*', r'\1', line))
        doc.add_heading('对比表', level=2)
        t = doc.add_table(rows=1, cols=3 + len(fields))
        t.style = 'Table Grid'
        hdr = ['编号', '来源'] + fields + ['读的是']
        for i, h in enumerate(hdr):
            t.rows[0].cells[i].text = h
        for r in d['rows']:
            cells = t.add_row().cells
            vals = ['[%s]' % r['n'], '%s %s' % (r['kind'], r['year'])] + [r['values'].get(f, '—') for f in fields] + [r['read']]
            for i, v in enumerate(vals):
                cells[i].text = str(v)
        doc.add_heading('参考文献', level=2)
        for x in d['refs']:
            doc.add_paragraph('[%s] %s：%s（%s）%s %s' % (x['n'], x['kind'], x['title'], x['meta'], '读了全文' if x['full'] else '只读了摘要', x['url']))
        doc.save('out/__DOCX__')
        print('ok')
        """;

    /// <summary>一次快速的模型调用（不思考、不给工具），2 分钟没回来就算了。</summary>
    private async Task<string> AskAsync(string system, string user, int maxTokens, CancellationToken ct)
    {
        using var cts = CancellationTokenSource.CreateLinkedTokenSource(ct);
        cts.CancelAfter(TimeSpan.FromMinutes(2));
        try
        {
            var r = await model.RunRoundAsync([new AgentMessage("system", system), new AgentMessage("user", user)], [],
                new ToolRoundOptions(AllowTools: false, Think: false, MaxTokens: maxTokens, Temperature: 0.1), null, cts.Token);
            return r.Content;
        }
        catch (Exception ex) when (!ct.IsCancellationRequested)
        {
            logger.LogInformation("文献任务：模型没回（{Error}）", ex.Message);
            return "";
        }
    }
}
