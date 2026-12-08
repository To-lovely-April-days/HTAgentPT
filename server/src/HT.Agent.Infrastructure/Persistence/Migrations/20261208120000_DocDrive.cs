using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace HT.Agent.Infrastructure.Persistence.Migrations
{
    /// <summary>资料夹：员工在自己的文件夹里交资料（部门 → 人 → 文件夹），部门主管审核后入库。
    /// 文件加：在不在资料夹、在哪个文件夹、谁能查到（默认原来的规则）、删了没有（最近删除）、第几版、替换的是哪份。
    /// 以前员工在「文件管理」交过的文件（审过的、还没审的）挪进各自资料夹的最外层，谁能查到不变。</summary>
    public partial class DocDrive : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddColumn<bool>(name: "in_drive", table: "document", type: "boolean", nullable: false, defaultValue: false);
            migrationBuilder.AddColumn<Guid>(name: "folder_id", table: "document", type: "uuid", nullable: true);
            migrationBuilder.AddColumn<string>(name: "visibility", table: "document", type: "text", nullable: false, defaultValue: "Company");
            migrationBuilder.AddColumn<DateTimeOffset>(name: "deleted_at", table: "document", type: "timestamp with time zone", nullable: true);
            migrationBuilder.AddColumn<Guid>(name: "replaces_id", table: "document", type: "uuid", nullable: true);
            migrationBuilder.AddColumn<int>(name: "version", table: "document", type: "integer", nullable: false, defaultValue: 1);
            migrationBuilder.AddColumn<DateTimeOffset>(name: "superseded_at", table: "document", type: "timestamp with time zone", nullable: true);

            migrationBuilder.CreateTable(
                name: "doc_folder",
                columns: table => new
                {
                    id = table.Column<Guid>(type: "uuid", nullable: false),
                    owner_id = table.Column<Guid>(type: "uuid", nullable: false),
                    parent_id = table.Column<Guid>(type: "uuid", nullable: true),
                    name = table.Column<string>(type: "text", nullable: false),
                    created_at = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false)
                },
                constraints: table => table.PrimaryKey("pk_doc_folder", x => x.id));

            migrationBuilder.CreateIndex(name: "ix_doc_folder_owner_id_parent_id", table: "doc_folder", columns: new[] { "owner_id", "parent_id" });
            migrationBuilder.CreateIndex(name: "ix_document_in_drive_uploaded_by_id_folder_id", table: "document",
                columns: new[] { "in_drive", "uploaded_by_id", "folder_id" });

            // 员工以前在「文件管理」交的：审过的有审核人，没审完的不是已通过；后台上传、导入的两样都没有
            migrationBuilder.Sql("UPDATE document SET in_drive = TRUE WHERE file_key NOT LIKE 'virtual:%' AND (reviewed_by_id IS NOT NULL OR review <> 'Approved');");
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropTable(name: "doc_folder");
            migrationBuilder.DropIndex(name: "ix_document_in_drive_uploaded_by_id_folder_id", table: "document");
            foreach (var c in new[] { "in_drive", "folder_id", "visibility", "deleted_at", "replaces_id", "version", "superseded_at" })
                migrationBuilder.DropColumn(name: c, table: "document");
        }
    }
}
