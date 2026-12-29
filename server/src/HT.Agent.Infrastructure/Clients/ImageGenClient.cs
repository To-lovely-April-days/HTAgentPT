using System.Net;
using System.Text.Json;
using System.Text.Json.Nodes;
using HT.Agent.Application.Abstractions;
using HT.Agent.Domain;

namespace HT.Agent.Infrastructure.Clients;

/// <summary>图像服务（deploy/imagegen/server.py，FLUX.2 klein 4B）的客户端：助手的「画图、改图」工具用。
/// POST /v1/images 发 JSON（要求是英文；改图时带一张 base64 的图），回来是 base64 的 PNG。
/// 地址在后台「系统设置」里填（assistant.image_gen_url，如 http://host.docker.internal:8003）；没填就是没装，助手不给这个工具。</summary>
public class ImageGenClient(IHttpClientFactory http, IRuntimeConfig config)
{
    /// <summary>Unavailable：服务连不上、显存不够这类「这会儿用不了」的；否则是这次请求本身的问题，原话可以交给模型。</summary>
    public class ImageGenException(string message, bool unavailable = false) : Exception(message)
    {
        public bool Unavailable { get; } = unavailable;
    }

    public record Result(IReadOnlyList<byte[]> Images, int Width, int Height, double Seconds);

    /// <summary>后台填的地址（去掉末尾的斜杠）；没填是空串。</summary>
    public async Task<string> BaseAsync(CancellationToken ct) => (await config.GetStringAsync(ConfigKeys.ImageGenUrl, "", ct)).Trim().TrimEnd('/');

    /// <summary>出图。image 不为空就是在这张图上改；width、height 都给才按给的比例出，否则改图跟原图、画图出方图。</summary>
    public async Task<Result> GenerateAsync(string prompt, byte[]? image, int? width, int? height, int count, CancellationToken ct)
    {
        var baseUrl = await BaseAsync(ct);
        if (baseUrl.Length == 0) throw new ImageGenException("没有配置图像服务", unavailable: true);
        var body = new JsonObject { ["prompt"] = prompt, ["n"] = count };
        if (image is not null) body["image"] = Convert.ToBase64String(image);
        if (width is not null && height is not null) { body["width"] = width.Value; body["height"] = height.Value; }
        if (!Uri.TryCreate(baseUrl + "/v1/images", UriKind.Absolute, out var uri) || uri.Scheme is not ("http" or "https"))
            throw new ImageGenException("后台填的图像服务地址不对（要像 http://host.docker.internal:8003 这样）", unavailable: true);
        using var req = new HttpRequestMessage(HttpMethod.Post, uri)
        {
            // 带 Content-Length 发（不用分块），对方是 Python 标准库的小服务
            Content = new StringContent(body.ToJsonString(), System.Text.Encoding.UTF8, "application/json"),
        };
        HttpResponseMessage resp;
        try { resp = await http.CreateClient("imagegen").SendAsync(req, ct); }
        catch (Exception ex) when (ex is HttpRequestException or TaskCanceledException && !ct.IsCancellationRequested)
        {
            throw new ImageGenException("图像服务连不上或者太久没回", unavailable: true);
        }
        using (resp)
        {
            var text = await resp.Content.ReadAsStringAsync(ct);
            JsonNode? r;
            try { r = JsonNode.Parse(text); }
            catch (JsonException) { throw new ImageGenException($"图像服务回的不是 JSON（HTTP {(int)resp.StatusCode}）", unavailable: true); }
            if (!resp.IsSuccessStatusCode)
            {
                var why = r?["error"]?.ToString() ?? $"HTTP {(int)resp.StatusCode}";
                // 400 是这次的要求或图片有问题；别的（503 显存不够、500）算这会儿用不了
                throw new ImageGenException(why, unavailable: resp.StatusCode != HttpStatusCode.BadRequest);
            }
            var images = new List<byte[]>();
            if (r?["images"] is JsonArray arr)
                foreach (var item in arr)
                {
                    var b64 = item?.ToString();
                    if (string.IsNullOrEmpty(b64)) continue;
                    try { images.Add(Convert.FromBase64String(b64)); }
                    catch (FormatException) { /* 这一张坏了就不要 */ }
                }
            if (images.Count == 0) throw new ImageGenException("图像服务没有回图", unavailable: true);
            int Num(string k) => r?[k] is JsonValue v && v.TryGetValue<int>(out var i) ? i : 0;
            var seconds = r?["seconds"] is JsonValue sv && sv.TryGetValue<double>(out var d) ? d : 0;
            return new Result(images, Num("width"), Num("height"), seconds);
        }
    }

    /// <summary>后台工具页上显示「连得上 / 连不上」用。没填地址算连不上。</summary>
    public async Task<bool> HealthyAsync(CancellationToken ct)
    {
        var baseUrl = await BaseAsync(ct);
        if (baseUrl.Length == 0) return false;
        try
        {
            using var cts = CancellationTokenSource.CreateLinkedTokenSource(ct);
            cts.CancelAfter(TimeSpan.FromSeconds(5));
            using var resp = await http.CreateClient("tools").GetAsync(baseUrl + "/healthz", cts.Token);
            return resp.IsSuccessStatusCode;
        }
        catch (Exception ex) when (ex is HttpRequestException or OperationCanceledException or InvalidOperationException or UriFormatException)
        {
            return false;
        }
    }
}
