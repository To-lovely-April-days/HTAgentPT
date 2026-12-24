using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace HT.Agent.Infrastructure.Persistence.Migrations
{
    /// <summary>和钉钉同步：账号记下钉钉里的人员编号，部门记下钉钉里的部门编号，以后按编号认，不靠名字。</summary>
    public partial class DingTalkIds : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddColumn<string>(name: "ding_user_id", table: "app_user", type: "text", nullable: true);
            migrationBuilder.AddColumn<string>(name: "ding_dept_id", table: "department", type: "text", nullable: true);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropColumn(name: "ding_user_id", table: "app_user");
            migrationBuilder.DropColumn(name: "ding_dept_id", table: "department");
        }
    }
}
