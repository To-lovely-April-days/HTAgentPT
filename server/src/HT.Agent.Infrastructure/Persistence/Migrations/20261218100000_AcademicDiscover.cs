using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace HT.Agent.Infrastructure.Persistence.Migrations
{
    /// <inheritdoc />
    public partial class AcademicDiscover : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.CreateTable(
                name: "academic_sub",
                columns: table => new
                {
                    id = table.Column<Guid>(type: "uuid", nullable: false),
                    user_id = table.Column<Guid>(type: "uuid", nullable: false),
                    kind = table.Column<string>(type: "text", nullable: false),
                    lang = table.Column<string>(type: "text", nullable: false),
                    key = table.Column<string>(type: "text", nullable: false),
                    name = table.Column<string>(type: "text", nullable: false),
                    created_at = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("pk_academic_sub", x => x.id);
                });

            migrationBuilder.CreateTable(
                name: "paper_mark",
                columns: table => new
                {
                    id = table.Column<Guid>(type: "uuid", nullable: false),
                    user_id = table.Column<Guid>(type: "uuid", nullable: false),
                    company_id = table.Column<Guid>(type: "uuid", nullable: false),
                    work_id = table.Column<string>(type: "text", nullable: false),
                    kind = table.Column<string>(type: "text", nullable: false),
                    title = table.Column<string>(type: "text", nullable: false),
                    card = table.Column<string>(type: "text", nullable: true),
                    created_at = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("pk_paper_mark", x => x.id);
                });

            migrationBuilder.CreateIndex(
                name: "ix_academic_sub_user_id_kind_lang_key",
                table: "academic_sub",
                columns: new[] { "user_id", "kind", "lang", "key" },
                unique: true);

            migrationBuilder.CreateIndex(
                name: "ix_paper_mark_company_id_work_id_kind",
                table: "paper_mark",
                columns: new[] { "company_id", "work_id", "kind" });

            migrationBuilder.CreateIndex(
                name: "ix_paper_mark_user_id_kind_created_at",
                table: "paper_mark",
                columns: new[] { "user_id", "kind", "created_at" });

            migrationBuilder.CreateIndex(
                name: "ix_paper_mark_user_id_work_id_kind",
                table: "paper_mark",
                columns: new[] { "user_id", "work_id", "kind" },
                unique: true);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropTable(name: "academic_sub");
            migrationBuilder.DropTable(name: "paper_mark");
        }
    }
}
