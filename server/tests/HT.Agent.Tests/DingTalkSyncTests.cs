using System.Text.Json;
using HT.Agent.Application.Abstractions;
using HT.Agent.Infrastructure.Clients;
using HT.Agent.Infrastructure.Services;

namespace HT.Agent.Tests;

/// <summary>和钉钉同步：解析钉钉接口回的内容、名字转账号名、整理成导入名单。人名、编号都是编的。</summary>
public class DingTalkSyncTests
{
    private static JsonElement J(string json)
    {
        using var doc = JsonDocument.Parse(json);
        return doc.RootElement.Clone();
    }

    [Fact]
    public void 部门详情_取名字上级和主管()
    {
        var d = DingTalkClient.ParseDept("100", J("""{"dept_id":100,"name":" 技术部 ","parent_id":1,"dept_manager_userid_list":["u9","u3"]}"""));
        Assert.Equal("100", d.Id);
        Assert.Equal("技术部", d.Name);
        Assert.Equal("1", d.ParentId);
        Assert.Equal(new[] { "u9", "u3" }, d.ManagerIds.AsEnumerable());
    }

    [Fact]
    public void 根部门没有上级()
    {
        var d = DingTalkClient.ParseDept("1", J("""{"dept_id":1,"name":"示例公司","parent_id":0}"""));
        Assert.Null(d.ParentId);
        Assert.Empty(d.ManagerIds);
    }

    [Fact]
    public void 下一级部门的编号()
    {
        var ids = DingTalkClient.ParseChildIds(J("""[{"dept_id":37,"name":"市场部","parent_id":1},{"dept_id":"39","name":"财务部","parent_id":1}]"""));
        Assert.Equal(new[] { "37", "39" }, ids.AsEnumerable());
    }

    [Fact]
    public void 一页人员_还有下一页()
    {
        var (list, next) = DingTalkClient.ParseUserPage(J("""
            {"has_more":true,"next_cursor":50,"list":[
              {"userid":"u1","name":"林致远","title":"工艺工程师","dept_id_list":[2,3],"leader":false},
              {"userid":"u2","name":"苏婉清","title":"","dept_id_list":[2]},
              {"userid":"","name":"没编号的不要"}]}
            """));
        Assert.Equal("50", next);
        Assert.Equal(2, list.Count);
        Assert.Equal("u1", list[0].UserId);
        Assert.Equal("林致远", list[0].Name);
        Assert.Equal("工艺工程师", list[0].Title);
        Assert.Equal(new[] { "2", "3" }, list[0].DeptIds.AsEnumerable());
        Assert.Null(list[1].Title);
    }

    [Fact]
    public void 一页人员_数字布尔写成字符串也认()
    {
        // 钉钉文档里的示例就是这样写的
        var (list, next) = DingTalkClient.ParseUserPage(J("""
            {"next_cursor":"10","has_more":"false","list":{"userid":"u1","name":"林致远","title":"技术总监","dept_id_list":"[2,3,4]"}}
            """));
        Assert.Null(next);
        Assert.Equal(new[] { "2", "3", "4" }, Assert.Single(list).DeptIds.AsEnumerable());
    }

    [Fact]
    public void 名字整理_去手机号和公司前缀_括号留着()
    {
        Assert.Equal("林致远", OrgNames.Display("广州霍桐-林致远 13800001111"));
        Assert.Equal("苏婉清（外聘）", OrgNames.Display("苏婉清（外聘）"));
        Assert.True(OrgNames.IsTest("测试账号1"));
    }

    [Fact]
    public void 账号名_姓名全拼_姓按姓氏读音_括号不算()
    {
        Assert.Equal("linzhiyuan", OrgNames.Username("林致远"));
        Assert.Equal("shanxiaoming", OrgNames.Username("单晓明"));      // 单作姓读 shan
        Assert.Equal("suwanqing", OrgNames.Username("苏婉清（外聘）"));
        Assert.Equal("tomli", OrgNames.Username("Tom 李"));
    }

    [Fact]
    public void 账号名被占了_后面加数字()
    {
        var taken = new HashSet<string>(StringComparer.OrdinalIgnoreCase) { "ZhangWei" };
        Assert.Equal("zhangwei2", OrgNames.Free("zhangwei", taken));
        Assert.Equal("zhangwei3", OrgNames.Free("zhangwei", taken));
        Assert.Equal("chenmo", OrgNames.Free("chenmo", taken));
    }

    [Fact]
    public void 整理成导入名单_主管的部门优先_测试账号不要()
    {
        var org = new DingTalkClient.Org(
            [
                new("1", "示例公司", null, []),
                new("10", "技术部", "1", ["u1"]),
                new("20", "销售部", "1", ["u2", "u1"]),
            ],
            [
                new("u1", "林致远", "技术总监", ["20", "10"]),       // 在两个部门，是技术部排第一的主管
                new("u2", "苏婉清", null, ["20", "999"]),             // 999 不在部门表里
                new("u3", "测试账号", null, ["10"]),
            ]);
        var data = DingTalkSyncService.ToImport(org, null);

        Assert.Equal(OrgImportData.DingTalk, data.Source);
        Assert.Equal("示例公司", data.Company);
        Assert.Equal(new string?[] { null, "1", "1" }, data.Departments.Select(d => d.ParentKey));
        Assert.Equal(new string?[] { null, "u1", "u2" }, data.Departments.Select(d => d.HeadKey));
        Assert.Equal(new[] { "u1", "u2" }, data.Users.Select(u => u.Key));
        var lin = data.Users[0];
        Assert.Equal("linzhiyuan", lin.Username);
        Assert.Equal("林致远", lin.DisplayName);
        Assert.Equal("10", lin.DeptKey);
        Assert.Equal("技术总监", lin.Title);
        Assert.Equal(new[] { "20", "10" }, lin.DeptKeys!.AsEnumerable());
        Assert.Equal(new[] { "20" }, data.Users[1].DeptKeys!.AsEnumerable());
    }
}
