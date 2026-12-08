using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace HT.Agent.Infrastructure.Persistence.Migrations
{
    /// <summary>账号加「登录后必须先改口令」：批量开的默认口令、管理员重置过的口令，本人登录后先改掉才能用。</summary>
    public partial class MustChangePassword : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
            => migrationBuilder.AddColumn<bool>(name: "must_change_password", table: "app_user", type: "boolean", nullable: false, defaultValue: false);

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
            => migrationBuilder.DropColumn(name: "must_change_password", table: "app_user");
    }
}
