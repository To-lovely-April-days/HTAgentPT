using System.Text.Encodings.Web;
using System.Text.Json;
using System.Text.Json.Nodes;
using HT.Agent.Domain.Entities;
using HT.Agent.Infrastructure.Persistence;
using Microsoft.EntityFrameworkCore;

namespace HT.Agent.Infrastructure.Services;

/// <summary>对话回答里的卡片（show_block 出的组件）：按卡片编号找到它，画图栏改了图存回去。
/// 卡片存在那条回答的 Payload.artifacts 里，编号是出卡片那次调用的编号（draft）。</summary>
public static class SessionBlocks
{
    public static readonly JsonSerializerOptions Write = new() { Encoder = JavaScriptEncoder.UnsafeRelaxedJsonEscaping };

    /// <summary>找对话里某张卡片：返回所在的回答（跟踪中，改完 SaveChanges 就存）、整个 Payload 和卡片节点。</summary>
    public static async Task<(QaMessage Msg, JsonObject Root, JsonObject Card)?> FindAsync(AppDbContext db, Guid sessionId, string draft, CancellationToken ct)
    {
        if (string.IsNullOrWhiteSpace(draft) || draft.Length > 120) return null;
        var rows = await db.QaMessages.Where(m => m.SessionId == sessionId && m.Payload != null && m.Payload.Contains(draft))
            .OrderByDescending(m => m.At).Take(5).ToListAsync(ct);
        foreach (var m in rows)
        {
            JsonNode? root;
            try { root = JsonNode.Parse(m.Payload!); } catch (JsonException) { continue; }
            if (root is not JsonObject o || o["artifacts"] is not JsonArray arr) continue;
            foreach (var a in arr.OfType<JsonObject>())
                if (a["kind"]?.ToString() == "block" && a["draft"]?.ToString() == draft) return (m, o, a);
        }
        return null;
    }

    /// <summary>卡片的版本号（没存过是第 1 版）。</summary>
    public static int Rev(JsonObject card) => card["rev"] is JsonValue v && v.TryGetValue<int>(out var r) ? r : 1;
}
