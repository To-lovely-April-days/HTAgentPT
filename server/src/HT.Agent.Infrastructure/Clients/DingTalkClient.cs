using System.Text;
using System.Text.Json;
using HT.Agent.Application.Abstractions;
using Microsoft.Extensions.Configuration;

namespace HT.Agent.Infrastructure.Clients;

/// <summary>钉钉通讯录（只读）：用企业内部应用的 AppKey / AppSecret 把部门树和每个部门的人拉下来。
/// AppKey、AppSecret 从环境变量 DINGTALK_APP_KEY / DINGTALK_APP_SECRET 读（写在服务器的 compose.env 里），不进数据库、不进日志。
/// 用到的接口（open.dingtalk.com 文档）：获取企业内部应用的 accessToken、获取部门列表（listsub，只给下一级）、
/// 获取部门详情（get，里面有主管）、获取部门用户详情（user/list，只给本部门直属的人，分页）。
/// 钉钉应用要开通「通讯录部门信息读权限」和「通讯录部门成员读权限」，权限范围选全公司。</summary>
public class DingTalkClient(IHttpClientFactory http, IConfiguration appConfig)
{
    /// <summary>ManagerIds：钉钉里标的主管（userid），第一个是排在最前面的那个。</summary>
    public record Dept(string Id, string Name, string? ParentId, IReadOnlyList<string> ManagerIds);
    /// <summary>Avatar：头像的图片地址；这个人没设头像时是 null。</summary>
    public record Person(string UserId, string Name, string? Title, IReadOnlyList<string> DeptIds, string? Avatar = null);
    public record Org(IReadOnlyList<Dept> Depts, IReadOnlyList<Person> People);

    private const string RootDeptId = "1";
    private const int PageSize = 50;
    private const int MaxDepts = 5000;

    private string AppKey => (appConfig["DINGTALK_APP_KEY"] ?? "").Trim();
    private string AppSecret => (appConfig["DINGTALK_APP_SECRET"] ?? "").Trim();
    public bool Configured => AppKey.Length > 0 && AppSecret.Length > 0;

    /// <summary>整个通讯录：从根部门（编号 1，就是公司本身）一层层往下走。一个人在几个部门只算一个人，部门都记上。</summary>
    public async Task<Org> FetchOrgAsync(CancellationToken ct)
    {
        if (!Configured)
            throw new DomainRuleException("DINGTALK_NOT_CONFIGURED",
                "还没配钉钉应用：在服务器的 compose.env 里填上 DINGTALK_APP_KEY 和 DINGTALK_APP_SECRET，再重启后端");
        var token = await WorkingTokenAsync(ct);

        var depts = new List<Dept>();
        var people = new Dictionary<string, Person>();
        var queue = new Queue<string>();
        var seen = new HashSet<string>();
        queue.Enqueue(RootDeptId);
        while (queue.Count > 0)
        {
            var id = queue.Dequeue();
            if (!seen.Add(id)) continue;
            if (seen.Count > MaxDepts) throw new DomainRuleException("DINGTALK_ERROR", $"钉钉里的部门超过 {MaxDepts} 个，不像是真的，停了");

            var detail = await CallAsync(token, "department/get", new() { ["dept_id"] = id }, ct);
            depts.Add(ParseDept(id, detail));

            foreach (var child in ParseChildIds(await CallAsync(token, "department/listsub", new() { ["dept_id"] = id }, ct)))
                queue.Enqueue(child);

            var cursor = "0";
            for (var page = 0; page < 1000; page++)
            {
                var result = await CallAsync(token, "user/list",
                    new() { ["dept_id"] = id, ["cursor"] = cursor, ["size"] = PageSize.ToString() }, ct);
                var (list, next) = ParseUserPage(result);
                foreach (var p in list)
                {
                    var depsOfP = p.DeptIds.Contains(id) ? p.DeptIds : p.DeptIds.Append(id).ToList();
                    people[p.UserId] = people.TryGetValue(p.UserId, out var had)
                        ? had with { DeptIds = had.DeptIds.Union(depsOfP).ToList() }
                        : p with { DeptIds = depsOfP };
                }
                if (next is null) break;
                cursor = next;
            }
        }
        return new Org(depts, people.Values.ToList());
    }

    // ── 解析（钉钉文档里的示例有的把数字、布尔写成字符串，这里两种都认）──────────────

    /// <summary>部门详情 → 部门。根部门没有上级。</summary>
    internal static Dept ParseDept(string id, JsonElement result)
    {
        var name = Str(result, "name") ?? "";
        var parent = id == RootDeptId ? null : Str(result, "parent_id");
        if (parent is "" or "0") parent = null;
        return new Dept(id, name.Trim().Length > 0 ? name.Trim() : $"部门 {id}", parent, StrList(result, "dept_manager_userid_list"));
    }

    /// <summary>下一级部门的编号。</summary>
    internal static List<string> ParseChildIds(JsonElement result)
    {
        var ids = new List<string>();
        if (result.ValueKind != JsonValueKind.Array) return ids;
        foreach (var d in result.EnumerateArray())
            if (Str(d, "dept_id") is { Length: > 0 } id) ids.Add(id);
        return ids;
    }

    /// <summary>一页人员；Next 为 null 表示没有下一页了。</summary>
    internal static (List<Person> List, string? Next) ParseUserPage(JsonElement result)
    {
        var list = new List<Person>();
        if (result.ValueKind != JsonValueKind.Object) return (list, null);
        if (result.TryGetProperty("list", out var arr))
        {
            var items = new List<JsonElement>();
            if (arr.ValueKind == JsonValueKind.Array) items.AddRange(arr.EnumerateArray());
            else if (arr.ValueKind == JsonValueKind.Object) items.Add(arr);
            foreach (var u in items)
            {
                var userId = Str(u, "userid");
                var name = Str(u, "name");
                if (string.IsNullOrWhiteSpace(userId) || string.IsNullOrWhiteSpace(name)) continue;
                var title = Str(u, "title")?.Trim();
                var avatar = Str(u, "avatar")?.Trim();
                list.Add(new Person(userId, name.Trim(), string.IsNullOrEmpty(title) ? null : title, StrList(u, "dept_id_list"),
                    string.IsNullOrEmpty(avatar) ? null : avatar));
            }
        }
        var more = Str(result, "has_more") is { } m && m.Equals("true", StringComparison.OrdinalIgnoreCase);
        var next = Str(result, "next_cursor");
        return (list, more && !string.IsNullOrEmpty(next) ? next : null);
    }

    /// <summary>一个字段的文字：字符串原样，数字、布尔转成文字，没有或是 null 返回 null。</summary>
    internal static string? Str(JsonElement obj, string name)
    {
        if (obj.ValueKind != JsonValueKind.Object || !obj.TryGetProperty(name, out var v)) return null;
        return v.ValueKind switch
        {
            JsonValueKind.String => v.GetString(),
            JsonValueKind.Number => v.GetRawText(),
            JsonValueKind.True => "true",
            JsonValueKind.False => "false",
            _ => null,
        };
    }

    /// <summary>一个字段里的一串编号：数组（[2,3] 或 ["a","b"]），或者写成字符串的数组（"[2,3,4]"）。</summary>
    internal static List<string> StrList(JsonElement obj, string name)
    {
        var list = new List<string>();
        if (obj.ValueKind != JsonValueKind.Object || !obj.TryGetProperty(name, out var v)) return list;
        if (v.ValueKind == JsonValueKind.String)
        {
            var text = (v.GetString() ?? "").Trim();
            if (!text.StartsWith('[')) return list;
            try
            {
                using var doc = JsonDocument.Parse(text);
                foreach (var x in doc.RootElement.EnumerateArray()) Add(x);
            }
            catch (JsonException) { }
            return list;
        }
        if (v.ValueKind == JsonValueKind.Array)
            foreach (var x in v.EnumerateArray()) Add(x);
        return list;

        void Add(JsonElement x)
        {
            var s = x.ValueKind == JsonValueKind.String ? x.GetString() : x.ValueKind == JsonValueKind.Number ? x.GetRawText() : null;
            if (!string.IsNullOrWhiteSpace(s)) list.Add(s.Trim());
        }
    }

    // ── 调接口 ──────────────────────────────────────────

    /// <summary>应用凭证（两小时有效；同步不常跑，每次现取）。密钥放在请求体里，不出现在地址上。</summary>
    private async Task<string> TokenAsync(CancellationToken ct)
    {
        var body = JsonSerializer.Serialize(new { appKey = AppKey, appSecret = AppSecret });
        using var req = new HttpRequestMessage(HttpMethod.Post, "https://api.dingtalk.com/v1.0/oauth2/accessToken")
        {
            Content = new StringContent(body, Encoding.UTF8, "application/json"),
        };
        var (status, text) = await SendAsync(req, ct);
        var root = Json(text) ?? throw new DomainRuleException("DINGTALK_ERROR", $"钉钉取凭证时回的不是 JSON（HTTP {status}）");
        if (Str(root, "accessToken") is { Length: > 0 } token) return token;
        throw new DomainRuleException("DINGTALK_AUTH",
            $"钉钉不认这对 AppKey / AppSecret（HTTP {status}：{Str(root, "message") ?? Str(root, "code") ?? "没给原因"}）。" +
            "请核对 compose.env 里的 DINGTALK_APP_KEY、DINGTALK_APP_SECRET 是不是这个应用的 Client ID / Client Secret");
    }

    /// <summary>拿一个通讯录接口认的凭证：先用新版接口取（钉钉现在推荐的），拿它查一下根部门试试；
    /// 通讯录接口是老接口，万一不认新版凭证，就换老办法（gettoken）取一次再试，还不行就把这次的报错交出去。</summary>
    private async Task<string> WorkingTokenAsync(CancellationToken ct)
    {
        var token = await TokenAsync(ct);
        try
        {
            await CallAsync(token, "department/get", new() { ["dept_id"] = RootDeptId }, ct);
            return token;
        }
        catch (DomainRuleException ex) when (ex.Code == "DINGTALK_ERROR")
        {
            var legacy = await LegacyTokenAsync(ct);
            if (legacy is null || legacy == token) throw;
            await CallAsync(legacy, "department/get", new() { ["dept_id"] = RootDeptId }, ct);
            return legacy;
        }
    }

    /// <summary>老办法取凭证（gettoken）。密钥在地址上，所以这个客户端不记请求日志（见 DependencyInjection）。取不到返回 null。</summary>
    private async Task<string?> LegacyTokenAsync(CancellationToken ct)
    {
        using var req = new HttpRequestMessage(HttpMethod.Get,
            $"https://oapi.dingtalk.com/gettoken?appkey={Uri.EscapeDataString(AppKey)}&appsecret={Uri.EscapeDataString(AppSecret)}");
        var (_, text) = await SendAsync(req, ct);
        return Json(text) is { } root && Str(root, "access_token") is { Length: > 0 } token ? token : null;
    }

    /// <summary>调通讯录接口（oapi.dingtalk.com/topapi/v2/…），返回 result 那一段；钉钉报错时把它的原话带出来。</summary>
    private async Task<JsonElement> CallAsync(string token, string api, Dictionary<string, string> form, CancellationToken ct)
    {
        using var req = new HttpRequestMessage(HttpMethod.Post, $"https://oapi.dingtalk.com/topapi/v2/{api}?access_token={Uri.EscapeDataString(token)}")
        {
            Content = new FormUrlEncodedContent(form),
        };
        var (status, text) = await SendAsync(req, ct);
        var root = Json(text) ?? throw new DomainRuleException("DINGTALK_ERROR", $"钉钉接口 {api} 回的不是 JSON（HTTP {status}）");
        var code = Str(root, "errcode");
        if (code is not ("0" or null) || root.ValueKind != JsonValueKind.Object || !root.TryGetProperty("result", out var result))
            throw new DomainRuleException("DINGTALK_ERROR",
                $"钉钉接口 {api} 报错（{code ?? "没有错误码"}：{Str(root, "errmsg") ?? "没给原因"}）。" +
                "常见原因：应用没开通「通讯录部门信息读权限」「通讯录部门成员读权限」、权限范围没选全公司，或者服务器的出口 IP 不在应用的白名单里");
        return result;
    }

    private static JsonElement? Json(string text)
    {
        try
        {
            using var doc = JsonDocument.Parse(text);
            return doc.RootElement.Clone();
        }
        catch (JsonException) { return null; }
    }

    private async Task<(int Status, string Text)> SendAsync(HttpRequestMessage req, CancellationToken ct)
    {
        try
        {
            using var resp = await http.CreateClient("dingtalk").SendAsync(req, ct);
            return ((int)resp.StatusCode, await resp.Content.ReadAsStringAsync(ct));
        }
        catch (Exception ex) when (ex is HttpRequestException or TaskCanceledException && !ct.IsCancellationRequested)
        {
            throw new DomainRuleException("DINGTALK_UNREACHABLE", "连不上钉钉（oapi.dingtalk.com / api.dingtalk.com）：请确认服务器能上外网");
        }
    }
}
