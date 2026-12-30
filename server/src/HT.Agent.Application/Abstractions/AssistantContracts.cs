namespace HT.Agent.Application.Abstractions;

/// <summary>会调用工具的对话模型（OpenAI 兼容 tools / tool_calls）。
/// 通用助手用它：模型自己决定查什么、查几次，系统只执行它要的工具并把结果交回去。</summary>
public interface IToolChatClient
{
    /// <summary>流式跑一轮。正文增量随到随出（OnText），工具调用在流结束时一次给全。
    /// tools 为空或 allowTools=false 时模型只能直接回答。</summary>
    Task<ToolRoundResult> RunRoundAsync(IReadOnlyList<AgentMessage> messages, IReadOnlyList<ToolSpec> tools,
        ToolRoundOptions options, Func<string, Task>? onText, CancellationToken ct = default);
}

/// <summary>一轮的参数。Effort：思考强度（low / medium / xhigh，空=模型默认）；TopP/TopK/PresencePenalty 空=不传、用模型服务的默认。
/// OnToolDraft：工具调用的参数还在一段段写来时，每来一段就报一次（调用编号、工具名、到目前为止的参数原文，可能是半截 JSON）——
/// 回答卡片据此边写边显示。不需要的传空。
/// OnTokens：这一轮到现在写了多少个 token（想的加答的，模型服务报的数），写的过程中隔一会儿报一次、写完再报一次。
/// 模型服务不报用量的（在线接口）不会调。不需要的传空。</summary>
public record ToolRoundOptions(bool AllowTools = true, bool Think = false, int MaxTokens = 4096, double Temperature = 0.2,
    string? Effort = null, double? TopP = null, int? TopK = null, double? PresencePenalty = null,
    Func<string, string, string, Task>? OnToolDraft = null, Func<int, Task>? OnTokens = null);

/// <summary>一个工具的说明：名字、给模型看的用途说明、参数的 JSON Schema。</summary>
public record ToolSpec(string Name, string Description, object Parameters);

public record ToolCall(string Id, string Name, string ArgumentsJson)
{
    /// <summary>界面上这一步的编号：回合循环执行工具时带上，做得久的工具（做 PPT）用它在同一行上更新进度。不存、不发给模型。</summary>
    [System.Text.Json.Serialization.JsonIgnore]
    public string? StepId { get; init; }
}

/// <summary>对话里的一条：system / user / assistant（可带工具调用）/ tool（某次调用的结果）。</summary>
public record AgentMessage(string Role, string? Content, IReadOnlyList<ToolCall>? ToolCalls = null, string? ToolCallId = null);

/// <summary>FinishReason=length：写到上限停了。Reasoning：模型的思考过程（推理解析器分出来的那部分）；ThinkSeconds：从发出到想完用了多久。
/// PromptTokens / CompletionTokens：这一轮读进去、写出来各多少个 token（模型服务报的；不报用量的是 0）。写出来的含它想的。</summary>
public record ToolRoundResult(string Content, IReadOnlyList<ToolCall> ToolCalls, string? FinishReason, string? Reasoning = null, double ThinkSeconds = 0,
    int PromptTokens = 0, int CompletionTokens = 0);

/// <summary>按模型自己的分词器准确算一次输入有多少 token（vLLM 的 /tokenize）。
/// 粗估在表格、代码、英文多的时候会偏少，快满时按准确数算，免得发过去被拒。算不了（在线接口、老版本）返回 null。</summary>
public interface ITokenCounter
{
    Task<TokenCount?> CountAsync(IReadOnlyList<AgentMessage> messages, IReadOnlyList<ToolSpec> tools, bool think, CancellationToken ct = default);
}

/// <summary>Tokens：这些消息（IncludesTools 时连工具清单）套上对话模板后的 token 数；ContextTokens：模型服务的上下文上限（报不出来为 0）。</summary>
public record TokenCount(int Tokens, bool IncludesTools, int ContextTokens);

/// <summary>模型端不支持工具调用（vLLM 没开 --enable-auto-tool-choice 之类）。调用方据此退回老问答流程。</summary>
public class ToolCallingUnavailableException(string message, Exception? inner = null) : Exception(message, inner);

/// <summary>模型服务卡住了：等了好几分钟一个字都没来（显卡出问题、服务假死）。回合循环当成临时故障，等一会儿重试。</summary>
public class ModelStalledException(string message) : TimeoutException(message);

/// <summary>模型服务出的错是不是临时的（等一会儿再发多半就好）：服务重启连不上、5xx、限流、连接被重置、流中途断了、卡住没响应。
/// 400 这类是发的内容有问题，重试也一样，不算。</summary>
public static class ModelErrors
{
    public static bool IsTransient(Exception ex, CancellationToken ct) => !ct.IsCancellationRequested && ex switch
    {
        ContextOverflowException => false,
        ModelStalledException => true,
        HttpRequestException h => h.StatusCode is null || (int)h.StatusCode >= 500 || h.StatusCode == System.Net.HttpStatusCode.TooManyRequests,
        IOException => true,
        TimeoutException => true,
        OperationCanceledException => true,   // 不是用户取消的取消：超时
        _ => false,
    };
}

/// <summary>发过去的内容超出了模型服务的上下文长度（vLLM 返回 400 并报出上限和这次实际有多少）。
/// 回合循环据此按实际数字重估、把早先的内容压短再发一次。数字报不出来时为 0。</summary>
public class ContextOverflowException(string message, int contextTokens, int promptTokens)
    : HttpRequestException(message, null, System.Net.HttpStatusCode.BadRequest)
{
    public int ContextTokens { get; } = contextTokens;
    public int PromptTokens { get; } = promptTokens;

    /// <summary>认出模型服务报的「超出上下文」，取出上限和这次的输入长度。不是这类错误返回 null。</summary>
    public static ContextOverflowException? TryParse(string error)
    {
        if (!System.Text.RegularExpressions.Regex.IsMatch(error, @"maximum context length|context length exceeded|context_length_exceeded|too many tokens|exceeds? the (?:model'?s? )?(?:maximum )?context", System.Text.RegularExpressions.RegexOptions.IgnoreCase))
            return null;
        static int Num(string s, string pattern)
            => System.Text.RegularExpressions.Regex.Match(s, pattern, System.Text.RegularExpressions.RegexOptions.IgnoreCase) is { Success: true } m && int.TryParse(m.Groups[1].Value, out var n) ? n : 0;
        return new ContextOverflowException($"超出模型上下文长度：{(error.Length > 300 ? error[..300] : error)}",
            Num(error, @"maximum context length is (\d+)"), Num(error, @"(?:prompt contains|messages resulted in) (?:at least )?(\d+)"));
    }
}

/// <summary>通用助手的一份依据（可被回答引用的最小单位）：资料切块、台账记录或对话附件片段。
/// N 是这次回答里的编号，回答写 [N]，右侧参考资料按 N 对应。</summary>
public record EvidenceItem(
    int N,
    string Kind,                // doc | ledger | attachment | price | web | reg | mcp（通过 MCP 接入的外部系统）
    string Title,               // 文件标题 / 台账项目 / 附件名
    string Text,                // 切块全文（给模型看的、也给人看的）
    Guid? DocId = null,
    long? ChunkId = null,
    string? Section = null,
    int? PageNo = null,
    string? DocCategory = null,
    string? FileName = null,
    string? ProjectNo = null,
    string? Classification = null,
    double? Score = null,
    string? DocRef = null,      // 给模型用的短文档代号（D1、D2…），打开原文时用它
    string? Url = null,         // 网上来的依据：网页地址
    long? PriceId = null);      // 价格库里的一条价格

/// <summary>通用助手：一个问题进来，模型自己决定查什么，回答带编号引用、右侧参考资料和数字核对。</summary>
public interface IAssistantService
{
    /// <summary>事件：meta、step、delta、replace、evidence、verify、done、error。
    /// 模型端不支持工具调用时，在第一条正文之前抛 ToolCallingUnavailableException。</summary>
    IAsyncEnumerable<QaEvent> RunAsync(QaRequest req, Domain.Entities.QaSession session, CancellationToken ct = default);
}
