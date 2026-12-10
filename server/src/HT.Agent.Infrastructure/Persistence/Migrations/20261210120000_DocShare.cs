using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace HT.Agent.Infrastructure.Persistence.Migrations
{
    /// <summary>分享范围：上传人自己定谁能查到，多了「指定部门」（doc_share 记分享给了哪些部门），文件记上最近一次改范围的时间。</summary>
    public partial class DocShareScope : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddColumn<DateTimeOffset>(name: "scope_changed_at", table: "document", type: "timestamp with time zone", nullable: true);
            migrationBuilder.CreateTable(
                name: "doc_share",
                columns: table => new
                {
                    document_id = table.Column<Guid>(type: "uuid", nullable: false),
                    department_id = table.Column<Guid>(type: "uuid", nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("pk_doc_share", x => new { x.document_id, x.department_id });
                    table.ForeignKey(name: "fk_doc_share__documents_document_id", column: x => x.document_id,
                        principalTable: "document", principalColumn: "id", onDelete: ReferentialAction.Cascade);
                });
            migrationBuilder.CreateIndex(name: "ix_doc_share_department_id", table: "doc_share", column: "department_id");
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropTable(name: "doc_share");
            migrationBuilder.DropColumn(name: "scope_changed_at", table: "document");
        }
    }
}
