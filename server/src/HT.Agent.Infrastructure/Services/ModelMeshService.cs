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
    public const int Version = 4;
    public static string KeyOf(Guid id, int version = Version) => version <= 1 ? $"made/{id:N}-mesh.json" : $"made/{id:N}-mesh{version}.json";
    /// <summary>这个文件可能存过的所有网格（各个版本的），删文件时一起删。</summary>
    public static IEnumerable<string> KeysOf(Guid id) => Enumerable.Range(1, Version).Select(v => KeyOf(id, v));

    /// <summary>转换用的代码。v 顶点坐标（每 3 个数一个点，毫米），t 三角形（每 3 个数是 3 个顶点号），e 棱线（每条是一串点的坐标），box 外包尺寸，
    /// parts 零件（名字、颜色、它的三角形和棱线是哪一段、它自己的外包尺寸；一样的有几件、单件尺寸、是不是圆的；材料、做法、重量；
    /// 有几件时每一件各自的范围）：装配文件按里面的零件分（名字和颜色读文件里带的，材料和做法读 htcad.build 写在文件开头注释里的），
    /// 没有零件结构的按实体分。预览靠它按零件上色、列零件明细、拆开看、按做法摆开看。</summary>
    public const string Script = """
        import json
        import cadquery as cq

        def plain():
            objs = cq.importers.importStep('in/model.step').vals()
            s = objs[0] if len(objs) == 1 else cq.Compound.makeCompound(objs)
            solids = s.Solids()
            if 1 < len(solids) <= 300:
                return [('', None, x) for x in solids]
            return [('', None, s)]

        def named():
            # 装配文件里每个零件的名字、颜色、位置（htcad.build 导出的带这些；SolidWorks 等导出的装配也带）
            from OCP.STEPCAFControl import STEPCAFControl_Reader
            from OCP.TDocStd import TDocStd_Document
            from OCP.TCollection import TCollection_ExtendedString
            from OCP.XCAFDoc import XCAFDoc_DocumentTool, XCAFDoc_ColorType
            from OCP.TDF import TDF_LabelSequence, TDF_Label
            from OCP.TDataStd import TDataStd_Name
            from OCP.Quantity import Quantity_Color
            from OCP.TopLoc import TopLoc_Location
            doc = TDocStd_Document(TCollection_ExtendedString('XmlOcaf'))
            rd = STEPCAFControl_Reader()
            rd.SetNameMode(True)
            rd.SetColorMode(True)
            rd.ReadFile('in/model.step')
            if not rd.Transfer(doc):
                return []
            st = XCAFDoc_DocumentTool.ShapeTool_s(doc.Main())
            ct = XCAFDoc_DocumentTool.ColorTool_s(doc.Main())

            def name_of(label):
                a = TDataStd_Name()
                if not label.FindAttribute(TDataStd_Name.GetID_s(), a):
                    return ''
                n = a.Get().ToExtString()
                try:
                    n = n.encode('latin-1').decode('utf-8')      # 中文名在文件里是按 UTF-8 一个字节一个字节存的
                except Exception:
                    pass
                if n.endswith('_part'):
                    n = n[:-5]
                return '' if n.startswith('Open CASCADE') or n.isdigit() else n.strip()

            def color_of(label, shape):
                c = Quantity_Color()
                for t in (XCAFDoc_ColorType.XCAFDoc_ColorSurf, XCAFDoc_ColorType.XCAFDoc_ColorGen):
                    if ct.GetColor_s(label, t, c) or ct.GetColor(shape, t, c):
                        return [round(c.Red(), 3), round(c.Green(), 3), round(c.Blue(), 3)]
                return None

            out = []
            def walk(label, loc, name, color, depth):
                if depth > 12 or len(out) >= 300:
                    return
                if st.IsAssembly_s(label):
                    comps = TDF_LabelSequence()
                    st.GetComponents_s(label, comps)
                    for i in range(1, comps.Length() + 1):
                        comp = comps.Value(i)
                        ref = TDF_Label()
                        if st.GetReferredShape_s(comp, ref):
                            walk(ref, loc.Multiplied(st.GetLocation_s(comp)), name_of(ref) or name_of(comp) or name,
                                 color_of(comp, st.GetShape_s(comp)) or color, depth + 1)
                else:
                    shape = st.GetShape_s(label)
                    col = color_of(label, shape) or color
                    if col is None:
                        # 一个零件由几件组成（均布的支腿）时，颜色记在里面每一件上
                        try:
                            for sub in cq.Shape.cast(shape).Solids()[:1]:
                                col = color_of(label, sub.wrapped)
                        except Exception:
                            col = None
                    out.append((name_of(label) or name, col, cq.Shape.cast(shape.Moved(loc))))
            free = TDF_LabelSequence()
            st.GetFreeShapes(free)
            for i in range(1, free.Length() + 1):
                walk(free.Value(i), TopLoc_Location(), name_of(free.Value(i)), None, 0)
            return [p for p in out if p[2].Faces()]

        def notes():
            # htcad.build 写在文件开头注释里的：每个零件的材料、做法
            try:
                import base64, re
                with open('in/model.step', 'rb') as fh:
                    head = fh.read(400000)
                m = re.search(rb'/\* htcad-meta\s+([A-Za-z0-9+/=\s]+?)\*/', head)
                return json.loads(base64.b64decode(m.group(1))).get('parts', {}) if m else {}
            except Exception:
                return {}

        def pieces(s):
            # 一个零件名下有几件一样的（均布的支腿、接管）就分开记，摆开、拆开时一件一件挪
            try:
                solids = s.Solids()
                if 1 < len(solids) <= 60:
                    vols = [x.Volume() for x in solids]
                    if max(vols) - min(vols) <= max(vols) * 0.01:
                        return solids
            except Exception:
                pass
            return [s]

        def size(one):
            # 单件多大、是不是圆的（圆的写直径和长）
            try:
                b = one.BoundingBox()
                d = [b.xlen, b.ylen, b.zlen]
                try:
                    # 精确的外包尺寸（上面那个带着离散的误差，会多出零点几毫米）
                    from OCP.Bnd import Bnd_Box
                    from OCP.BRepBndLib import BRepBndLib
                    bb = Bnd_Box()
                    BRepBndLib.AddOptimal_s(one.wrapped, bb, False, False)
                    x0, y0, z0, x1, y1, z1 = bb.Get()
                    d = [x1 - x0, y1 - y0, z1 - z0]
                except Exception:
                    pass
                r = -1
                curved = any(f.geomType() != 'PLANE' for f in one.Faces())
                for a in range(3):
                    u, v = (a + 1) % 3, (a + 2) % 3
                    if curved and d[u] > 0 and abs(d[u] - d[v]) <= d[u] * 0.01:
                        c = b.center.toTuple()
                        far = max([((p.toTuple()[u] - c[u]) ** 2 + (p.toTuple()[v] - c[v]) ** 2) ** 0.5 for p in one.Vertices()] or [0.0])
                        if far <= d[u] / 2 * 1.02:
                            r = a
                            break
                return [round(x, 1) for x in d], r
            except Exception:
                return None, -1

        def smooth(s):
            # 两个面光滑相接的那条棱（圆角和平面之间、筒体和过渡段之间）不是真的棱，不画
            out = set()
            try:
                from OCP.BRepLib import BRepLib
                from OCP.BRep import BRep_Tool
                from OCP.TopExp import TopExp
                from OCP.TopAbs import TopAbs_EDGE, TopAbs_FACE
                from OCP.TopTools import TopTools_IndexedDataMapOfShapeListOfShape
                from OCP.TopoDS import TopoDS
                from OCP.GeomAbs import GeomAbs_C0
                BRepLib.EncodeRegularity_s(s.wrapped, 0.05)
                mp = TopTools_IndexedDataMapOfShapeListOfShape()
                TopExp.MapShapesAndAncestors_s(s.wrapped, TopAbs_EDGE, TopAbs_FACE, mp)
                for i in range(1, mp.Extent() + 1):
                    fs = list(mp.FindFromIndex(i))
                    if len(fs) != 2:
                        continue
                    e = TopoDS.Edge_s(mp.FindKey(i))
                    if BRep_Tool.Continuity_s(e, TopoDS.Face_s(fs[0]), TopoDS.Face_s(fs[1])) != GeomAbs_C0:
                        out.add(cq.Edge(e).hashCode())
            except Exception:
                return set()
            return out

        def load():
            try:
                parts = named()
            except Exception:
                parts = []
            # 没有零件结构的（整台是一个零件）按实体分
            return parts if len(parts) > 1 else plain()

        def mesh(parts, lin, ang):
            V, T, E, P = [], [], [], []
            meta = notes()
            for name, color, s in parts:
                t0, e0 = len(T) // 3, len(E)
                # lin 是弦和弧之间最多差多少毫米，ang 是相邻两小段最多拐多少弧度（圆看着圆不圆主要看它）
                try:
                    from OCP.BRepMesh import BRepMesh_IncrementalMesh
                    BRepMesh_IncrementalMesh(s.wrapped, lin, False, ang, True)
                except Exception:
                    s.mesh(lin, ang)
                # 不画的棱：回转面（圆筒、封头）自己接缝的那条线，和两个面光滑相接的棱
                skip = smooth(s)
                try:
                    from OCP.BRep import BRep_Tool
                    for f in s.Faces():
                        for e in f.Edges():
                            if BRep_Tool.IsClosed_s(e.wrapped, f.wrapped):
                                skip.add(e.hashCode())
                except Exception:
                    pass
                each = pieces(s)
                sub = []
                for one in each:
                    pt, pe = len(T) // 3, len(E)
                    for f in one.Faces():
                        try:
                            vs, ts = f.tessellate(lin * 2, ang)
                        except Exception:
                            continue                       # 个别面离散不出来就跳过，别的面照常显示
                        base = len(V) // 3
                        for p in vs:
                            V.extend((round(p.x, 3), round(p.y, 3), round(p.z, 3)))
                        for t in ts:
                            T.extend((base + t[0], base + t[1], base + t[2]))
                    for e in one.Edges():
                        if len(E) >= 6000:
                            break
                        try:
                            if e.hashCode() in skip:
                                continue
                            k = 2 if e.geomType() == 'LINE' else 49
                            pts = [e.positionAt(i / (k - 1)) for i in range(k)]
                        except Exception:
                            continue                       # 长度为零的棱（封头的顶点）取不了点
                        E.append([round(c, 3) for p in pts for c in (p.x, p.y, p.z)])
                    ob = one.BoundingBox()
                    sub.append([pt, len(T) // 3 - pt, pe, len(E) - pe] + [round(x, 3) for x in (ob.xmin, ob.ymin, ob.zmin, ob.xmax, ob.ymax, ob.zmax)])
                b = s.BoundingBox()
                d, r = size(each[0])
                note = meta.get(name) or {}
                part = {'n': name, 'c': color, 't': [t0, len(T) // 3 - t0], 'e': [e0, len(E) - e0],
                        'b': [round(x, 3) for x in (b.xmin, b.ymin, b.zmin, b.xmax, b.ymax, b.zmax)],
                        'q': len(each), 'd': d, 'r': r, 'm': str(note.get('m') or '')[:40], 'k': str(note.get('k') or '')[:20]}
                if isinstance(note.get('w'), (int, float)) and note.get('w') > 0:
                    part['w'] = round(float(note['w']), 3)
                if len(sub) > 1:
                    part['p'] = sub
                P.append(part)
            return V, T, E, P

        parts = load()
        boxes = [s.BoundingBox() for _, _, s in parts]
        box = [min(b.xmin for b in boxes), min(b.ymin for b in boxes), min(b.zmin for b in boxes),
               max(b.xmax for b in boxes), max(b.ymax for b in boxes), max(b.zmax for b in boxes)]
        diag = max(sum((box[i + 3] - box[i]) ** 2 for i in range(3)) ** 0.5, 1e-6)

        # 先按细的离散；三角形太多（文件太大、网页转不动）就放粗一档。离散的结果记在模型上，放粗要重新读一遍模型
        for n, (div, ang) in enumerate(((4000.0, 0.09), (1500.0, 0.16), (500.0, 0.3))):
            if n:
                parts = load()
            V, T, E, P = mesh(parts, max(diag / div, 0.002), ang)
            if len(T) // 3 <= 200000:
                break

        with open('out/mesh.csv', 'w') as fh:
            json.dump({'v': V, 't': T, 'e': E, 'parts': P, 'box': [round(x, 3) for x in box]}, fh, separators=(',', ':'), ensure_ascii=False)
        print('ok', len(V) // 3, len(T) // 3, len(E), len(P))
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
