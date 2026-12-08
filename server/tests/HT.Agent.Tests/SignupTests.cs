using HT.Agent.Application.Logic;
using HT.Agent.Domain;

namespace HT.Agent.Tests;

public class SignupTests
{
    private static readonly Guid Wang = Guid.NewGuid(), Li = Guid.NewGuid();
    private static readonly Guid Company = Guid.NewGuid(), Sales = Guid.NewGuid(), Presale = Guid.NewGuid(), Buy = Guid.NewGuid();
    // 公司（李总）→ 销售部（王建国）→ 售前组（没设主管）；采购部没设主管、挂在公司下
    private static readonly OrgTree.Node[] Nodes =
    [
        new(Company, null, Li, "公司"), new(Sales, Company, Wang, "销售部"), new(Presale, Sales, null, "售前组"), new(Buy, Company, null, "采购部"),
    ];

    [Fact]
    public void 非管理岗交部门主管_没主管往上找()
    {
        Assert.Equal(Sales, SignupRules.ApproverFor(Nodes, false, Presale)!.Id);   // 售前组没主管，交销售部王建国
        Assert.Equal(Sales, SignupRules.ApproverFor(Nodes, false, Sales)!.Id);
        Assert.Equal(Company, SignupRules.ApproverFor(Nodes, false, Buy)!.Id);      // 采购部没主管，往上到公司
    }

    [Fact]
    public void 管理岗交系统管理员()
        => Assert.Null(SignupRules.ApproverFor(Nodes, true, Sales));

    [Fact]
    public void 一路都没主管的交系统管理员()
        => Assert.Null(SignupRules.ApproverFor([new(Buy, null, null, "采购部")], false, Buy));

    [Fact]
    public void 主管能审本部门和下级的非管理岗()
    {
        Assert.True(SignupRules.HeadCanReview(Nodes, Wang, false, Presale));
        Assert.True(SignupRules.HeadCanReview(Nodes, Wang, false, Sales));
        Assert.False(SignupRules.HeadCanReview(Nodes, Wang, true, Sales));    // 管理岗不归主管
        Assert.False(SignupRules.HeadCanReview(Nodes, Wang, false, Buy));     // 别的部门
        Assert.True(SignupRules.HeadCanReview(Nodes, Li, false, Buy));        // 上级主管兜底
    }

    [Theory]
    [InlineData("张伟", "zhangwei", "12345678", null, null)]
    [InlineData("", "zhangwei", "12345678", null, "姓名要填")]
    [InlineData("张伟", "zw", "12345678", null, "账号用 3–32 位字母、数字或 _ . -")]
    [InlineData("张伟", "张伟", "12345678", null, "账号用 3–32 位字母、数字或 _ . -")]
    [InlineData("张伟", "zhangwei", "1234567", null, "口令至少 8 位")]
    public void 注册填的对不对(string name, string user, string pwd, string? no, string? problem)
        => Assert.Equal(problem, SignupRules.Problem(name, user, pwd, no));

    [Fact]
    public void 只开资料夹_员工只留上传和后台权限()
    {
        Assert.True(DriveOnlyMode.Applies(true, RoleCodes.PreSales, UserKind.Employee));
        Assert.False(DriveOnlyMode.Applies(false, RoleCodes.PreSales, UserKind.Employee));
        Assert.False(DriveOnlyMode.Applies(true, RoleCodes.Admin, UserKind.Employee));
        Assert.False(DriveOnlyMode.Applies(true, RoleCodes.Customer, UserKind.Customer));
        var kept = DriveOnlyMode.Filter([PermissionKeys.QaInternal, PermissionKeys.CorpusUpload, PermissionKeys.ProjectSearch, PermissionKeys.CorpusManage]);
        Assert.Equal([PermissionKeys.CorpusUpload, PermissionKeys.CorpusManage], kept);
    }
}
