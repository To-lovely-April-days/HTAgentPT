using HT.Agent.Infrastructure.Services;

namespace HT.Agent.Tests;

public class BackupTarTests
{
    [Theory]
    [InlineData(0, true)]
    [InlineData(1, true)]    // 备份时有临时文件被清理掉（File removed before we read it），归档完整
    [InlineData(2, false)]   // 真出错：读不了、写不了
    [InlineData(127, false)] // 没装 tar
    public void tar退出码1不算失败(int code, bool ok) => Assert.Equal(ok, BackupService.TarSucceeded(code));
}
