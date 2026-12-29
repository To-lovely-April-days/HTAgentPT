namespace HT.Agent.Application.Abstractions;

/// <summary>对话模型客户端（表 8-2：OpenAI 兼容接口，地址与模型名可配置，须支持流式）。</summary>
public interface IChatModelClient
{
    /// <summary>流式生成。返回增量文本片段。</summary>
    IAsyncEnumerable<string> StreamAsync(IReadOnlyList<ChatTurn> messages, CancellationToken ct = default);
    Task<string> CompleteAsync(IReadOnlyList<ChatTurn> messages, CancellationToken ct = default);
}

public record ChatTurn(string Role, string Content);

/// <summary>看图客户端：OpenAI 兼容的图片输入（image_url，data URL）。模型不收图时抛 VisionUnavailableException。</summary>
public interface IVisionClient
{
    Task<string> DescribeAsync(byte[] image, string contentType, string instruction, CancellationToken ct = default);

    /// <summary>看着图答一句：system 是规矩，user 是这一次要它做的事，maxTokens 是回话最长多少（电脑助手每一步用）。
    /// 没有自己实现的（测试里的替身）就把两段并起来交给 DescribeAsync。</summary>
    Task<string> AskAsync(byte[] image, string contentType, string system, string user, int maxTokens, CancellationToken ct = default)
        => DescribeAsync(image, contentType, system + "\n\n" + user, ct);
}

/// <summary>看图走不通（模型不收图、接口不在）。调用方据此停掉这一批，不让解析失败。</summary>
public class VisionUnavailableException(string message, Exception? inner = null) : Exception(message, inner);

/// <summary>向量化模型客户端（表 8-2：批量向量化，批大小可配置）。
/// 向量与模型标签在同一次调用内返回：标签在调用开始时定格，避免配置切换瞬间
/// 产生打错标签的向量——标签是 FR-2.2 向量可复用性判定的依据，错标比缺标更糟。</summary>
public interface IEmbeddingClient
{
    Task<EmbeddingBatch> EmbedAsync(IReadOnlyList<string> texts, CancellationToken ct = default);

    /// <summary>当前配置下将会打在分块上的模型标签（与 EmbeddingBatch.ModelTag 同一口径）。
    /// 一致性哨兵与重建判定必须用这个，而不是裸模型名——标签含维度（如 bge-m3@1024），
    /// 拿裸名对比会把一致的库判成全量不一致。</summary>
    Task<string> CurrentTagAsync(CancellationToken ct = default);
}

public record EmbeddingBatch(IReadOnlyList<float[]> Vectors, string ModelTag);

/// <summary>重排序模型客户端（表 8-2：输入查询与候选分块，返回相关度分值）。</summary>
public interface IRerankClient
{
    Task<IReadOnlyList<double>> ScoreAsync(string query, IReadOnlyList<string> passages, CancellationToken ct = default);
}

/// <summary>文档解析引擎客户端（表 8-2：输入文件，输出结构化文本与位置信息）。
/// 引擎不可用时抛 ParserUnavailableException，任务置等待而非失败（10.3）。</summary>
public interface IDocumentParserClient
{
    Task<ParsedDocument> ParseAsync(Stream file, string fileName, string contentType, CancellationToken ct = default);
}

/// <summary>解析结果：保留章节层级、表格结构与页码位置（FR-1.3）。
/// Images 为引擎抽取的图片本体（含表格截图）——来源标注要能把图直接放出来（FR-4.9），
/// 只留题注文字不够。演示/通用引擎给不出图片时为空。</summary>
public record ParsedDocument(IReadOnlyList<ParsedBlock> Blocks, IReadOnlyList<ParsedImage>? Images = null);

/// <summary>解析抽取的图片：字节、建议文件名与类型、题注、页码（1 起）与位置框。</summary>
public record ParsedImage(byte[] Bytes, string FileName, string ContentType, string? Caption, int? PageNo, string? Bbox);

/// <summary>解析出的结构块。Kind：heading / paragraph / table_row / table。Level 仅标题有效。</summary>
public record ParsedBlock(string Kind, string Text, int? Level, int? PageNo, string? Bbox, string? TableHeader);

/// <summary>引擎不可用（连接失败、超时耗尽）。区别于内容性失败（文件损坏、格式不支持）。</summary>
public class ParserUnavailableException(string message, Exception? inner = null) : Exception(message, inner);

/// <summary>内容性解析失败，携带具体原因（FR-1.7：不得仅显示失败二字）。</summary>
public class ParseContentException(string reason) : Exception(reason)
{
    public string Reason => Message;
}
