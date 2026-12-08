using HT.Agent.Application.Logic;

namespace HT.Agent.Tests;

public class PasswordRulesTests
{
    [Theory]
    [InlineData("abc12345", "htlab1208", "zhangwei", null)]
    [InlineData("abc1234", "htlab1208", "zhangwei", "新口令至少 8 位")]
    [InlineData("abcdefgh", "htlab1208", "zhangwei", "新口令要有字母也要有数字")]
    [InlineData("12345678", "htlab1208", "zhangwei", "新口令要有字母也要有数字")]
    [InlineData("htlab1208", "htlab1208", "zhangwei", "新口令不能和原来的一样")]
    [InlineData("zhangwei2026", "htlab1208", "zhangwei", "新口令里不要带账号名")]
    public void 新口令(string pwd, string old, string user, string? problem) => Assert.Equal(problem, PasswordRules.Problem(pwd, old, user));
}
