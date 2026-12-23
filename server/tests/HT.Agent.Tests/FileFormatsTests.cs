using System.Text.Json;
using HT.Agent.Application.Logic;
using HT.Agent.Infrastructure.Clients;

namespace HT.Agent.Tests;

public class FileFormatsTests
{
    [Theory]
    [InlineData("支架.SLDPRT", false)]
    [InlineData("总装.sldasm", false)]
    [InlineData("流程.dwg", false)]
    [InlineData("动画.mp4", false)]
    [InlineData("资料.zip", false)]
    [InlineData("说明书.PDF", true)]
    [InlineData("方案.docx", true)]
    [InlineData("老方案.doc", true)]
    [InlineData("照片.jpg", true)]
    [InlineData("没有扩展名", true)]
    public void 读不了的格式只存档(string name, bool readable)
        => Assert.Equal(readable, FileFormats.CanRead(name));

    [Fact]
    public void 正常的文件开头不拦()
    {
        Assert.Null(FileFormats.HeadProblem("a.pdf", "%PDF-1.7"u8));
        Assert.Null(FileFormats.HeadProblem("a.pdf", "\r\n\r\n%PDF-1.4"u8));
        Assert.Null(FileFormats.HeadProblem("a.docx", "PK\u0003\u0004"u8));
        Assert.Null(FileFormats.HeadProblem("a.png", "随便什么"u8));
    }

    [Fact]
    public void 开头对不上时说清怎么办()
    {
        Assert.Contains("0 字节", FileFormats.HeadProblem("a.docx", []));
        Assert.Contains("密码", FileFormats.HeadProblem("a.xlsx", new byte[] { 0xD0, 0xCF, 0x11, 0xE0, 0xA1 }));
        Assert.Contains("6274", FileFormats.HeadProblem("a.pdf", new byte[] { 0x62, 0x74, 0x01 }));
    }

    [Theory]
    [InlineData("a.pdf")]
    [InlineData("a.docx")]
    [InlineData("a.xlsx")]
    public void 加密软件的开头认得出来(string name)
        => Assert.Contains("先解密", FileFormats.HeadProblem(name, new byte[] { 0, 0, 0x5B, 0, 0xE5, 0x8B, 0x87, 0x65, 0xF6 }));

    [Theory]
    [InlineData("""{"status":"failed","error":"整单失败"}""", "整单失败")]
    [InlineData("""{"status":"failed","error":{"code":"x","message":"原因在对象里"}}""", "原因在对象里")]
    [InlineData("""{"status":"failed","error":null,"files":[{"error":{"message":"Unsupported file type"}}]}""", "Unsupported file type")]
    public void MinerU失败原因在哪一层都取得到(string json, string expected)
        => Assert.Equal(expected, MinerUParserClient.FindError(JsonDocument.Parse(json).RootElement));

    [Fact]
    public void MinerU没给原因就是没有()
        => Assert.Null(MinerUParserClient.FindError(JsonDocument.Parse("""{"status":"failed","files":[{}]}""").RootElement));
}
