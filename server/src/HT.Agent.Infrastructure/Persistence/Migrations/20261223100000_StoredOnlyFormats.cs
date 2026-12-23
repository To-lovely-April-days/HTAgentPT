using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace HT.Agent.Infrastructure.Persistence.Migrations
{
    /// <summary>三维图、CAD、压缩包、视频这类读不了的格式，以前送去解析都记成「失败」，改记「只存档」。
    /// 能读的格式清单和 FileFormats 一致；PDF、Office、图片的失败记录不动。</summary>
    public partial class StoredOnlyFormats : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.Sql(@"UPDATE document SET parse_status = 'StoredOnly', parse_error = NULL
WHERE parse_status IN ('Failed', 'Waiting') AND file_key NOT LIKE 'virtual:%'
  AND file_name ~ '[.][^.]+$'
  AND file_name !~* '[.](pdf|txt|md|csv|html|htm|json|xml|log|docx|docm|dotx|dotm|xlsx|xlsm|xltx|xltm|pptx|pptm|potx|potm|doc|xls|ppt|rtf|wps|et|dps|odt|png|jpg|jpeg|jp2|webp|gif|bmp|tif|tiff)$';");
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.Sql("UPDATE document SET parse_status = 'NotParsed' WHERE parse_status = 'StoredOnly';");
        }
    }
}
