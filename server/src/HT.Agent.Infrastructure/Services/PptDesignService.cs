using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using HT.Agent.Application.Abstractions;
using HT.Agent.Application.Logic;
using HT.Agent.Domain;
using Microsoft.Extensions.Logging;

namespace HT.Agent.Infrastructure.Services;

/// <summary>做 PPT 的「自由设计」：先让模型看全篇给每页定版式 → 几页同时画成 SVG → 沙箱里检查（htslides + PPT Master）→
/// 有问题的页照报错改，最多 PptDesign.MaxFixRounds 轮 → 导出成可编辑的 PPT；改完还不过的页由沙箱换成固定版式。
/// 整个过程最多 PptDesign.MaxMinutes 分钟，到点没画完的页也用固定版式。做不成（沙箱没装、模型一页都没画出来）返回 Error，由调用方退回自带主题。</summary>
public sealed class PptDesignService(Clients.SandboxClient sandbox, IRuntimeConfig config, ILogger<PptDesignService> logger)
{
    /// <summary>Fallback：用了固定版式的页码；FixedPages：照检查结果改过、最后通过了的页数。Unavailable：沙箱连不上。</summary>
    public record Result(byte[]? File, string? Error, int Slides, IReadOnlyList<int> Fallback, int FixedPages, bool Unavailable = false);

    /// <summary>调一次模型：系统提示、用户的话、最多写多少、温度 → 模型写的全文。由调用方提供（占并发名额、不思考、不带工具）。</summary>
    public delegate Task<string> Ask(string system, string user, int maxTokens, double temperature, CancellationToken ct);

    public async Task<Result> BuildAsync(JsonArray pages, string deckTitle, PptDesign.Palette palette,
        IReadOnlyList<Clients.SandboxClient.InFile> images, Ask ask, Func<string, Task> progress, CancellationToken ct)
    {
        var n = pages.Count;
        var url = await config.GetStringAsync(ConfigKeys.SandboxUrl, "http://sandbox:8000", ct);

        // 先看沙箱里有没有这套程序：没有（镜像没重新构建）就别让模型白画几分钟
        try
        {
            var pre = await sandbox.RunAsync(url, "import htslides\nhtslides.ready()\nprint('ok')", 30, ct, []);
            if (pre.Error is not null)
            {
                logger.LogWarning("PPT 自由设计：沙箱里的 htslides 没装好（要重新构建 sandbox）：{Error}", pre.Error);
                return new Result(null, "沙箱里还没有自由设计的程序", n, [], 0);
            }
        }
        catch (Exception ex) when (ex is HttpRequestException or TaskCanceledException)
        {
            ct.ThrowIfCancellationRequested();
            return new Result(null, "计算环境（沙箱）连不上", n, [], 0, true);
        }

        using var budget = CancellationTokenSource.CreateLinkedTokenSource(ct);
        budget.CancelAfter(TimeSpan.FromMinutes(PptDesign.MaxMinutes));

        // 1. 定版式：让模型看全篇，各页不重复。没定出来就用每种页面的默认版式
        await progress("看全篇内容，给每一页定版式");
        string[]? plan = null;
        try { plan = PptDesign.ParsePlan(await ask(PptDesign.PlanSystem, PptDesign.PlanPrompt(pages), 1500, 0.6, budget.Token), n); }
        catch (OperationCanceledException) when (ct.IsCancellationRequested) { throw; }
        catch (Exception ex) { logger.LogWarning(ex, "PPT 自由设计：定版式这一步出错，用默认版式"); }

        var prompts = new string[n];
        for (var i = 0; i < n; i++)
        {
            var p = pages[i] as JsonObject ?? new JsonObject();
            prompts[i] = PptDesign.PagePrompt(palette, p, i + 1, n, plan?[i] ?? PptDesign.DefaultLayout(p["type"]?.ToString() ?? "list", i));
        }

        // 2. 画：几页同时画。某一页出错、到点了，都不影响别的页（那一页留空，后面换固定版式）
        var svgs = new string?[n];
        using var gate = new SemaphoreSlim(PptDesign.Parallel);
        using var say = new SemaphoreSlim(1, 1);
        var done = 0;

        async Task DrawAsync(int i, string prompt, double temperature, Func<int, string> stage)
        {
            await gate.WaitAsync(ct);
            try
            {
                if (!budget.IsCancellationRequested)
                {
                    var text = await ask(PptDesign.Rules, prompt, PptDesign.PageMaxTokens, temperature, budget.Token);
                    if (!string.IsNullOrWhiteSpace(text)) svgs[i] = text;
                }
            }
            catch (OperationCanceledException) when (ct.IsCancellationRequested) { throw; }
            catch (OperationCanceledException) { }      // 到点了
            catch (Exception ex) { logger.LogWarning(ex, "PPT 自由设计：第 {Page} 页这次没画出来", i + 1); }
            finally { gate.Release(); }
            var k = Interlocked.Increment(ref done);
            await say.WaitAsync(ct);
            try { await progress(stage(k)); }
            finally { say.Release(); }
        }

        await progress($"开始画，共 {n} 页");
        await Task.WhenAll(Enumerable.Range(0, n).Select(i => DrawAsync(i, prompts[i], 0.4, k => $"画好 {k}/{n} 页")));
        if (svgs.All(s => s is null))
            return new Result(null, "模型一页都没画出来（模型服务忙或出错）", n, [], 0);

        // 3. 检查 → 照报错改，最多 MaxFixRounds 轮；最后一次让沙箱把还没过的页换成固定版式，一定导出
        var touched = new HashSet<int>();
        for (var round = 0; ; round++)
        {
            var last = round >= PptDesign.MaxFixRounds || budget.IsCancellationRequested;
            await progress(last ? "最后检查，导出" : round == 0 ? "检查每一页" : "改完了，再检查");
            var run = await RunAsync(url, pages, svgs, deckTitle, palette, images, last, ct);
            if (run.Error is not null) return new Result(null, run.Error, n, [], 0, run.Unavailable);
            if (run.File is not null)
            {
                var fallback = (run.Report?["fallback"] as JsonArray)?.Select(x => x is null ? 0 : x.GetValue<int>()).Where(x => x > 0).ToList() ?? [];
                return new Result(run.File, null, n, fallback, touched.Except(fallback).Count());
            }
            var bad = PptDesign.Problems(run.Report);
            var todo = bad.Keys.Where(k => k <= n).OrderBy(k => k).ToList();
            if (last || todo.Count == 0) return new Result(null, "检查完没有导出文件", n, [], 0);
            foreach (var k in todo) touched.Add(k);
            done = 0;
            await progress($"{todo.Count} 页有问题，照检查结果改（第 {round + 1} 轮，最多 {PptDesign.MaxFixRounds} 轮）");
            await Task.WhenAll(todo.Select(k => DrawAsync(k - 1, PptDesign.FixPrompt(prompts[k - 1], svgs[k - 1], bad[k]), 0.3, d => $"改好 {d}/{todo.Count} 页")));
        }
    }

    /// <summary>沙箱里跑一次 htslides.run：每页内容和模型画的 SVG 放在 in/__spec.json（页数多了放不进代码里）。</summary>
    private async Task<(JsonNode? Report, byte[]? File, string? Error, bool Unavailable)> RunAsync(string url, JsonArray pages, string?[] svgs, string deckTitle,
        PptDesign.Palette palette, IReadOnlyList<Clients.SandboxClient.InFile> images, bool final, CancellationToken ct)
    {
        var list = new JsonArray();
        for (var i = 0; i < pages.Count; i++)
        {
            var p = pages[i]?.DeepClone() as JsonObject ?? new JsonObject();
            p["svg"] = svgs[i];
            list.Add(p);
        }
        var spec = new JsonObject { ["design"] = PptDesign.DesignJson(palette), ["deck"] = deckTitle, ["pages"] = list };
        var inputs = new List<Clients.SandboxClient.InFile> { new("__spec.json", Encoding.UTF8.GetBytes(spec.ToJsonString())) };
        inputs.AddRange(images.Take(2));
        var code = "import htslides, json\n"
                   + "spec = json.load(open('in/__spec.json', encoding='utf-8'))\n"
                   + $"r = htslides.run(spec, 'out/deck.pptx', final={(final ? "True" : "False")})\n"
                   + "print(json.dumps(r, ensure_ascii=False))";
        var timeout = Math.Clamp(await config.GetIntAsync(ConfigKeys.SandboxTimeout, 30, ct), 90, 120);
        Clients.SandboxClient.RunResult r;
        try { r = await sandbox.RunAsync(url, code, timeout, ct, inputs); }
        catch (Exception ex) when (ex is HttpRequestException or TaskCanceledException)
        {
            ct.ThrowIfCancellationRequested();
            return (null, null, "计算环境（沙箱）连不上", true);
        }
        if (r.Error is not null)
        {
            logger.LogWarning("PPT 自由设计：沙箱里检查、导出出错：{Error}", r.Error);
            return (null, null, "检查、导出时出错：" + (r.Error.Length > 400 ? r.Error[^400..] : r.Error), false);
        }
        JsonNode? report = null;
        try { report = JsonNode.Parse(r.Stdout.Trim().Split('\n').Last()); } catch (JsonException) { }
        if (report is null) return (null, null, "检查结果读不懂", false);
        var file = r.Files?.FirstOrDefault(f => f.Name.EndsWith(".pptx", StringComparison.OrdinalIgnoreCase));
        return (report, file?.Data, null, false);
    }
}
