using HT.Agent.Application.Logic;
using HT.Agent.Infrastructure.Clients;

namespace HT.Agent.Tests;

/// <summary>头像：哪些地址能用、取头像的编号怎么算和怎么认、下载来的是不是图片；钉钉人员里的头像读不读得到。</summary>
public class AvatarsTests
{
    private static readonly Guid Who = Guid.Parse("0f8fad5b-d9cb-469f-a165-70867728950e");
    private const string Url = "https://static-legacy.dingtalk.com/media/lADPD3lGs_abc_640_640.jpg";

    [Theory]
    [InlineData("https://static-legacy.dingtalk.com/media/a.jpg", true)]
    [InlineData("https://dingtalk.com/a.jpg", true)]
    [InlineData("http://static-legacy.dingtalk.com/media/a.jpg", false)]   // 不是 https
    [InlineData("https://evil-dingtalk.com/a.jpg", false)]                  // 只是名字像
    [InlineData("https://127.0.0.1/a.jpg", false)]
    [InlineData("", false)]
    [InlineData(null, false)]
    public void Only_dingtalk_https_addresses_are_usable(string? url, bool ok) => Assert.Equal(ok, Avatars.Usable(url));

    [Fact]
    public void Token_names_the_user_and_changes_with_the_picture()
    {
        var token = Avatars.Token(Who, Url)!;
        Assert.Equal(49, token.Length);
        Assert.StartsWith(Who.ToString("N") + "-", token);
        Assert.Equal(token, Avatars.Token(Who, " " + Url + " "));                       // 前后空格不算换了头像
        Assert.NotEqual(token, Avatars.Token(Who, Url.Replace("abc", "xyz")));           // 换了头像，编号跟着变
        Assert.Equal("/api/avatars/" + token, Avatars.Path(Who, Url));
        Assert.Null(Avatars.Token(Who, null));
        Assert.Null(Avatars.Path(Who, "http://example.com/a.jpg"));
    }

    [Fact]
    public void Token_gives_back_the_user()
    {
        Assert.True(Avatars.TryUser(Avatars.Token(Who, Url), out var id));
        Assert.Equal(Who, id);
        Assert.False(Avatars.TryUser("not-a-token", out _));
        Assert.False(Avatars.TryUser(Who.ToString("N") + "-zzzzzzzzzzzzzzzz", out _));   // 指纹不是十六进制
        Assert.False(Avatars.TryUser(Who.ToString("N") + "/../../etc/passwd..", out _));
        Assert.False(Avatars.TryUser(null, out _));
    }

    [Fact]
    public void Only_real_pictures_are_kept()
    {
        Assert.Equal("image/jpeg", Avatars.ImageType(new byte[] { 0xFF, 0xD8, 0xFF, 0xE0, 0, 0 }));
        Assert.Equal("image/png", Avatars.ImageType(new byte[] { 0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A }));
        Assert.Equal("image/webp", Avatars.ImageType("RIFF\0\0\0\0WEBPVP8 "u8.ToArray()));
        Assert.Null(Avatars.ImageType("<html>not found</html>"u8.ToArray()));
        Assert.Null(Avatars.ImageType(Array.Empty<byte>()));
    }

    [Fact]
    public void DingTalk_person_carries_the_avatar()
    {
        using var doc = System.Text.Json.JsonDocument.Parse("""
            {"has_more":false,"list":[
              {"userid":"u1","name":"林致远","title":"工艺工程师","dept_id_list":[2],"avatar":"https://static-legacy.dingtalk.com/media/a.jpg"},
              {"userid":"u2","name":"苏婉清","dept_id_list":[2],"avatar":""}]}
            """);
        var (list, _) = DingTalkClient.ParseUserPage(doc.RootElement);
        Assert.Equal("https://static-legacy.dingtalk.com/media/a.jpg", list[0].Avatar);
        Assert.Null(list[1].Avatar);   // 没设头像
    }
}
