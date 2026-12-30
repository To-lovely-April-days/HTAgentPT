using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace HT.Agent.Infrastructure.Persistence.Migrations
{
    /// <summary>思考档位的默认值从「深度」改成「极深」（用户 2026-12-30 定：「改成极深」）。
    /// 同一天档位改成跟着模型走：Muse Glimmer 上「深度」从它最高的 xhigh 变成了 high，最高的 xhigh 归新加的「极深」。
    /// 用户要的是默认用最高的那一档，所以后台存着的默认档位是「深度」的改成「极深」；自动、快速、标准的不动。
    /// 没有「极深」这一档的模型（Qwen）上，默认是「极深」时按深度答，和原来一样。
    /// 要改回去：后台「思考档位」里把默认档位选回「深度」。数据表没变，设计文件照上一条迁移的。</summary>
    public partial class LevelDefaultMax : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.Sql("""
                UPDATE sys_config SET value = '"max"'::jsonb, updated_at = now()
                WHERE key = 'assistant.level.default' AND value #>> '{}' = 'deep';
                """);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.Sql("""
                UPDATE sys_config SET value = '"deep"'::jsonb, updated_at = now()
                WHERE key = 'assistant.level.default' AND value #>> '{}' = 'max';
                """);
        }
    }
}
