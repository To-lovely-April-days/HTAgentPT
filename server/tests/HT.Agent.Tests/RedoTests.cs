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

    /// <summary>照「做 PPT」交文件卡的那几行走一遍：查同名的上一版 → 做新卡 → 记下来。</summary>
    private static object MakeCard(Dictionary<string, (int Count, string Draft, object Card)> made, List<object> artifacts, string fileName, int slides, string draft)
    {
        var (replaces, version) = Redo.NewVersion(made, artifacts, fileName);
        var card = new { kind = "file", title = fileName, detail = $"{slides} 页", draft, replaces };
        made[fileName] = (version, draft, card);
        artifacts.Add(card);
        return card;
    }

    [Fact]
    public void 同一问里同名的PPT做了两遍_回答里只留后做的那一份()
    {
        // 用户：「让做一个ppt但是它做了两遍 不同的页数的」——第一遍 10 页，第二遍 12 页，原来两张文件卡都留在回答里
        var made = new Dictionary<string, (int Count, string Draft, object Card)>(StringComparer.OrdinalIgnoreCase);
        var chart = new { kind = "chart", title = "别的卡片" };
        var artifacts = new List<object> { chart };

        dynamic first = MakeCard(made, artifacts, "加氢釜方案.pptx", 10, "f1");
        Assert.Null(first.replaces);
        Assert.Equal(2, artifacts.Count);

        dynamic second = MakeCard(made, artifacts, "加氢釜方案.pptx", 12, "f2");
        Assert.Equal("f1", second.replaces);                 // 界面按这个编号把第一份的卡收掉
        Assert.Equal(2, artifacts.Count);                     // 别的卡片不动，PPT 只留一张
        Assert.Contains(chart, artifacts);
        Assert.DoesNotContain((object)first, artifacts);
        Assert.Contains((object)second, artifacts);
        Assert.Equal(2, made["加氢釜方案.pptx"].Count);

        // 再改一版：换掉的是第二份，不是第一份
        dynamic third = MakeCard(made, artifacts, "加氢釜方案.PPTX", 11, "f3");
        Assert.Equal("f2", third.replaces);
        Assert.Equal(2, artifacts.Count);
        Assert.Equal(3, made["加氢釜方案.pptx"].Count);
    }

    [Fact]
    public void 名字不一样的是两份文件_都留着()
    {
        // 用户要「一份给客户、一份内部汇报」：两份名字不同，谁也不换掉谁
        var made = new Dictionary<string, (int Count, string Draft, object Card)>(StringComparer.OrdinalIgnoreCase);
        var artifacts = new List<object>();
        MakeCard(made, artifacts, "方案（客户版）.pptx", 10, "f1");
        dynamic other = MakeCard(made, artifacts, "方案（内部版）.pptx", 8, "f2");
        Assert.Null(other.replaces);
        Assert.Equal(2, artifacts.Count);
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
