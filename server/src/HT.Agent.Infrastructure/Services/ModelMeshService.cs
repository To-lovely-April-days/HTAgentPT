using HT.Agent.Application.Abstractions;
using HT.Agent.Domain;
using HT.Agent.Infrastructure.Clients;
using Microsoft.Extensions.Logging;

namespace HT.Agent.Infrastructure.Services;

/// <summary>三维模型（STEP）的网页预览：浏览器看不了 STEP，要先转成三角网格。
/// 转换在代码解释器里做（那里有 CadQuery）：把 STEP 当附件放进去，跑一段固定的代码，按面离散成三角形、把棱线取成折线，写成一个 JSON。
/// 第一次看时转（十几秒），结果存在文件旁边（made/编号-mesh.json），以后直接取；文件过了保留期一起删。
/// 网格文件借 .csv 的名字带出来：沙箱只收固定几种扩展名，这样不用为加一种扩展名去重建沙箱镜像。</summary>
public class ModelMeshService(SandboxClient sandbox, IFileStorage storage, IRuntimeConfig config, ILogger<ModelMeshService> logger)
{
    /// <summary>转换的做法改了（比如离散得更细）就加一，存着的旧网格不再用，下次看时重新转。</summary>
    public const int Version = 2;
    public static string KeyOf(Guid id, int version = Version) => version <= 1 ? $"made/{id:N}-mesh.json" : $"made/{id:N}-mesh{version}.json";
    /// <summary>这个文件可能存过的所有网格（各个版本的），删文件时一起删。</summary>
    public static IEnumerable<string> KeysOf(Guid id) => Enumerable.Range(1, Version).Select(v => KeyOf(id, v));

    /// <summary>转换用的代码。v 顶点坐标（每 3 个数一个点，毫米），t 三角形（每 3 个数是 3 个顶点号），
    /// f 每个面有几个三角形（同一个面里做平滑，面和面之间留棱），e 棱线（每条是一串点的坐标），box 外包尺寸。</summary>
    public const string Script = """
        import json
        import cadquery as cq

        def load():
            objs = cq.importers.importStep('in/model.step').vals()
            return objs[0] if len(objs) == 1 else cq.Compound.makeCompound(objs)

        shape = load()
        bb = shape.BoundingBox()
        diag = max(bb.DiagonalLength, 1e-6)

        def mesh(s, lin, ang):
            V, T, F = [], [], []
            # 整个模型一次离散好，相邻的面在公共的棱上对得齐；下面按面取只是读结果。
            # lin 是弦和弧之间最多差多少毫米，ang 是相邻两小段最多拐多少弧度（圆看着圆不圆主要看它）
            try:
                from OCP.BRepMesh import BRepMesh_IncrementalMesh
                BRepMesh_IncrementalMesh(s.wrapped, lin, False, ang, True)
            except Exception:
                s.mesh(lin, ang)
            for f in s.Faces():
                try:
                    vs, ts = f.tessellate(lin * 2, ang)
                except Exception:
                    continue                       # 个别面离散不出来就跳过，别的面照常显示
                base = len(V) // 3
                for p in vs:
                    V.extend((round(p.x, 3), round(p.y, 3), round(p.z, 3)))
                for t in ts:
                    T.extend((base + t[0], base + t[1], base + t[2]))
                F.append(len(ts))
            return V, T, F

        # 先按细的离散；三角形太多（文件太大、网页转不动）就放粗一档。离散的结果记在模型上，放粗要重新读一遍模型
        for n, (div, ang) in enumerate(((4000.0, 0.09), (1500.0, 0.16), (500.0, 0.3))):
            if n:
                shape = load()
            V, T, F = mesh(shape, max(diag / div, 0.002), ang)
            if len(T) // 3 <= 200000:
                break

        # 回转面（圆筒、封头）自己接缝的那条线不是真的棱，不画
        seam = set()
        try:
            from OCP.BRep import BRep_Tool
            for f in shape.Faces():
                for e in f.Edges():
                    if BRep_Tool.IsClosed_s(e.wrapped, f.wrapped):
                        seam.add(e.hashCode())
        except Exception:
            seam = set()

        E = []
        for e in shape.Edges():
            if len(E) >= 4000:
                break
            try:
                if e.hashCode() in seam:
                    continue
                k = 2 if e.geomType() == 'LINE' else 49
                pts = [e.positionAt(i / (k - 1)) for i in range(k)]
            except Exception:
                continue                           # 长度为零的棱（封头的顶点）取不了点
            E.append([round(c, 3) for p in pts for c in (p.x, p.y, p.z)])

        with open('out/mesh.csv', 'w') as fh:
            json.dump({'v': V, 't': T, 'f': F, 'e': E,
                       'box': [round(x, 3) for x in (bb.xmin, bb.ymin, bb.zmin, bb.xmax, bb.ymax, bb.zmax)]}, fh, separators=(',', ':'))
        print('ok', len(V) // 3, len(T) // 3, len(E))
        """;

    /// <summary>取网格：有现成的直接给，没有就转一次。转不了时 Mesh 为空，Error 是给人看的原因；Unavailable：计算环境连不上（等会儿再试可能就好）。</summary>
    public async Task<(Stream? Mesh, string? Error, bool Unavailable)> GetAsync(Guid id, string fileKey, CancellationToken ct)
    {
        var key = KeyOf(id);
        if (await storage.ExistsAsync(key, ct)) return (await storage.OpenAsync(key, ct), null, false);
        byte[] step;
        await using (var src = await storage.OpenAsync(fileKey, ct))
        {
            using var buf = new MemoryStream();
            await src.CopyToAsync(buf, ct);
            step = buf.ToArray();
        }
        var url = await config.GetStringAsync(ConfigKeys.SandboxUrl, "http://sandbox:8000", ct);
        SandboxClient.RunResult run;
        try { run = await sandbox.RunAsync(url, Script, 100, ct, [new SandboxClient.InFile("model.step", step)]); }
        catch (Exception ex) when (ex is HttpRequestException or TaskCanceledException or System.Text.Json.JsonException && !ct.IsCancellationRequested)
        {
            logger.LogWarning(ex, "三维预览：计算环境没连上，文件 {Id}", id);
            return (null, "计算环境现在连不上，三维预览暂时看不了；模型文件可以照常下载。", true);
        }
        var mesh = run.Files?.FirstOrDefault(f => f.Name == "mesh.csv")?.Data;
        if (mesh is null || mesh.Length < 40)
        {
            var text = run.Error ?? run.Stdout;
            logger.LogWarning("三维预览：模型 {Id} 没转成网格。{Error}", id, text.Length > 800 ? text[^800..] : text);
            return (null, "这个模型没能转成网页上能看的样子（转换没成功）；模型文件可以照常下载，用 CAD 软件打开。", false);
        }
        await storage.SaveAtAsync(key, new MemoryStream(mesh), ct);
        return (new MemoryStream(mesh), null, false);
    }
}
