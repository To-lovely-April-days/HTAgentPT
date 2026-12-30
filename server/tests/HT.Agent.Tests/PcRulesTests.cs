using HT.Agent.Application.Logic;
using Xunit;

namespace HT.Agent.Tests;

/// <summary>电脑助手的纯逻辑：模型的回话读成一步、哪些要先问、哪些不替用户做、按键的写法。</summary>
public class PcRulesTests
{
    [Fact]
    public void 读得懂各种动作()
    {
        var click = PcRules.Parse("{\"say\":\"点「保存」按钮\",\"action\":\"click\",\"x\":512,\"y\":88}");
        Assert.NotNull(click);
        Assert.Equal("click", click!.Kind);
        Assert.Equal(512, click.X);
        Assert.Equal(88, click.Y);

        var typed = PcRules.Parse("```json\n{\"say\":\"填数量\",\"action\":\"type\",\"text\":\"12\",\"enter\":true}\n```");
        Assert.Equal("type", typed!.Kind);
        Assert.Equal("12", typed.Text);
        Assert.True(typed.Enter);

        var key = PcRules.Parse("好的。{\"say\":\"保存文件\",\"action\":\"key\",\"keys\":\"Ctrl + S\"}");
        Assert.Equal("key", key!.Kind);
        Assert.Equal(new[] { "ctrl", "s" }, PcRules.NormalizeKeys(key.Keys)!);

        var scroll = PcRules.Parse("{\"action\":\"scroll\",\"direction\":\"up\",\"amount\":\"4\"}");
        Assert.Equal("up", scroll!.Direction);
        Assert.Equal(4, scroll.Amount);
        Assert.Equal(500, scroll.X);        // 没写在哪里滚，就在屏幕中间

        // 要打的字原样留着：开头的缩进、结尾的换行都不能丢
        Assert.Equal("    return 1\n", PcRules.Parse("{\"action\":\"type\",\"text\":\"    return 1\\n\"}")!.Text);

        Assert.Equal("done", PcRules.Parse("{\"action\":\"done\",\"text\":\"表存好了\"}")!.Kind);
        Assert.Equal("double", PcRules.Parse("{\"action\":\"double_click\",\"x\":10.4,\"y\":\"20\"}")!.Kind);
    }

    [Theory]
    [InlineData("")]
    [InlineData("我觉得应该点保存")]
    [InlineData("{\"action\":\"click\"}")]                                  // 点哪里没写
    [InlineData("{\"action\":\"click\",\"x\":1400,\"y\":88}")]              // 出了 0–1000
    [InlineData("{\"action\":\"type\",\"text\":\"\"}")]
    [InlineData("{\"action\":\"key\",\"keys\":\"ctrl+alt+shift+win+s\"}")]
    [InlineData("{\"action\":\"key\",\"keys\":\"s+ctrl\"}")]                // 修饰键要在前面
    [InlineData("{\"action\":\"fly\"}")]
    public void 读不懂的不执行(string reply) => Assert.Null(PcRules.Parse(reply));

    [Theory]
    [InlineData("点「发送」按钮", "click", "", false, true)]
    [InlineData("点「删除」", "click", "", false, true)]
    [InlineData("点「保存」按钮", "click", "", false, false)]
    [InlineData("按回车发送消息", "key", "enter", false, true)]
    [InlineData("删掉选中的文件", "key", "delete", false, true)]
    [InlineData("关掉这个窗口", "key", "alt+f4", false, true)]
    [InlineData("保存文件", "key", "ctrl+s", false, false)]
    [InlineData("在聊天框里写要发送的话", "type", "", false, false)]         // 只是打字，没按回车
    [InlineData("写好并发送", "type", "", true, true)]
    public void 要紧的动作先问(string say, string kind, string keys, bool enter, bool expect)
        => Assert.Equal(expect, PcRules.NeedsConfirm(new PcRules.Step(kind, say, 500, 500, kind == "type" ? "你好" : "", keys, "down", 3, enter)));

    [Fact]
    public void 密码不代填()
    {
        Assert.True(PcRules.IsSecretTyping(new PcRules.Step("type", "填登录密码", -1, -1, "abc", "", "down", 3, false)));
        Assert.False(PcRules.IsSecretTyping(new PcRules.Step("type", "填客户名称", -1, -1, "abc", "", "down", 3, false)));
        Assert.False(PcRules.IsSecretTyping(new PcRules.Step("click", "点密码框", 10, 10, "", "", "down", 3, false)));
    }

    [Fact]
    public void 差一点点的点算同一处()
    {
        var a = new PcRules.Step("click", "点保存", 512, 88, "", "", "down", 3, false);
        Assert.Equal(PcRules.Signature(a), PcRules.Signature(a with { X = 515, Y = 90, Say = "再点一次保存" }));
        Assert.NotEqual(PcRules.Signature(a), PcRules.Signature(a with { X = 700 }));
    }

    [Fact]
    public void 步骤多了只带最近的()
    {
        var history = Enumerable.Range(1, 30).Select(i => $"第{i}步").ToList();
        var prompt = PcRules.StepPrompt("把表存成 PDF", history, keep: 16);
        Assert.Contains("共 30 步，前面 14 步略", prompt);
        Assert.DoesNotContain("14. 第14步", prompt);
        Assert.Contains("15. 第15步", prompt);
        Assert.Contains("30. 第30步", prompt);
        Assert.Contains("还没有做任何一步", PcRules.StepPrompt("x", []));
    }

    [Fact]
    public void 长段字切成小段_连起来不变_尽量在换行后断()
    {
        var code = string.Join("\n", Enumerable.Range(1, 60).Select(i => $"line {i}: " + new string('x', i % 37)));
        var parts = PcRules.TypeChunks(code, 200);
        Assert.True(parts.Count > 5);
        Assert.Equal(code, string.Concat(parts));
        Assert.All(parts, p => Assert.InRange(p.Length, 1, 200));
        Assert.All(parts.SkipLast(1), p => Assert.EndsWith("\n", p));       // 每行都不到一百个字，所以每段都断在换行后

        Assert.Equal(new[] { "短的不切" }, PcRules.TypeChunks("短的不切"));
        Assert.Empty(PcRules.TypeChunks(""));
        Assert.Equal("a\nb", string.Concat(PcRules.TypeChunks("a\r\nb")));   // \r\n 统一成 \n

        // 没有换行的一长串：按个数切；表情这类占两个位置的字不从中间切开
        var faces = string.Concat(Enumerable.Repeat("😀", 150));
        var cut = PcRules.TypeChunks(faces, 201);
        Assert.Equal(faces, string.Concat(cut));
        Assert.All(cut, p => Assert.False(char.IsHighSurrogate(p[^1])));
    }

    [Theory]
    [InlineData("{\"say\":\"写代码\",\"action\":\"type\",\"text\":\"def main():\\n    print(", true)]
    [InlineData("```json\n{\"say\":\"写代码\",\"action\":\"type\",\"text\":\"abc", true)]
    [InlineData("{\"say\":\"点保存\",\"action\":\"click\",\"x\":1,\"y\":2}", false)]
    [InlineData("```json\n{\"action\":\"wait\"}\n```", false)]
    [InlineData("我觉得应该点保存", false)]
    [InlineData("", false)]
    public void 认得出回话被截断(string reply, bool cut) => Assert.Equal(cut, PcRules.LooksCut(reply));

    [Fact]
    public void 认得出两个动作来回做()
    {
        Assert.Equal(0, PcRules.BackAndForth(["a", "b", "a"]));                  // 还不到两遍
        Assert.Equal(4, PcRules.BackAndForth(["a", "b", "a", "b"]));
        Assert.Equal(5, PcRules.BackAndForth(["x", "y", "a", "b", "a", "b", "a"]));
        Assert.Equal(8, PcRules.BackAndForth(["a", "b", "a", "b", "a", "b", "a", "b"]));
        Assert.Equal(0, PcRules.BackAndForth(["a", "b", "a", "c"]));             // 换了办法就不算
        Assert.Equal(0, PcRules.BackAndForth(["a", "a", "a", "a"]));             // 同一步连着做归另一条管
        Assert.Equal(0, PcRules.BackAndForth(["a", "b", "c", "a", "b", "c"]));   // 三步一轮的不算
    }

    [Fact]
    public void 之前做过的事_留最后几步_用户回答过的话都留着()
    {
        var history = new List<string> { "问用户：存到哪？ → 用户回答：D 盘\n的 MaxChemic 文件夹" };
        history.AddRange(Enumerable.Range(1, 20).Select(i => $"第{i}步"));
        var past = PcRules.Summarize("  写一个 HTML  ", history, "你动了鼠标，我先停下了。");
        Assert.Equal("写一个 HTML", past.Task);
        Assert.Equal(21, past.Total);
        Assert.Equal(9, past.Steps.Count);                                        // 用户回答的 1 条 + 最后 8 步
        Assert.Equal("问用户：存到哪？ → 用户回答：D 盘 的 MaxChemic 文件夹", past.Steps[0]);
        Assert.Equal("第13步", past.Steps[1]);
        Assert.Equal("第20步", past.Steps[^1]);

        var prompt = PcRules.StepPrompt("文件夹少了一层", [], past: [past]);
        Assert.Contains("【1】用户说：写一个 HTML", prompt);
        Assert.Contains("做了 21 步，其中：", prompt);
        Assert.Contains("结果：你动了鼠标，我先停下了。", prompt);
        Assert.Contains("用户现在说：文件夹少了一层", prompt);
        Assert.Contains("用户要做的事：x", PcRules.StepPrompt("x", [], past: []));   // 前面没有事，说法照旧
    }
}
