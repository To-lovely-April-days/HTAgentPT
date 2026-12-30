using System.Net;
using System.Net.Http.Json;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using HT.Agent.Application.Abstractions;
using HT.Agent.Domain;

namespace HT.Agent.Infrastructure.Clients;

/// <summary>OpenAI 兼容的工具调用（tools / tool_calls），流式。地址、模型名、密钥与普通对话共用一套运行时配置。
/// 本地 vLLM 要在启动参数里开 --enable-auto-tool-choice 和 --tool-call-parser，否则会回 400——
/// 这种情况抛 ToolCallingUnavailableException，调用方退回老的问答流程，不让用户看到报错。</summary>
public class OpenAiToolChatClient(IHttpClientFactory httpFactory, IRuntimeConfig config) : IToolChatClient, ITokenCounter
{
    /// <summary>多久一个字都没来算卡住（排队、长思考时字是一直在来的）。</summary>
    public static readonly TimeSpan Stall = TimeSpan.FromMinutes(4);

    /// <summary>哪些模型服务算不了 token（没有 /tokenize、或不认带工具清单）：记住，不再每轮去试。</summary>
    private static readonly System.Collections.Concurrent.ConcurrentDictionary<string, bool> NoTokenize = new();
    private static readonly System.Collections.Concurrent.ConcurrentDictionary<string, bool> NoToolsInTokenize = new();

    /// <summary>vLLM 的 /tokenize：和对话接口同样的消息、工具清单、模板参数，套上对话模板后算 token 数。只对本地 Qwen（vLLM）用。</summary>
    public async Task<TokenCount?> CountAsync(IReadOnlyList<AgentMessage> messages, IReadOnlyList<ToolSpec> tools, bool think, CancellationToken ct = default)
    {
        var baseUrl = (await config.GetStringAsync(ConfigKeys.ChatModelUrl, "http://127.0.0.1:8000/v1", ct)).TrimEnd('/');
        var model = await config.GetStringAsync(ConfigKeys.ChatModelName, "chat-default", ct);
        var provider = await config.GetStringAsync(ConfigKeys.ChatProvider, "", ct);
        if (!(IsQwen(provider, model) || IsGlimmer(provider, model)) || NoTokenize.ContainsKey(baseUrl)) return null;
        var root = System.Text.RegularExpressions.Regex.Replace(baseUrl, @"/v1$", "");
        var apiKey = (await config.GetStringAsync(ConfigKeys.ChatApiKey, "", ct)).Trim();
        var chat = BuildBody(model, messages, tools, new ToolRoundOptions(tools.Count > 0, think), qwen: true);
        var withTools = tools.Count > 0 && !NoToolsInTokenize.ContainsKey(baseUrl);
        for (var attempt = 0; attempt < 2; attempt++)
        {
            var body = new JsonObject
            {
                ["model"] = model,
                ["messages"] = chat["messages"]!.DeepClone(),
                ["add_generation_prompt"] = true,
                ["chat_template_kwargs"] = new JsonObject { ["enable_thinking"] = think },
            };
            if (withTools && chat["tools"] is { } t) body["tools"] = t.DeepClone();
            try
            {
                using var cts = CancellationTokenSource.CreateLinkedTokenSource(ct);
                cts.CancelAfter(TimeSpan.FromSeconds(10));
                using var req = new HttpRequestMessage(HttpMethod.Post, $"{root}/tokenize")
                {
                    Content = new StringContent(body.ToJsonString(), Encoding.UTF8, "application/json")
                };
                if (apiKey.Length > 0) req.Headers.Authorization = new System.Net.Http.Headers.AuthenticationHeaderValue("Bearer", apiKey);
                using var resp = await httpFactory.CreateClient("assistant").SendAsync(req, cts.Token);
                if (resp.StatusCode == HttpStatusCode.NotFound) { NoTokenize[baseUrl] = true; return null; }
                if (!resp.IsSuccessStatusCode)
                {
                    // 老版本不认 tools 字段：不带工具清单再算一次（工具清单那部分由调用方粗估）
                    if (withTools) { NoToolsInTokenize[baseUrl] = true; withTools = false; continue; }
                    return null;
                }
                using var doc = JsonDocument.Parse(await resp.Content.ReadAsStringAsync(cts.Token));
                var r = doc.RootElement;
                if (!r.TryGetProperty("count", out var c) || !c.TryGetInt32(out var n) || n <= 0) return null;
                var max = r.TryGetProperty("max_model_len", out var m) && m.TryGetInt32(out var mm) ? mm : 0;
                return new TokenCount(n, withTools || tools.Count == 0, max);
            }
            catch (OperationCanceledException) when (!ct.IsCancellationRequested) { return null; }   // 算得太慢就不算了，按粗估
            catch (HttpRequestException) { return null; }
            catch (JsonException) { return null; }
        }
        return null;
    }

    public async Task<ToolRoundResult> RunRoundAsync(IReadOnlyList<AgentMessage> messages, IReadOnlyList<ToolSpec> tools,
        ToolRoundOptions options, Func<string, Task>? onText, CancellationToken ct = default)
    {
        var baseUrl = (await config.GetStringAsync(ConfigKeys.ChatModelUrl, "http://127.0.0.1:8000/v1", ct)).TrimEnd('/');
        var model = await config.GetStringAsync(ConfigKeys.ChatModelName, "chat-default", ct);
        var apiKey = (await config.GetStringAsync(ConfigKeys.ChatApiKey, "", ct)).Trim();
        var provider = await config.GetStringAsync(ConfigKeys.ChatProvider, "", ct);

        var glimmer = IsGlimmer(provider, model);
        var body = BuildBody(model, messages, tools, options, IsQwen(provider, model) && !glimmer, glimmer);
        var http = httpFactory.CreateClient("assistant");
        using var req = new HttpRequestMessage(HttpMethod.Post, $"{baseUrl}/chat/completions")
        {
            Content = new StringContent(body.ToJsonString(), Encoding.UTF8, "application/json")
        };
        if (apiKey.Length > 0)
            req.Headers.Authorization = new System.Net.Http.Headers.AuthenticationHeaderValue("Bearer", apiKey);

        // 不设总时限（长回答写十几分钟也正常），只看「卡住」：几分钟一个字都没来才算出故障，交给回合循环重试
        using var idle = CancellationTokenSource.CreateLinkedTokenSource(ct);
        idle.CancelAfter(Stall);
        HttpResponseMessage sent;
        try { sent = await http.SendAsync(req, HttpCompletionOption.ResponseHeadersRead, idle.Token); }
        catch (OperationCanceledException) when (!ct.IsCancellationRequested)
        { throw new ModelStalledException($"模型服务 {Stall.TotalMinutes:0} 分钟没有响应"); }
        using var resp = sent;
        if (!resp.IsSuccessStatusCode)
        {
            var err = await resp.Content.ReadAsStringAsync(ct);
            if (resp.StatusCode == HttpStatusCode.BadRequest && tools.Count > 0 && LooksLikeToolsUnsupported(err))
                throw new ToolCallingUnavailableException($"模型端没有开启工具调用：{Trim(err, 300)}");
            if (resp.StatusCode == HttpStatusCode.BadRequest && ContextOverflowException.TryParse(err) is { } overflow) throw overflow;
            throw new HttpRequestException($"模型调用失败（{(int)resp.StatusCode}）：{Trim(err, 300)}", null, resp.StatusCode);
        }

        await using var stream = await resp.Content.ReadAsStreamAsync(ct);
        using var reader = new StreamReader(stream);
        var acc = new StreamAccumulator();
        var clock = System.Diagnostics.Stopwatch.StartNew();
        var finished = false;
        var toldTokens = 0;
        var toldAt = 0.0;
        for (;;)
        {
            ct.ThrowIfCancellationRequested();
            string? line;
            try { line = await reader.ReadLineAsync(idle.Token); }
            catch (OperationCanceledException) when (!ct.IsCancellationRequested)
            { throw new ModelStalledException($"模型服务 {Stall.TotalMinutes:0} 分钟没有吐出新内容"); }
            if (line is null) break;
            idle.CancelAfter(Stall);   // 来了内容就重新计时
            if (!line.StartsWith("data:", StringComparison.Ordinal)) continue;
            var payload = line["data:".Length..].Trim();
            if (payload == "[DONE]") { finished = true; break; }
            var text = acc.Feed(payload, clock.Elapsed.TotalSeconds);
            // token 数：有变化才报，最快 0.4 秒一次（每一片都报的话一秒上百次，界面用不着）
            if (options.OnTokens is { } tk && acc.CompletionTokens > toldTokens && clock.Elapsed.TotalSeconds - toldAt >= 0.4)
            {
                toldTokens = acc.CompletionTokens; toldAt = clock.Elapsed.TotalSeconds;
                await tk(toldTokens);
            }
            if (!string.IsNullOrEmpty(text) && onText is not null) await onText(text);
            // 工具参数写到一半也报出去：回答卡片边写边显示（调用方自己节流）
            if (options.OnToolDraft is { } draft)
                foreach (var (id, name, args) in acc.TakeTouched()) await draft(id, name, args);
        }
        var result = acc.Result();
        if (options.OnTokens is { } tkEnd && result.CompletionTokens > toldTokens) await tkEnd(result.CompletionTokens);
        // 流中途断了（模型服务重启、连接被掐）：没收到结束标记也没有结束原因，写出来的是半截，不能当成答完了
        if (!finished && result.FinishReason is null) throw new IOException("模型服务的输出中途断了");
        return result;
    }

    /// <summary>本地 Qwen：思考强度、top_k、presence_penalty 这些只有它（vLLM）认；在线服务不带，免得被拒。</summary>
    internal static bool IsQwen(string provider, string model)
        => provider.Contains("qwen", StringComparison.OrdinalIgnoreCase) || model.Contains("qwen", StringComparison.OrdinalIgnoreCase);

    /// <summary>本地的 Muse Glimmer（Meta，2026-12 换上的对话模型）：思考强度、采样的说法和 Qwen 不一样，见 BuildBody。</summary>
    internal static bool IsGlimmer(string provider, string model) => HT.Agent.Application.Logic.ThinkLevels.IsGlimmer(provider, model);

    /// <summary>系统里的思考强度（off / low / medium / xhigh）换成 Muse Glimmer 认的：它没有「不思考」，最低是 low。
    /// maxTokens 是这一轮最多能写多少（想的加答的）。它想的也算在里面，地方不够还按高档去想，正文就写不完
    /// （界面上是「回答写到长度上限停了」），所以按剩下的地方封顶：够大才用高档，不够就自动少想一档。
    /// 门槛照 2026-12-30 在服务器上量的定（一个要动脑的问题，一次想掉：low 约 460、medium 约 1100、high 约 5000、xhigh 约 6700 个 token），
    /// 每档至少留出它自己想的两倍多。</summary>
    internal static string GlimmerEffort(string? effort, int maxTokens = int.MaxValue)
    {
        var want = effort switch { "medium" => 1, "high" => 2, "xhigh" => 3, _ => 0 };
        var room = maxTokens >= GlimmerXhighRoom ? 3 : maxTokens >= GlimmerHighRoom ? 2 : maxTokens >= GlimmerMediumRoom ? 1 : 0;
        return GlimmerEfforts[Math.Min(want, room)];
    }

    private static readonly string[] GlimmerEfforts = ["low", "medium", "high", "xhigh"];
    internal const int GlimmerMediumRoom = 4000, GlimmerHighRoom = 10000, GlimmerXhighRoom = 16000;

    internal static JsonObject BuildBody(string model, IReadOnlyList<AgentMessage> messages, IReadOnlyList<ToolSpec> tools, ToolRoundOptions o, bool qwen = false, bool glimmer = false)
    {
        var msgs = new JsonArray();
        foreach (var m in messages)
        {
            var node = new JsonObject { ["role"] = m.Role, ["content"] = m.Content ?? "" };
            if (m.ToolCalls is { Count: > 0 })
                node["tool_calls"] = new JsonArray(m.ToolCalls.Select(c => (JsonNode)new JsonObject
                {
                    ["id"] = c.Id,
                    ["type"] = "function",
                    ["function"] = new JsonObject { ["name"] = c.Name, ["arguments"] = c.ArgumentsJson }
                }).ToArray());
            if (m.ToolCallId is not null) node["tool_call_id"] = m.ToolCallId;
            msgs.Add(node);
        }
        var body = new JsonObject
        {
            ["model"] = model,
            ["messages"] = msgs,
            ["stream"] = true,
            ["temperature"] = o.Temperature,
            ["max_tokens"] = o.MaxTokens,
            // Qwen 系列：思考开关走对话模板参数（vLLM 认；别家兼容接口一般忽略未知字段）
            ["chat_template_kwargs"] = new JsonObject { ["enable_thinking"] = o.Think }
        };
        if (qwen)
        {
            // 思考强度：Qwen3.8 的对话模板认 reasoning_effort（low / medium / xhigh），vLLM 官方说明是放在 chat_template_kwargs 里
            if (o.Think && !string.IsNullOrEmpty(o.Effort)) body["chat_template_kwargs"]!["reasoning_effort"] = o.Effort;
            if (o.TopP is { } p) body["top_p"] = p;
            if (o.TopK is { } k) body["top_k"] = k;
            if (o.PresencePenalty is { } pp) body["presence_penalty"] = pp;
        }
        // 本地模型服务（vLLM）：让它把用量报出来，而且边写边报（continuous_usage_stats），界面上的 token 数才能跟着跳。
        // 在线接口不带：各家认不认这两个参数不一样，带了可能整个请求被拒
        if (qwen || glimmer)
            body["stream_options"] = new JsonObject { ["include_usage"] = true, ["continuous_usage_stats"] = true };
        if (glimmer)
        {
            // Muse Glimmer 1.5：思考强度是请求里的 reasoning_effort（low / medium / high / xhigh），不带的话它按最高的 xhigh 想；
            // 没有「不思考」这一档，快速档给最低的 low。它的对话模板不认 enable_thinking。
            // 采样按 Meta 模型说明里建议的（top_p 0.95、top_k 64），不用 Qwen 那一组
            body.Remove("chat_template_kwargs");
            body.Remove("presence_penalty");
            body["reasoning_effort"] = GlimmerEffort(o.Think ? o.Effort : null, o.MaxTokens);
            // 调用方要的是「不思考、短回答」（交付前自查、开工前判断、整理资料这类只给几百个 token 的快速调用）：
            // 它没有「不思考」，最低档也要想掉几百个（量过：86 到 457），想的又算在回答长度里，不多留的话答案（常常是一段 JSON）会被挤掉半截。
            // 所以回答上限小的多留 1500；上限本来就大的（正式回答那几轮）不动，免得超出上下文
            if (!o.Think && o.MaxTokens < 4000) body["max_tokens"] = o.MaxTokens + 1500;
            body["top_p"] = 0.95;
            body["top_k"] = 64;
        }
        if (tools.Count > 0)
        {
            body["tools"] = new JsonArray(tools.Select(t => (JsonNode)new JsonObject
            {
                ["type"] = "function",
                ["function"] = new JsonObject
                {
                    ["name"] = t.Name,
                    ["description"] = t.Description,
                    ["parameters"] = JsonSerializer.SerializeToNode(t.Parameters)
                }
            }).ToArray());
            body["tool_choice"] = o.AllowTools ? "auto" : "none";
        }
        return body;
    }

    private static bool LooksLikeToolsUnsupported(string err)
        => err.Contains("tool", StringComparison.OrdinalIgnoreCase)
           && (err.Contains("auto", StringComparison.OrdinalIgnoreCase) || err.Contains("parser", StringComparison.OrdinalIgnoreCase)
               || err.Contains("not supported", StringComparison.OrdinalIgnoreCase));

    private static string Trim(string s, int max) => s.Length <= max ? s : s[..max] + "…";

    /// <summary>把流式分片拼回完整的一轮：正文、工具调用（名字和参数是分片到的，按 index 归位）。</summary>
    internal sealed class StreamAccumulator
    {
        private readonly StringBuilder _content = new();
        private readonly SortedDictionary<int, (string? Id, StringBuilder Name, StringBuilder Args)> _calls = new();
        private string? _finish;
        private readonly StringBuilder _reasoning = new();
        private double _thinkEnd;
        private readonly HashSet<int> _touched = [];
        private int _prompt, _completion;

        /// <summary>到现在写了多少个 token（想的加答的）。模型服务没报用量时是 0。</summary>
        public int CompletionTokens => _completion;

        /// <summary>上次取过之后参数有新内容的调用：编号、工具名、到目前为止的参数（半截的）。
        /// 模型服务没给编号的，这里先补一个——之后就一直用它，边写边显示的卡片和最后执行时对得上。</summary>
        public List<(string Id, string Name, string Args)> TakeTouched()
        {
            var list = new List<(string, string, string)>();
            foreach (var index in _touched)
            {
                var slot = _calls[index];
                if (slot.Name.Length == 0) continue;
                if (slot.Id is null) { slot.Id = "call_" + Guid.NewGuid().ToString("N")[..12]; _calls[index] = slot; }
                list.Add((slot.Id, slot.Name.ToString(), slot.Args.ToString()));
            }
            _touched.Clear();
            return list;
        }

        /// <summary>吃一条 data: 负载，返回这一条里的正文增量（没有为 null）。at：从发出请求到现在的秒数，用来算想了多久。</summary>
        public string? Feed(string json, double at = 0)
        {
            try
            {
                using var doc = JsonDocument.Parse(json);
                // 用量：边写边报时每一片都带；只在最后报的，是末尾那一片（choices 是空的，所以要在下面那行之前读）
                if (doc.RootElement.TryGetProperty("usage", out var usage) && usage.ValueKind == JsonValueKind.Object)
                {
                    // 先看是不是数字：不是数字（null、字符串）时 TryGetInt32 不是返回 false 而是直接抛错，整轮回答会跟着断
                    if (usage.TryGetProperty("prompt_tokens", out var pt) && pt.ValueKind == JsonValueKind.Number && pt.TryGetInt32(out var p) && p > 0) _prompt = p;
                    if (usage.TryGetProperty("completion_tokens", out var ctk) && ctk.ValueKind == JsonValueKind.Number && ctk.TryGetInt32(out var cn) && cn > _completion) _completion = cn;
                }
                if (!doc.RootElement.TryGetProperty("choices", out var choices) || choices.GetArrayLength() == 0) return null;
                var choice = choices[0];
                if (choice.TryGetProperty("finish_reason", out var fr) && fr.ValueKind == JsonValueKind.String)
                    _finish = fr.GetString();
                if (!choice.TryGetProperty("delta", out var delta)) return null;
                // 推理解析器把思考过程单独放在 reasoning_content（新版 vLLM 叫 reasoning）
                foreach (var key in new[] { "reasoning_content", "reasoning" })
                    if (delta.TryGetProperty(key, out var r) && r.ValueKind == JsonValueKind.String && r.GetString() is { Length: > 0 } rs)
                    {
                        if (_reasoning.Length < 20000) _reasoning.Append(rs);
                        _thinkEnd = at;
                        break;
                    }
                if (delta.TryGetProperty("tool_calls", out var tcs) && tcs.ValueKind == JsonValueKind.Array)
                {
                    foreach (var tc in tcs.EnumerateArray())
                    {
                        var index = tc.TryGetProperty("index", out var ix) && ix.TryGetInt32(out var i) ? i : _calls.Count;
                        if (!_calls.TryGetValue(index, out var slot)) slot = (null, new StringBuilder(), new StringBuilder());
                        // 编号只认第一次给的（边写边显示时已经用上了，后面再给的不换）
                        if (slot.Id is null && tc.TryGetProperty("id", out var id) && id.ValueKind == JsonValueKind.String && id.GetString() is { Length: > 0 } ids) slot.Id = ids;
                        if (tc.TryGetProperty("function", out var fn))
                        {
                            if (fn.TryGetProperty("name", out var n) && n.ValueKind == JsonValueKind.String) slot.Name.Append(n.GetString());
                            if (fn.TryGetProperty("arguments", out var a) && a.ValueKind == JsonValueKind.String && a.GetString() is { Length: > 0 } piece)
                            {
                                slot.Args.Append(piece);
                                _touched.Add(index);
                            }
                        }
                        _calls[index] = slot;
                    }
                }
                if (delta.TryGetProperty("content", out var c) && c.ValueKind == JsonValueKind.String)
                {
                    var t = c.GetString();
                    if (!string.IsNullOrEmpty(t)) { _content.Append(t); return t; }
                }
                return null;
            }
            catch (JsonException) { return null; }
        }

        public ToolRoundResult Result() => new(
            _content.ToString(),
            _calls.Values.Where(v => v.Name.Length > 0)
                .Select((v, i) => new ToolCall(v.Id ?? $"call_{i}", v.Name.ToString(), v.Args.Length == 0 ? "{}" : v.Args.ToString()))
                .ToList(),
            _finish, _reasoning.Length > 0 ? _reasoning.ToString() : null, _thinkEnd, _prompt, _completion);
    }
}
