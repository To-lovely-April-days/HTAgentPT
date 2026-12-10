using HT.Agent.Application.Logic;
using HT.Agent.Domain;

namespace HT.Agent.Tests;

public class DriveTests
{
    private static readonly Guid Me = Guid.NewGuid(), Staff = Guid.NewGuid(), Mate = Guid.NewGuid(), Other = Guid.NewGuid();

    [Fact]
    public void 只给本人和主管的_同事看不到()
    {
        var head = DocViewer.Of(Me, [Staff], [Staff, Mate]);   // 我是主管，管着 Staff；Mate 是同部门同事
        Assert.True(head.CanSee(DocVisibility.Owner, Staff));
        Assert.True(head.CanSee(DocVisibility.Owner, Me));
        Assert.False(head.CanSee(DocVisibility.Owner, Mate));
        Assert.True(head.CanSee(DocVisibility.Department, Mate));
        Assert.False(head.CanSee(DocVisibility.Department, Other));
        Assert.True(head.CanSee(DocVisibility.Company, Other));

        var staff = DocViewer.Of(Staff, [], [Me, Mate]);
        Assert.False(staff.CanSee(DocVisibility.Owner, Mate));   // 同事交的「只有本人和主管」看不到
        Assert.True(staff.CanSee(DocVisibility.Department, Mate));
    }

    [Fact]
    public void 分享给指定部门_含下级部门的人能看到()
    {
        Guid company = Guid.NewGuid(), tech = Guid.NewGuid(), techSub = Guid.NewGuid(), sales = Guid.NewGuid();
        var nodes = new OrgTree.Node[] { new(company, null, null, "公司"), new(tech, company, null, "技术部"), new(techSub, tech, null, "研发组"), new(sales, company, null, "销售部") };
        Assert.Equal([techSub, tech, company], DocViewer.ChainOf(techSub, nodes));

        var dev = DocViewer.Of(Other, [], [], DocViewer.ChainOf(techSub, nodes));   // 研发组的人
        Assert.True(dev.CanSee(DocVisibility.Departments, Staff, [tech]));            // 分享给技术部，研发组在它下面
        Assert.False(dev.CanSee(DocVisibility.Departments, Staff, [sales]));
        Assert.True(dev.CanSee(DocVisibility.Departments, Staff, [company]));         // 分享给整个公司这一层
        var uploader = DocViewer.Of(Staff, [], [], DocViewer.ChainOf(sales, nodes));
        Assert.True(uploader.CanSee(DocVisibility.Departments, Staff, [tech]));      // 上传人自己总能看到
    }

    [Theory]
    [InlineData("滨化250ml反应釜-技术协议.docx", "技术协议")]
    [InlineData("高陵蓝晓 100L高压釜技术方案.docx", "方案")]
    [InlineData("重庆斯泰克瑞登梅尔-报价单.xlsx", "报价")]
    [InlineData("LDPE 装置 PID.pdf", "图纸")]
    [InlineData("外形.dxf", "图纸")]
    [InlineData("培训照片说明.docx", "资料")]
    public void 按文件名猜资料类型(string file, string cat)
        => Assert.Equal(cat, DriveGuess.Category(file, ["技术协议", "方案", "报价", "合同", "图纸", "手册", "资料", "标准规范"]));

    [Fact]
    public void 词表里没有的类型不猜()
        => Assert.Equal("资料", DriveGuess.Category("某某报价单.xlsx", ["资料", "技术协议"]));

    [Fact]
    public void 客户按词表和别名找_取最长的()
    {
        var terms = new (string, string?)[] { ("万华化学集团股份有限公司", "万华、万华化学"), ("中科科乐", null), ("中科", null) };
        Assert.Equal("万华化学集团股份有限公司", DriveGuess.Pick("万华化学-2L反应釜技术协议.docx", terms));
        Assert.Equal("中科科乐", DriveGuess.Pick("中科科乐-LDPE连续聚合装置.docx", terms));
        Assert.Null(DriveGuess.Pick("江苏新农化工-技术方案.docx", terms));
    }

    [Theory]
    [InlineData("2026.05.06 尼龙66合成装置.docx", 2026)]
    [InlineData("反应釜 技术协议.docx", 2025)]
    [InlineData("型号 2099 版.docx", 2025)]
    public void 年份(string file, int year) => Assert.Equal(year, DriveGuess.Year(file, 2025));

    [Fact]
    public void 另存一份的名字()
    {
        Assert.Equal("协议 (2).docx", DriveGuess.Copy("协议.docx", ["协议.docx"]));
        Assert.Equal("协议 (3).docx", DriveGuess.Copy("协议.docx", ["协议.docx", "协议 (2).docx"]));
    }
}
