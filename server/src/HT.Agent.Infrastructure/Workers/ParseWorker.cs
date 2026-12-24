using System.Diagnostics;
using HT.Agent.Application.Abstractions;
using HT.Agent.Application.Dtos;
using HT.Agent.Application.Logic;
using HT.Agent.Domain;
using HT.Agent.Domain.Entities;
using HT.Agent.Infrastructure.Persistence;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;
using Pgvector;

namespace HT.Agent.Infrastructure.Workers;

/// <summary>解析队列工作器（FR-1.2：串行或有限并行，不与在线问答争抢算力）。
/// 引擎或模型不可用 → 任务置等待并按退避重试，不丢请求、不报失败（10.3）；
/// 内容性失败 → 记录具体原因（FR-1.7）。</summary>
public class ParseWorker(
    IServiceScopeFactory scopeFactory,
    ILogger<ParseWorker> logger) : BackgroundService
{
    private static readonly TimeSpan PollInterval = TimeSpan.FromSeconds(3);
    private static readonly TimeSpan WaitingRetryBase = TimeSpan.FromSeconds(30);

    /// <summary>读文档（MinerU）这一步一次只做一份：它本身很快（几十页十来秒），占的是显卡内存，几份一起读可能把显存挤爆。
    /// 真正花时间的是后面的看图、写说明、算向量，那些才几份同时做。</summary>
    private static readonly SemaphoreSlim ParseGate = new(1, 1);

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        // 同时做几份（parser.concurrency）。哪一份先做完就马上补下一份，不等同一批的都做完——
        // 不然一份大文档会让另外几个空位一直闲着。
        var running = new List<Task>();
        while (!stoppingToken.IsCancellationRequested)
        {
            try
            {
                running.RemoveAll(t => t.IsCompleted);
                var ids = await ClaimAsync(running.Count, stoppingToken);
                foreach (var id in ids) running.Add(RunJobAsync(id, stoppingToken));
                // 没有新任务可领（队列空了，或位置满了）：等到有一份做完，或过几秒再看
                if (ids.Count == 0)
                    await Task.WhenAny(running.Append(Task.Delay(PollInterval, stoppingToken)));
            }
            catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested) { }
            catch (Exception ex)
            {
                logger.LogError(ex, "解析工作器循环异常");
                await Task.Delay(PollInterval, stoppingToken);
            }
        }
        await Task.WhenAll(running);
    }

    /// <summary>做一份，出什么错都只记日志——它在后台跑，错了不能把整个工作器带停。</summary>
    private async Task RunJobAsync(Guid jobId, CancellationToken ct)
    {
        try { await ProcessAsync(jobId, ct); }
        catch (OperationCanceledException) when (ct.IsCancellationRequested) { }
        catch (Exception ex) { logger.LogError(ex, "解析任务 {JobId} 处理时出错", jobId); }
    }

    /// <summary>领任务：标成「进行中」并返回它们的编号。<paramref name="inFlight"/> 是这个进程里正在做的份数，领到的不会让总数超过并发上限。</summary>
    internal async Task<List<Guid>> ClaimAsync(int inFlight, CancellationToken ct)
    {
        await using var scope = scopeFactory.CreateAsyncScope();
        var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();
        var config = scope.ServiceProvider.GetRequiredService<IRuntimeConfig>();
        var concurrency = Math.Max(1, await config.GetIntAsync(ConfigKeys.ParserConcurrency, 3, ct));

        var now = DateTimeOffset.UtcNow;

        // 崩溃回收：Running 超过 30 分钟（解析超时调得更长时按超时再加 10 分钟）视为进程死亡遗留，重新入队。
        // 没有这条，崩溃时正在处理的文档会永远停在「解析中」并退出检索。
        var parseTimeout = await config.GetIntAsync(ConfigKeys.ParserTimeoutSeconds, 1800, ct);
        var stale = now - TimeSpan.FromMinutes(Math.Max(30, parseTimeout / 60 + 10));
        await db.ParseJobs
            .Where(j => j.Status == JobStatus.Running && j.StartedAt != null && j.StartedAt < stale)
            .ExecuteUpdateAsync(u => u
                .SetProperty(j => j.Status, JobStatus.Queued)
                .SetProperty(j => j.LastError, "进程中断，任务已自动重新入队"), ct);

        var free = concurrency - inFlight;
        if (free <= 0) return [];

        // 同一份文档的两个任务不同时做（比如刚排了解析又点了重新解析）：两边会同时删、同时写这份文档的分块
        var busyDocs = await db.ParseJobs.Where(j => j.Status == JobStatus.Running)
            .Select(j => j.DocId).Distinct().ToListAsync(ct);

        // Queued 优先；Waiting 按尝试次数退避后重试（30s、60s、120s…封顶 10 分钟）
        var jobs = await db.ParseJobs
            .Where(j => (j.Status == JobStatus.Queued || j.Status == JobStatus.Waiting) && !busyDocs.Contains(j.DocId))
            .OrderBy(j => j.Status == JobStatus.Queued ? 0 : 1).ThenBy(j => j.QueuedAt)
            .Take(free * 4 + 8)
            .ToListAsync(ct);
        var runnable = jobs.Where(j =>
                j.Status == JobStatus.Queued ||
                (j.StartedAt ?? j.QueuedAt) + Backoff(j.Attempts) <= now)
            .DistinctBy(j => j.DocId)
            .Take(free)
            .ToList();
        if (runnable.Count == 0) return [];

        foreach (var job in runnable)
        {
            job.Status = JobStatus.Running;
            job.StartedAt = DateTimeOffset.UtcNow;
            job.Attempts++;
        }
        await db.SaveChangesAsync(ct);
        return runnable.Select(j => j.Id).ToList();
    }

    private static TimeSpan Backoff(int attempts)
        => TimeSpan.FromTicks(Math.Min(WaitingRetryBase.Ticks * (1L << Math.Min(attempts, 5)), TimeSpan.FromMinutes(10).Ticks));

    internal async Task ProcessAsync(Guid jobId, CancellationToken ct)
    {
        await using var scope = scopeFactory.CreateAsyncScope();
        var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();
        var storage = scope.ServiceProvider.GetRequiredService<IFileStorage>();
        var parser = scope.ServiceProvider.GetRequiredService<IDocumentParserClient>();
        var embedder = scope.ServiceProvider.GetRequiredService<IEmbeddingClient>();
        var config = scope.ServiceProvider.GetRequiredService<IRuntimeConfig>();
        var audit = scope.ServiceProvider.GetRequiredService<IAuditWriter>();
        var describer = scope.ServiceProvider.GetRequiredService<Vision.ImageDescriber>();

        var job = await db.ParseJobs.Include(j => j.Doc).ThenInclude(d => d!.Kb)
            .FirstAsync(j => j.Id == jobId, ct);
        var doc = job.Doc!;
        try
        {
            if (job.Kind == ParseJobKind.EmbedOnly)
            {
                await EmbedSingleChunkAsync(db, embedder, job, ct);
                return;
            }
            if (job.Kind == ParseJobKind.EmbedDoc)
            {
                await EmbedDocChunksAsync(db, embedder, job, ct);
                return;
            }

            // 改之前就排进队列的：读不了的格式不送引擎，直接归到只存档
            if (!FileFormats.CanRead(doc.FileName))
            {
                doc.ParseStatus = ParseStatus.StoredOnly;
                doc.ParseError = null;
                job.Status = JobStatus.Cancelled;
                job.LastError = "这种格式读不了内容，只存档";
                job.FinishedAt = DateTimeOffset.UtcNow;
                await db.SaveChangesAsync(ct);
                return;
            }

            doc.ParseStatus = job.Kind == ParseJobKind.Reparse ? ParseStatus.Reparsing : ParseStatus.Parsing;
            await db.SaveChangesAsync(ct);

            // 重解析期间该文档暂不参与检索（FR-1.6/10.3）：旧分块先失效
            if (job.Kind == ParseJobKind.Reparse)
                await db.Chunks.Where(c => c.DocId == doc.Id)
                    .ExecuteUpdateAsync(s => s.SetProperty(c => c.IsActive, false), ct);

            // 每一步花了几秒都记下来（日志和审计里都有），以后说「解析慢」能直接看出慢在哪一步
            var sw = Stopwatch.StartNew();
            double Lap() { var s = Math.Round(sw.Elapsed.TotalSeconds, 1); sw.Restart(); return s; }

            ParsedDocument parsed;
            await ParseGate.WaitAsync(ct);
            var secWait = Lap();
            try
            {
                await using var file = await storage.OpenAsync(doc.FileKey, ct);
                parsed = await parser.ParseAsync(file, doc.FileName, doc.ContentType, ct);
            }
            finally { ParseGate.Release(); }
            var secParse = Lap();

            // 切法：文档单独指定了就用指定的；库的默认是「通用」时按文档的样子自动选（Excel 按行、合同按条款、有标题按章节）
            var kbDefault = doc.Kb!.DefaultChunkStrategy;
            var strategy = doc.ChunkStrategyOverride ?? (kbDefault == ChunkStrategy.General ? Chunker.Pick(parsed.Blocks) : kbDefault);
            var opt = new ChunkingOptions(
                await config.GetIntAsync(ConfigKeys.ChunkTargetLength, 800, ct),
                await config.GetIntAsync(ConfigKeys.ChunkOverlap, 80, ct),
                await config.GetIntAsync(ConfigKeys.ChunkMinLength, 200, ct));
            var drafts = Chunker.Chunk(strategy, parsed.Blocks, opt);
            // 图片理解（开关打开时）：文档里的图（PID、图纸、照片）由模型写成文字，作为分块一起入库，
            // 和正文一样能检索、能引用；开头标明是模型看图写的
            sw.Restart();
            var imageNotes = await describer.DescribeAsync(parsed.Images, doc.FileName, ct);
            var secVision = Lap();
            if (imageNotes.Count > 0)
            {
                var next = drafts.Count == 0 ? 0 : drafts.Max(d => d.Seq) + 1;
                drafts = drafts.Concat(imageNotes.Select((n, i) =>
                    new ChunkDraft(next + i, Application.Logic.ImageNotes.SectionName, n.Page, null, Application.Logic.ImageNotes.ChunkText(n)))).ToList();
            }
            if (drafts.Count == 0)
                throw new ParseContentException("切分后没有产生任何分块（文档内容可能为空）");

            // 每块的「身份」：文件、客户、项目、设备、章节 + 一句这段讲什么（模型写，失败就不写）
            var meta = await db.DocMetadatas.AsNoTracking().FirstOrDefaultAsync(m => m.DocumentId == doc.Id, ct);
            sw.Restart();
            var summaries = await ChunkSummaries.WriteAsync(scope.ServiceProvider, config, doc.Title, drafts, logger, ct);
            var secSummary = Lap();
            var contexts = drafts.Select((d, i) => ChunkContext.Header(doc.Title, meta?.CustomerName, meta?.ProjectNo, meta?.DeviceType,
                meta?.DocCategory, d.SectionPath, summaries[i])).ToList();

            IReadOnlyList<float[]> vectors;
            string modelTag;
            try
            {
                var batch = await embedder.EmbedAsync(drafts.Select((d, i) => ChunkContext.ForIndex(contexts[i], d.Text)).ToList(), ct);
                vectors = batch.Vectors;
                modelTag = batch.ModelTag;
            }
            catch (Exception ex) when (ex is HttpRequestException or TaskCanceledException)
            {
                // 向量化服务不可用与解析引擎不可用同类处理（10.3）
                throw new ParserUnavailableException($"向量化服务不可用：{ex.Message}", ex);
            }

            var secEmbed = Lap();

            var newVersion = doc.ParseVersion + 1;
            // 原分块作废并重建（FR-1.6）：物理删除旧版本，原文件仍在对象存储（FR-1.8）
            await db.Chunks.Where(c => c.DocId == doc.Id).ExecuteDeleteAsync(ct);
            for (var i = 0; i < drafts.Count; i++)
            {
                var d = drafts[i];
                db.Chunks.Add(new Chunk
                {
                    DocId = doc.Id,
                    KbId = doc.KbId,
                    Classification = doc.Classification, // 冗余存储供检索过滤（7.2）
                    Seq = d.Seq,
                    SectionPath = d.SectionPath,
                    PageNo = d.PageNo,
                    Bbox = d.Bbox,
                    Text = d.Text,
                    Context = contexts[i],
                    SearchText = ChineseTokenizer.Tokenize(ChunkContext.ForIndex(contexts[i], d.Text)),
                    Embedding = new Vector(vectors[i]),
                    EmbeddingModel = modelTag,
                    ParseVersion = newVersion,
                    CreatedAt = DateTimeOffset.UtcNow
                });
            }
            // 图片与分块同一生命周期（FR-4.9 来源出图）：旧记录连文件一起清，再落新一批
            var oldImageKeys = await db.DocImages.Where(i => i.DocId == doc.Id)
                .Select(i => i.FileKey).ToListAsync(ct);
            await db.DocImages.Where(i => i.DocId == doc.Id).ExecuteDeleteAsync(ct);
            foreach (var key in oldImageKeys)
                try { await storage.DeleteAsync(key, ct); } catch (IOException) { /* 孤儿文件不挡解析 */ }
            var images = parsed.Images ?? [];
            for (var i = 0; i < images.Count; i++)
            {
                var img = images[i];
                using var msImg = new MemoryStream(img.Bytes);
                var key = await storage.SaveAsync(msImg, img.FileName, ct);
                db.DocImages.Add(new DocImage
                {
                    DocId = doc.Id, FileKey = key, ContentType = img.ContentType,
                    Caption = img.Caption, PageNo = img.PageNo, Bbox = img.Bbox,
                    Seq = i, ParseVersion = newVersion, CreatedAt = DateTimeOffset.UtcNow
                });
            }

            doc.ParseVersion = newVersion;
            doc.ParseStatus = ParseStatus.Parsed;
            doc.ParsedAt = DateTimeOffset.UtcNow;
            doc.ParseError = null;
            job.Status = JobStatus.Succeeded;
            job.FinishedAt = DateTimeOffset.UtcNow;
            await db.SaveChangesAsync(ct);
            var secSave = Lap();
            logger.LogInformation(
                "《{Doc}》解析完成，共 {Total} 秒：等前一份读完 {Wait}，读文档 {Parse}，看图 {Vision}（{Images} 张图，写出 {Notes} 条），写说明 {Summary}（{Chunks} 段），算向量 {Embed}，入库 {Save}",
                doc.FileName, Math.Round(secWait + secParse + secVision + secSummary + secEmbed + secSave, 1),
                secWait, secParse, secVision, images.Count, imageNotes.Count, secSummary, drafts.Count, secEmbed, secSave);
            await audit.WriteAsync(new AuditEntry("doc.parsed", AuditResult.Success,
                UserId: job.QueuedBy, Username: "-",
                TargetType: "document", TargetId: doc.Id.ToString(),
                Detail: new
                {
                    chunks = drafts.Count, images = images.Count, strategy = strategy.ToString(), modelTag,
                    seconds = new { wait = secWait, parse = secParse, vision = secVision, summary = secSummary, embed = secEmbed, save = secSave },
                }), ct);
        }
        catch (ParserUnavailableException ex)
        {
            // 等待而非失败（10.3）：状态区分开，界面上「等待」不是「失败」
            job.Status = JobStatus.Waiting;
            job.LastError = ex.Message;
            doc.ParseStatus = ParseStatus.Waiting;
            doc.ParseError = ex.Message;
            await db.SaveChangesAsync(ct);
            logger.LogWarning("任务 {JobId} 置等待：{Reason}", job.Id, ex.Message);
        }
        catch (ParseContentException ex)
        {
            job.Status = JobStatus.Failed;
            job.LastError = ex.Reason;
            job.FinishedAt = DateTimeOffset.UtcNow;
            doc.ParseStatus = ParseStatus.Failed;
            doc.ParseError = ex.Reason; // 具体原因（FR-1.7）
            await db.SaveChangesAsync(ct);
            await audit.WriteAsync(new AuditEntry("doc.parse_failed", AuditResult.Failed,
                UserId: job.QueuedBy, Username: "-",
                TargetType: "document", TargetId: doc.Id.ToString(), Detail: new { reason = ex.Reason }), ct);
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            job.Status = JobStatus.Failed;
            job.LastError = ex.Message;
            job.FinishedAt = DateTimeOffset.UtcNow;
            doc.ParseStatus = ParseStatus.Failed;
            doc.ParseError = $"内部错误：{ex.Message}";
            await db.SaveChangesAsync(ct);
            logger.LogError(ex, "解析任务 {JobId} 失败", jobId);
        }
    }

    /// <summary>同步合入后按本机模型重算整篇缺向量的分块（FR-2.2：向量在本地重新生成）。</summary>
    private static async Task EmbedDocChunksAsync(
        AppDbContext db, IEmbeddingClient embedder, ParseJob job, CancellationToken ct)
    {
        var chunks = await db.Chunks
            .Where(c => c.DocId == job.DocId && c.IsActive && c.Embedding == null)
            .OrderBy(c => c.Seq).ToListAsync(ct);
        if (chunks.Count == 0)
        {
            job.Status = JobStatus.Succeeded;
            job.FinishedAt = DateTimeOffset.UtcNow;
            await db.SaveChangesAsync(ct);
            return;
        }
        try
        {
            var batch = await embedder.EmbedAsync(chunks.Select(c => ChunkContext.ForIndex(c.Context, c.Text)).ToList(), ct);
            for (var i = 0; i < chunks.Count; i++)
            {
                chunks[i].Embedding = new Vector(batch.Vectors[i]);
                chunks[i].EmbeddingModel = batch.ModelTag;
            }
            job.Status = JobStatus.Succeeded;
            job.FinishedAt = DateTimeOffset.UtcNow;
        }
        catch (Exception ex) when (ex is HttpRequestException or TaskCanceledException)
        {
            job.Status = JobStatus.Waiting;
            job.LastError = $"向量化服务不可用：{ex.Message}";
        }
        await db.SaveChangesAsync(ct);
    }

    private static async Task EmbedSingleChunkAsync(
        AppDbContext db, IEmbeddingClient embedder, ParseJob job, CancellationToken ct)
    {
        var chunk = await db.Chunks.FirstOrDefaultAsync(c => c.Id == job.ChunkId, ct);
        if (chunk is null)
        {
            job.Status = JobStatus.Cancelled;
            job.FinishedAt = DateTimeOffset.UtcNow;
            await db.SaveChangesAsync(ct);
            return;
        }
        try
        {
            var batch = await embedder.EmbedAsync([ChunkContext.ForIndex(chunk.Context, chunk.Text)], ct);
            chunk.Embedding = new Vector(batch.Vectors[0]);
            chunk.EmbeddingModel = batch.ModelTag;
            job.Status = JobStatus.Succeeded;
            job.FinishedAt = DateTimeOffset.UtcNow;
        }
        catch (Exception ex) when (ex is HttpRequestException or TaskCanceledException)
        {
            job.Status = JobStatus.Waiting;
            job.LastError = $"向量化服务不可用：{ex.Message}";
        }
        await db.SaveChangesAsync(ct);
    }
}
