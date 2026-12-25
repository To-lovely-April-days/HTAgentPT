using System.Net;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.RegularExpressions;
using HT.Agent.Application.Abstractions;
using HT.Agent.Domain;
using HT.Agent.Infrastructure.Persistence;
using HT.Agent.Infrastructure.Services;
using Microsoft.EntityFrameworkCore;

namespace HT.Agent.Infrastructure.Clients;

/// <summary>后端自带的 MCP 服务（/mcp/dingtalk、/mcp/erp）的口令：进程启动时随机生成，只在这个进程里用。
/// 后端的端口在内网能直接连到，没有这个口令的请求一律不理。</summary>
public class ConnectorMcpSecret
{
    public string Value { get; } = Convert.ToHexString(RandomNumberGenerator.GetBytes(32));

    public bool Matches(string? given)
        => !string.IsNullOrEmpty(given) && CryptographicOperations.FixedTimeEquals(Encoding.UTF8.GetBytes(given), Encoding.UTF8.GetBytes(Value));
}

/// <summary>外部系统接入（钉钉、ERP）的 MCP 客户端：POST JSON-RPC 的 tools/call，和流程模拟（dwsim-mcp）同一种接法。
/// 地址在系统设置里按服务配（assistant.mcp.url.dingtalk、assistant.mcp.url.erp）；没配就连后端自带的那个。
/// 以后公司有了真的 ERP，把 ERP 的 MCP 服务地址填进去就换过去了，助手这边不用改。</summary>
public class ConnectorMcpClient(IHttpClientFactory http, IRuntimeConfig config, ConnectorMcpSecret secret)
{
    /// <summary>Unavailable：服务连不上；否则是这次调用本身的错，原话可以交给模型。</summary>
    public class ConnectorException(string message, bool unavailable = false) : Exception(message)
    {
        public bool Unavailable { get; } = unavailable;
    }

    /// <summary>后端自带的 MCP 服务：容器里后端听 8080。</summary>
    public const string BuiltinBase = "http://127.0.0.1:8080/mcp/";

    private int _id;

    public async Task<JsonNode?> CallAsync(string server, string tool, JsonObject args, CancellationToken ct)
    {
        var url = (await config.GetStringAsync(ConfigKeys.McpUrlPrefix + server, "", ct)).Trim();
        var builtin = url.Length == 0;
        if (builtin) url = BuiltinBase + server;
        var body = new JsonObject
        {
            ["jsonrpc"] = "2.0", ["id"] = Interlocked.Increment(ref _id), ["method"] = "tools/call",
            ["params"] = new JsonObject { ["name"] = tool, ["arguments"] = args.DeepClone() },
        };
        using var req = new HttpRequestMessage(HttpMethod.Post, url)
        {
            Content = new StringContent(body.ToJsonString(), Encoding.UTF8, "application/json"),
        };
        // 口令只发给后端自带的服务，不发给外面配进来的地址
        if (builtin) req.Headers.Add("X-MCP-Token", secret.Value);
        HttpResponseMessage resp;
        try { resp = await http.CreateClient("mcp").SendAsync(req, ct); }
        catch (Exception ex) when (ex is HttpRequestException or TaskCanceledException && !ct.IsCancellationRequested)
        {
            throw new ConnectorException("MCP 服务连不上", unavailable: true);
        }
        using (resp)
        {
            if (resp.StatusCode == HttpStatusCode.Unauthorized) throw new ConnectorException("MCP 服务不认这次请求（口令不对）", unavailable: true);
            if (!resp.IsSuccessStatusCode) throw new ConnectorException($"MCP 服务出错（HTTP {(int)resp.StatusCode}）", unavailable: true);
            return Unwrap(await resp.Content.ReadAsStringAsync(ct));
        }
    }

    /// <summary>JSON-RPC 回复 → 工具结果（content[0].text 里的 JSON）。</summary>
    internal static JsonNode? Unwrap(string text)
    {
        JsonNode? r;
        try { r = JsonNode.Parse(text); }
        catch (JsonException) { throw new ConnectorException("MCP 服务回的不是 JSON", unavailable: true); }
        if (r?["error"] is JsonObject err) throw new ConnectorException(err["message"]?.ToString() ?? "调用出错");
        var res = r?["result"];
        var inner = res?["content"]?[0]?["text"]?.ToString() ?? "{}";
        JsonNode? val;
        try { val = JsonNode.Parse(inner); } catch (JsonException) { val = JsonValue.Create(inner); }
        if (res?["isError"]?.GetValue<bool>() == true)
            throw new ConnectorException(val?["error"]?.ToString() ?? inner);
        return val;
    }
}

/// <summary>后端自带的两个 MCP 服务，按 MCP 的 JSON-RPC 消息应答（initialize、tools/list、tools/call）：
/// dingtalk —— 读钉钉通讯录里的岗位：实时调钉钉接口（结果留 30 分钟）；钉钉连不上时用最近一次同步到系统里的岗位。只给岗位和人数，不给人名。
/// erp —— 物料价格和库存：公司还没有接真的 ERP，这里是一组写明了的演示数据，回的每个结果都带 demo=true。</summary>
public class ConnectorMcpServer(AppDbContext db, DingTalkClient ding)
{
    public static readonly string[] Servers = ["dingtalk", "erp"];

    private static readonly JsonSerializerOptions Relaxed = new() { Encoder = System.Text.Encodings.Web.JavaScriptEncoder.UnsafeRelaxedJsonEscaping };

    private sealed record CachedOrg(DateTimeOffset At, DingTalkClient.Org Org);
    private static CachedOrg? _org;
    private static readonly TimeSpan OrgTtl = TimeSpan.FromMinutes(30);

    private sealed record Row(string Dept, string Title, int People);

    /// <summary>处理一条 JSON-RPC 消息；通知（没有 id）不用回，返回 null。</summary>
    public async Task<JsonObject?> HandleAsync(string server, JsonObject msg, CancellationToken ct)
    {
        var id = msg["id"]?.DeepClone();
        if (id is null) return null;
        var method = msg["method"]?.ToString() ?? "";
        switch (method)
        {
            case "initialize":
                return Reply(id, new JsonObject
                {
                    ["protocolVersion"] = "2025-03-26",
                    ["capabilities"] = new JsonObject { ["tools"] = new JsonObject() },
                    ["serverInfo"] = new JsonObject { ["name"] = "htagent-" + server, ["version"] = "1.0" },
                });
            case "ping":
                return Reply(id, new JsonObject());
            case "tools/list":
                return Reply(id, new JsonObject { ["tools"] = server == "dingtalk" ? DingTalkTools() : ErpTools() });
            case "tools/call":
            {
                var p = msg["params"] as JsonObject;
                var name = p?["name"]?.ToString() ?? "";
                var args = p?["arguments"] as JsonObject ?? new JsonObject();
                try
                {
                    JsonObject? data = null;
                    if (server == "dingtalk" && name == "list_positions") data = await ListPositionsAsync(args, ct);
                    else if (server == "erp" && name == "query_material_price") data = QueryMaterialPrice(args);
                    if (data is null) return Fail(id, -32602, "没有这个工具：" + name);
                    return Reply(id, ToolResult(data.ToJsonString(Relaxed), false));
                }
                catch (DomainRuleException ex)
                {
                    return Reply(id, ToolResult(new JsonObject { ["error"] = ex.Message }.ToJsonString(Relaxed), true));
                }
            }
            default:
                return Fail(id, -32601, "不支持的方法：" + method);
        }
    }

    private static JsonObject Reply(JsonNode id, JsonNode result) => new() { ["jsonrpc"] = "2.0", ["id"] = id, ["result"] = result };

    private static JsonObject Fail(JsonNode id, int code, string message)
        => new() { ["jsonrpc"] = "2.0", ["id"] = id, ["error"] = new JsonObject { ["code"] = code, ["message"] = message } };

    private static JsonObject ToolResult(string text, bool isError)
        => new() { ["content"] = new JsonArray(new JsonObject { ["type"] = "text", ["text"] = text }), ["isError"] = isError };

    private static JsonObject ToolDef(string name, string description, string arg, string argDescription) => new()
    {
        ["name"] = name,
        ["description"] = description,
        ["inputSchema"] = new JsonObject
        {
            ["type"] = "object",
            ["properties"] = new JsonObject { [arg] = new JsonObject { ["type"] = "string", ["description"] = argDescription } },
        },
    };

    private static JsonArray DingTalkTools() => new JsonArray(ToolDef("list_positions",
        "列出公司在钉钉通讯录里的岗位（职位）：每个部门有哪些岗位、各有几人。只给岗位和人数，不给人名。",
        "department", "只看某个部门（部门名里的几个字）；不填就是全公司"));

    private static JsonArray ErpTools() => new JsonArray(ToolDef("query_material_price",
        "查 ERP 里的物料价格和库存。目前是演示数据，没有接真实 ERP。",
        "keyword", "物料关键词，如「316L 板材」；不填就列出全部"));

    // ── 钉钉：岗位 ─────────────────────────────────────────

    private async Task<DingTalkClient.Org> OrgAsync(CancellationToken ct)
    {
        var cached = _org;
        if (cached is not null && DateTimeOffset.UtcNow - cached.At < OrgTtl) return cached.Org;
        var org = await ding.FetchOrgAsync(ct);
        _org = new CachedOrg(DateTimeOffset.UtcNow, org);
        return org;
    }

    private async Task<JsonObject> ListPositionsAsync(JsonObject args, CancellationToken ct)
    {
        var only = args["department"]?.ToString()?.Trim() ?? "";
        DingTalkClient.Org? org = null;
        string? liveError = null;
        try { org = await OrgAsync(ct); }
        catch (Exception ex) when (ex is DomainRuleException or HttpRequestException or TaskCanceledException && !ct.IsCancellationRequested)
        {
            liveError = ex.Message;
        }

        List<Row> rows;
        var peopleTotal = 0;
        if (org is not null)
        {
            var names = new Dictionary<string, string>();
            foreach (var d in org.Depts) names[d.Id] = d.Name;
            var staff = org.People.Where(x => !OrgNames.IsTest(x.Name)).ToList();
            peopleTotal = staff.Count;
            rows = staff.Where(x => !string.IsNullOrWhiteSpace(x.Title))
                .GroupBy(x => new { Dept = DeptName(x, names), Title = x.Title!.Trim() })
                .Select(grp => new Row(grp.Key.Dept, grp.Key.Title, grp.Count())).ToList();
        }
        else
        {
            // 钉钉这会儿连不上：用最近一次同步到系统里的岗位（也是从钉钉来的）
            if (!Guid.TryParse(args["_company"]?.ToString(), out var companyId))
                throw new DomainRuleException("DINGTALK_UNAVAILABLE", liveError ?? "钉钉连不上");
            var pos = await (from p in db.Positions.AsNoTracking()
                             join d in db.Departments.AsNoTracking() on p.DepartmentId equals d.Id
                             where p.CompanyId == companyId && p.IsActive
                             select new { p.Id, p.Name, Dept = d.Name }).ToListAsync(ct);
            var counts = await db.Users.AsNoTracking().Where(u => u.PositionId != null && u.IsActive)
                .GroupBy(u => u.PositionId!.Value).Select(grp => new { grp.Key, N = grp.Count() }).ToDictionaryAsync(x => x.Key, x => x.N, ct);
            rows = pos.Select(x => new Row(x.Dept, x.Name, counts.GetValueOrDefault(x.Id))).ToList();
        }
        if (only.Length > 0) rows = rows.Where(row => row.Dept.Contains(only, StringComparison.OrdinalIgnoreCase)).ToList();

        var departments = new JsonArray();
        var byDept = rows.GroupBy(row => row.Dept).OrderByDescending(grp => grp.Sum(row => row.People)).ThenBy(grp => grp.Key).ToList();
        foreach (var dept in byDept)
        {
            var list = new JsonArray();
            foreach (var item in dept.OrderByDescending(row => row.People).ThenBy(row => row.Title).ToList())
                list.Add(new JsonObject { ["position"] = item.Title, ["people"] = item.People });
            departments.Add(new JsonObject { ["department"] = dept.Key, ["positions"] = list });
        }
        var result = new JsonObject
        {
            ["source"] = org is not null ? "钉钉通讯录（实时读取）" : "钉钉通讯录（最近一次同步到系统的数据）",
            ["position_count"] = rows.Select(row => row.Title).Distinct().Count(),
            ["people_with_position"] = rows.Sum(row => row.People),
            ["departments"] = departments,
        };
        if (org is not null && only.Length == 0) result["people_total"] = peopleTotal;
        return result;
    }

    private static string DeptName(DingTalkClient.Person person, Dictionary<string, string> names)
    {
        if (person.DeptIds.Count > 0 && names.TryGetValue(person.DeptIds[0], out var name)) return name;
        return "（没分部门）";
    }

    // ── ERP：物料价格（演示数据）──────────────────────────────

    private sealed record Material(string Code, string Category, string Name, string Spec, string Unit, decimal Price, int Stock, string Updated);

    /// <summary>演示数据：编号、价格、库存都是编的，只用来演示接口怎么通，不能拿来报价。</summary>
    private static readonly Material[] Materials =
    [
        new("M-10001", "板材", "不锈钢板", "S31603（316L） δ6 mm", "kg", 32.50m, 1860, "2026-12-18"),
        new("M-10005", "板材", "不锈钢板", "S31603（316L） δ10 mm", "kg", 33.20m, 2440, "2026-12-18"),
        new("M-10002", "板材", "不锈钢板", "S30408（304） δ6 mm", "kg", 18.80m, 3120, "2026-12-18"),
        new("M-10110", "板材", "哈氏合金板", "C-276 δ6 mm", "kg", 385.00m, 210, "2026-12-11"),
        new("M-10120", "板材", "钛板", "TA2 δ6 mm", "kg", 128.00m, 460, "2026-12-11"),
        new("M-10130", "板材", "锆板", "Zr702 δ5 mm", "kg", 890.00m, 75, "2026-12-04"),
        new("M-10210", "管材", "无缝钢管", "316L Φ25×2.5", "m", 86.00m, 540, "2026-12-15"),
        new("M-10305", "锻件", "锻件法兰", "316L DN50 PN16", "件", 420.00m, 64, "2026-12-15"),
        new("M-20011", "传动", "磁力耦合器", "20 N·m", "套", 12800.00m, 6, "2026-12-09"),
        new("M-20030", "传动", "防爆搅拌电机", "0.75 kW", "台", 3650.00m, 11, "2026-12-09"),
        new("M-30008", "密封", "四氟垫片", "PTFE DN100", "件", 46.00m, 380, "2026-12-16"),
        new("M-30021", "安全附件", "爆破片", "316L DN25 10 MPa", "件", 980.00m, 22, "2026-12-16"),
        new("M-30040", "仪表", "防爆铂电阻", "Pt100", "支", 520.00m, 48, "2026-12-12"),
        new("M-30052", "仪表", "压力变送器", "0–16 MPa", "台", 2350.00m, 17, "2026-12-12"),
    ];

    private static readonly string[] Noise = ["ERP", "erp", "价格", "单价", "报价", "多少钱", "库存", "材料", "物料", "查一下", "查询", "里面", "里", "的"];

    private static JsonObject QueryMaterialPrice(JsonObject args)
    {
        var keyword = args["keyword"]?.ToString() ?? "";
        foreach (var w in Noise) keyword = keyword.Replace(w, " ");
        var tokens = Regex.Matches(keyword, @"[A-Za-z0-9][A-Za-z0-9\-\.]*|[\u4e00-\u9fa5]+").Select(m => m.Value).ToList();
        string Hay(Material m) => $"{m.Code} {m.Category} {m.Name} {m.Spec}";
        bool Has(Material m, string t) => Hay(m).Contains(t, StringComparison.OrdinalIgnoreCase);
        var hit = tokens.Count == 0 ? Materials.ToList() : Materials.Where(m => tokens.All(t => Has(m, t))).ToList();
        if (hit.Count == 0) hit = Materials.Where(m => tokens.Any(t => Has(m, t))).ToList();
        var matched = hit.Count > 0;
        if (!matched) hit = Materials.ToList();

        var items = new JsonArray();
        foreach (var it in hit)
            items.Add(new JsonObject
            {
                ["code"] = it.Code, ["category"] = it.Category, ["name"] = it.Name, ["spec"] = it.Spec, ["unit"] = it.Unit,
                ["price"] = it.Price, ["currency"] = "元", ["tax_included"] = true, ["stock"] = it.Stock, ["updated"] = it.Updated,
            });
        return new JsonObject
        {
            ["source"] = "ERP 物料价格（演示数据，公司还没有接入真实 ERP）",
            ["demo"] = true,
            ["matched"] = matched,
            ["note"] = matched ? "" : "没有和关键词对上的物料，下面是全部演示物料",
            ["items"] = items,
        };
    }
}
