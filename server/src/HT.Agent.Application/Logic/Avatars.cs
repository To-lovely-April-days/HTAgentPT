using System.Diagnostics.CodeAnalysis;
using System.Security.Cryptography;
using System.Text;

namespace HT.Agent.Application.Logic;

/// <summary>头像：从钉钉同步来的是一个图片地址。服务器第一次用到时下载存一份（缓存），网页从自己服务器取，不直接连钉钉。
/// 取头像的地址里带着「谁 + 头像地址的指纹」：头像在钉钉里换了，地址就跟着变，浏览器和服务器存的旧图自然不再用。
/// 这里只放判断和地址的算法，不碰外部服务。</summary>
public static class Avatars
{
    /// <summary>只认钉钉自己放图片的那几个站（https）。别的地址不去下载。</summary>
    private static readonly string[] Hosts = ["dingtalk.com", "dingtalkcdn.com", "alicdn.com"];

    /// <summary>单张头像最大多少字节（超过的不存）。</summary>
    public const int MaxBytes = 2 * 1024 * 1024;

    /// <summary>这个地址能不能当头像用：https，而且是钉钉放图片的站。</summary>
    public static bool Usable([NotNullWhen(true)] string? url)
    {
        if (string.IsNullOrWhiteSpace(url) || !Uri.TryCreate(url.Trim(), UriKind.Absolute, out var u)) return false;
        if (u.Scheme != Uri.UriSchemeHttps) return false;
        return Hosts.Any(h => u.Host.Equals(h, StringComparison.OrdinalIgnoreCase) || u.Host.EndsWith("." + h, StringComparison.OrdinalIgnoreCase));
    }

    /// <summary>头像的编号：账号编号 + 头像地址的指纹（16 位）。没有头像、地址不能用的返回 null。</summary>
    public static string? Token(Guid userId, string? url)
    {
        if (!Usable(url)) return null;
        var hash = Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(url.Trim())))[..16];
        return $"{userId:N}-{hash}";
    }

    /// <summary>网页取这个人头像的地址（/api/avatars/编号）。没有头像返回 null，网页显示默认的。</summary>
    public static string? Path(Guid userId, string? url) => Token(userId, url) is { } t ? "/api/avatars/" + t : null;

    /// <summary>缓存的图片存在哪。</summary>
    public static string Key(string token) => "avatars/" + token;

    /// <summary>从编号里取出是谁的头像。编号写得不对（不是 32 位账号编号 + 横线 + 16 位指纹）返回 false。</summary>
    public static bool TryUser(string? token, out Guid userId)
    {
        userId = Guid.Empty;
        if (token is null || token.Length != 49 || token[32] != '-') return false;
        if (!token.AsSpan(33).ToString().All(Uri.IsHexDigit)) return false;
        return Guid.TryParseExact(token[..32], "N", out userId);
    }

    /// <summary>看文件开头认图片类型（jpg、png、gif、webp）；不是图片返回 null。下载来的东西先过这一关才存。</summary>
    public static string? ImageType(ReadOnlySpan<byte> head)
    {
        if (head.Length >= 3 && head[0] == 0xFF && head[1] == 0xD8 && head[2] == 0xFF) return "image/jpeg";
        if (head.Length >= 8 && head[0] == 0x89 && head[1] == 0x50 && head[2] == 0x4E && head[3] == 0x47) return "image/png";
        if (head.Length >= 6 && head[0] == 0x47 && head[1] == 0x49 && head[2] == 0x46 && head[3] == 0x38) return "image/gif";
        if (head.Length >= 12 && head[0] == 0x52 && head[1] == 0x49 && head[2] == 0x46 && head[3] == 0x46
            && head[8] == 0x57 && head[9] == 0x45 && head[10] == 0x42 && head[11] == 0x50) return "image/webp";
        return null;
    }
}
