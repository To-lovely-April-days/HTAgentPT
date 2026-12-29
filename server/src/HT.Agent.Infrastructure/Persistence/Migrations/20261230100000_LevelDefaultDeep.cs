using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace HT.Agent.Infrastructure.Persistence.Migrations
{
    /// <summary>思考档位的默认值从「自动」改成「深度」（用户 2026-12-30 定：「默认把深度思考打开」）。
    /// 后台存着的默认档位还是「自动」的改成「深度」；管理员自己改成快速、标准的不动。没存过的直接用程序里的新默认值。
    /// 要改回去：后台「思考档位」里把默认档位选回「自动」。</summary>
    public partial class LevelDefaultDeep : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.Sql("""
                UPDATE sys_config SET value = '"deep"'::jsonb, updated_at = now()
                WHERE key = 'assistant.level.default' AND value #>> '{}' = 'auto';
                """);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.Sql("""
                UPDATE sys_config SET value = '"auto"'::jsonb, updated_at = now()
                WHERE key = 'assistant.level.default' AND value #>> '{}' = 'deep';
                """);
        }
    }
}
