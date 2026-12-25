using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace HT.Agent.Infrastructure.Persistence.Migrations
{
    /// <summary>桌面客户端的钥匙：提前在云服务器上生成好导进来的门铃钥匙（只记地址）和备用钥匙（登录成功后发给那台电脑）。</summary>
    public partial class RemoteKeys : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.CreateTable(
                name: "remote_key",
                columns: table => new
                {
                    id = table.Column<Guid>(type: "uuid", nullable: false),
                    name = table.Column<string>(type: "text", nullable: false),
                    address = table.Column<string>(type: "text", nullable: false),
                    is_door = table.Column<bool>(type: "boolean", nullable: false),
                    conf = table.Column<string>(type: "text", nullable: true),
                    user_id = table.Column<Guid>(type: "uuid", nullable: true),
                    device_id = table.Column<string>(type: "text", nullable: true),
                    device_name = table.Column<string>(type: "text", nullable: true),
                    issued_at = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: true),
                    revoked_at = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: true),
                    created_at = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("pk_remote_key", x => x.id);
                });
            migrationBuilder.CreateIndex(name: "ix_remote_key_address", table: "remote_key", column: "address", unique: true);
            migrationBuilder.CreateIndex(name: "ix_remote_key_name", table: "remote_key", column: "name", unique: true);
            migrationBuilder.CreateIndex(name: "ix_remote_key_user_id_device_id", table: "remote_key", columns: new[] { "user_id", "device_id" });
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropTable(name: "remote_key");
        }
    }
}
