using HT.Agent.Application.Logic;

namespace HT.Agent.Tests;

public class CodeFixTests
{
    private const string Code = """
        import openpyxl
        wb = openpyxl.Workbook(); ws = wb.active
        for c in 'ABC': ws.cell(2, c).value = 1
        wb.save('out/a.xlsx')
        """;

    [Fact]
    public void 按改动套回原代码()
    {
        var reply = """
            改一处：
            <<<<<<< 原
            for c in 'ABC': ws.cell(2, c).value = 1
            =======
            for c in 'ABC': ws[f'{c}2'].value = 1
            >>>>>>> 新
            """;
        var fixedCode = CodeFix.Apply(Code, reply);
        Assert.NotNull(fixedCode);
        Assert.Contains("ws[f'{c}2']", fixedCode);
        Assert.Contains("wb.save('out/a.xlsx')", fixedCode);
        Assert.DoesNotContain("ws.cell(2, c)", fixedCode);
    }

    [Fact]
    public void 多处改动都套上()
    {
        var reply = "<<<<<<< 原\nimport openpyxl\n=======\nimport openpyxl, os\n>>>>>>> 新\n<<<<<<< 原\nwb.save('out/a.xlsx')\n=======\nos.makedirs('out', exist_ok=True)\nwb.save('out/a.xlsx')\n>>>>>>> 新";
        var fixedCode = CodeFix.Apply(Code, reply)!;
        Assert.StartsWith("import openpyxl, os", fixedCode);
        Assert.Contains("os.makedirs", fixedCode);
    }

    [Fact]
    public void 给整段新代码也行()
    {
        var fixedCode = CodeFix.Apply(Code, "```python\nprint(1)\n```");
        Assert.Equal("print(1)", fixedCode);
    }

    [Theory]
    [InlineData("改不了")]
    [InlineData("")]
    [InlineData("<<<<<<< 原\nws.cell(9, 9)\n=======\nws['A1']\n>>>>>>> 新")]   // 原样那几行代码里没有：套不上
    public void 套不上就不改(string reply) => Assert.Null(CodeFix.Apply(Code, reply));

    [Fact]
    public void 改完和原来一样算没改()
        => Assert.Null(CodeFix.Apply(Code, "```python\n" + Code + "\n```"));

    [Theory]
    [InlineData("TypeError: '<' not supported", true)]
    [InlineData("运行超过 30 秒，被停掉了", false)]
    [InlineData(null, false)]
    [InlineData("", false)]
    public void 哪些错值得自动改(string? error, bool worth) => Assert.Equal(worth, CodeFix.Worth(error));

    [Fact]
    public void 告诉助手改了哪几行()
    {
        var d = CodeFix.Diff("a = 1\nb = a + '1'\nprint(b)", "a = 1\nb = a + 1\nprint(b)");
        Assert.Equal("- b = a + '1'\n+ b = a + 1", d);
    }
}
