using HT.Agent.Application.Logic;

namespace HT.Agent.Tests;

/// <summary>不让助手把同一件事做了又做：哪些算「同一段代码改着重跑」、哪些查询重复了不再查。</summary>
public class RedoTests
{
    private const string Model = """
        import cadquery as cq, htcad
        from htcad import place
        D, L = 160, 130
        parts = {
            '筒体': htcad.shell(D, L, 5),
            '下封头': htcad.head(D, 'ellip', up=False, t=5),
            '平盖': place(htcad.head(D + 60, 'flat', t=16), z=L),
            '搅拌电机': place(htcad.motor(60), z=L + 16),
        }
        print(htcad.build('2L桌面反应釜', parts))
        """;

    [Fact]
    public void Same_code_with_a_few_lines_changed_is_the_same_job()
    {
        var revised = Model.Replace("htcad.motor(60)", "htcad.motor(70)").Replace("parts))", "parts, force=True))");
        Assert.True(Redo.SameJob(Redo.Lines(Model), Redo.Lines(revised)));
    }

    [Fact]
    public void Different_code_is_not_the_same_job()
    {
        const string calc = """
            import math
            Q = 3.5
            d = 0.05
            v = Q / 3600 / (math.pi * d ** 2 / 4)
            print('流速', round(v, 2), 'm/s')
            Re = 1000 * v * d / 0.001
            print('Re', round(Re))
            """;
        Assert.False(Redo.SameJob(Redo.Lines(Model), Redo.Lines(calc)));
        // 太短的不比：两行的小计算改个数不算重跑
        Assert.False(Redo.SameJob(Redo.Lines("x = 12345\nprint(x * 2 + 100)"), Redo.Lines("x = 12346\nprint(x * 2 + 100)")));
    }

    [Fact]
    public void Whitespace_only_changes_are_identical_code()
    {
        Assert.Equal(Redo.Squash("a = 1\n\nprint( a )\n"), Redo.Squash("a=1\nprint(a)"));
        Assert.NotEqual(Redo.Squash("a = 1"), Redo.Squash("a = 2"));
    }

    [Fact]
    public void Knows_which_code_is_meant_to_make_a_file()
    {
        Assert.True(Redo.WritesFile(Model));
        Assert.True(Redo.WritesFile("wb.save('out/报价单.xlsx')"));
        Assert.False(Redo.WritesFile("print(1 + 1)"));
    }

    [Fact]
    public void Only_lookups_count_as_repeatable_queries()
    {
        Assert.True(Redo.ReadOnly("search_documents"));
        Assert.True(Redo.ReadOnly("web_search"));
        Assert.False(Redo.ReadOnly("run_python"));
        Assert.False(Redo.ReadOnly("browser_act"));
        Assert.False(Redo.ReadOnly("show_block"));
    }
}
