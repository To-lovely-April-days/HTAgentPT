using HT.Agent.Application.Abstractions;
using HT.Agent.Domain;
using HT.Agent.Domain.Entities;
using HT.Agent.Infrastructure.Persistence;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;

namespace HT.Agent.Api.Controllers;

/// <summary>前台「技能库」（客户设计稿「技能库」「技能库弹窗」「技能库确认卸载」）：
/// 按场景分栏列出这个人能用的技能，看详情，装上 / 卸载。默认全都装着；卸载只管自己——
/// 「＋ → 技能」里不再列，助手答这个人的问题时也不翻看。技能本身照旧在后台「技能」里管。</summary>
[ApiController]
[Route("api/skill-store")]
[Authorize]
public class SkillStoreController(AppDbContext db, ICurrentUser me) : ControllerBase
{
    /// <summary>技能库里的说法：哪一栏、卡片上那句话、详情里的长描述、示例的问和答、用哪张图。没写到的用技能自己的「什么时候用」。</summary>
    public record Entry(string Cat, string? Blurb = null, string? Detail = null, string? In = null, string? Out = null, string? Icon = null);

    public static readonly string[] Cats = ["工艺与过程", "反应与合成", "设备与装备", "安全与控制", "生产与运营", "工程设计", "通用工具"];

    /// <summary>排列顺序就是「全部」里的顺序：设计稿上那 18 个在前（卡片上的话照稿），其余按栏补在后面。</summary>
    public static readonly (string Code, Entry E)[] Catalog =
    [
        ("research-to-selection", new("工艺与过程",
            "研读客户工艺、工况、介质、产能、场地、法规要求，把客户给出的技术资料，转化成适合我方设备 / 工艺的选型参数，确定型号、材质、规格。",
            "研读客户工艺、工况、介质、产能、场地、法规要求，把客户给出的技术资料，转化成适合我方设备 / 工艺的选型参数，确定型号、材质、规格。属于化工售前技术、工艺工程师、设备应用工程师的核心前置能力，承接客户原始需求，输出可靠选型基础，是报价、方案、技术协议的源头。选型对象可以是反应器、塔器、换热器、泵阀、分离设备、膜组件、干燥 / 过滤设备、成套工艺包等",
            "我们要处理异丙醇水溶液，进料 1800 kg/h，异丙醇 70%，要求塔顶≥99%，塔底≤0.3%，原料有波动、弱腐蚀，Zone2 防爆，层高有限，蒸汽 0.4MPaG，循环水 30℃。能不能帮选型？",
            "采用常压规整填料精馏塔。塔径预估 φ800，填料为金属波纹填料，接触物料 304L；再沸器约 42㎡，冷凝器约 55㎡；泵防爆 Ex d IIB T3。可满足纯度指标，塔高适配现场限制。风险：有机酸长期存在有腐蚀隐患，原料超 ±5% 波动时纯度需复核。")),
        ("tech-agreement", new("生产与运营",
            "买卖双方约定设备标准、性能、验收、质保、供货范围的正式技术文件。客户标准 / 招标文件要求和我方方案不一致时，逐条写明差异、是否接受、理由，分正偏离、负偏离、无偏离。",
            In: "客户招标文件要求反应釜设计压力 1.6 MPa、材质 316L、带夹套，我们的方案是 1.0 MPa、304。帮我逐条写偏离表。")),
        ("quotation", new("生产与运营",
            "给客户正式报价函，包含价格、交付周期、付款、供货范围、报价有效期。内部核算物料、加工、外协、人工、运输、管理费等，算出底线成本，支撑定价。",
            In: "客户要一台 50 L 高压反应釜，带磁力搅拌和夹套，帮我出一份报价答复。")),
        ("solution-compare", new("生产与运营",
            "整理我方技术优势、参数、材质、能耗、运维、交付、售后，对标竞争对手产品，做成对比表，用于汇报、说服客户。",
            In: "把我们的连续流反应器和竞品列一张对比表，比参数、材质、能耗、售后。")),
        ("english-email", new("通用工具",
            "对外（海外客户、外资业主）写技术沟通邮件；翻译技术规格、图纸、标准、协议，保证化工专业术语准确",
            In: "把这段技术澄清写成英文邮件发给海外客户：设计温度按 250℃，法兰按 HG/T 20592。")),
        ("inquiry-clarify", new("生产与运营",
            "收到客户模糊的询价文件，针对不清楚的介质、工况、标准、供货边界、验收要求发函确认，避免后续方案和报价出错",
            In: "客户只说要一台加氢反应釜，别的都没给，我该回哪些问题确认？")),
        ("operating-procedure", new("生产与运营",
            "设备或装置投用后给操作工使用：开机、停机、正常操作、参数调节、异常处置、安全注意事项。",
            In: "帮我写一份高压反应釜的开停车操作规程，给操作工用。")),
        ("excel-files", new("通用工具",
            "报价单：结构化呈现分项价格。计算表：做工艺核算、压降、换热、容积、负荷、材料用量等计算，自动校验参数。",
            In: "把这几项配件的单价和数量做成一张 Excel 报价单，自动算合计。")),
        ("pdf-files", new("通用工具",
            "文档处理：合并多份图纸 / 资料、拆分 PDF、加上公司水印、版本标记，对外交付资料规范统一",
            In: "把这三份图纸 PDF 合成一份，每页加上公司水印。")),
        ("ppt-files", new("通用工具",
            "面向客户 / 内部评审的汇报材料：项目概况、工艺路线、设备方案、优势、业绩、进度、风险、报价概要",
            In: "根据这份技术方案做一份给客户汇报的 PPT。")),
        ("word-files", new("通用工具",
            "技术协议、规格书、方案稿多方评审，开启修订模式留修改痕迹，加批注说明修改原因，方便会审。",
            In: "在这份技术协议上用修订模式改，改的地方加批注说明原因。")),
        ("vessel-drawing", new("工程设计",
            "三维模型：反应釜、换热器、储罐、撬装、机架、零件都可以建，右边能直接转着看，用于方案展示、布局校核。外形图：普通立式容器的二维图纸，表达外轮廓、安装尺寸、接口位置。",
            In: "建一个 2 L 桌面反应釜的三维模型：平盖法兰、夹套、顶部搅拌，放在机架上。")),
        ("pfd-pid", new("工程设计",
            "PFD 工艺流程图：物料走向、设备、主要物流参数，体现工艺逻辑；P&ID 管道仪表图：管道、阀门、仪表、联锁、安全附件，是施工、自控、操作核心图纸。",
            In: "画一张加氢反应工段的 PFD，再出 P&ID，标出阀门和联锁。")),
        ("calculation-report", new("工程设计",
            "正式版计算文档：换热、强度、压降、泵选型、容器、塔器等，写明输入条件、标准依据、计算过程、结果结论，用于审核、报批。",
            In: "把夹套换热面积的计算写成一份正式计算书。")),
        ("datasheet", new("工程设计",
            "数据表：固定表格，罗列设备设计压力温度、材质、介质、容量、接口、检验标准等参数；规格书：完整描述设备设计、制造、检验、供货、验收要求。",
            In: "为这台反应釜出一份设备数据表。")),
        ("hazop-risk", new("安全与控制",
            "危险与可操作性分析：组织团队逐条分析工艺 / 设备偏离正常工况会带来什么危险、后果、现有保护措施，提出整改建议；配套其他风险评估（如 LOPA）",
            In: "对这个硝化反应工段做 HAZOP 分析，列出偏离、后果和建议措施。")),
        ("literature-review", new("工艺与过程",
            "检索标准、期刊、专利、行业案例，针对新工艺、新材料、特殊工况，收集技术依据，支撑方案论证。",
            In: "查一下连续流硝化反应的文献，一般在什么温度和停留时间下做。")),
        ("process-sim", new("工艺与过程",
            "DWSIM 是开源化工流程模拟软件：输入组分、物性、操作条件，模拟精馏、换热、反应、分离等单元，得到流量、温度压力、相态、能耗，用于工艺设计和校核。",
            In: "用 DWSIM 模拟乙醇—水精馏，看塔顶纯度和再沸器负荷。")),

        ("physical-properties", new("工艺与过程", Icon: "literature-review")),
        ("piping-flow", new("工艺与过程", Icon: "pfd-pid")),
        ("heat-transfer-jacket", new("工艺与过程", Icon: "calculation-report")),
        ("chemistry-reactions", new("反应与合成", Icon: "literature-review")),
        ("reaction-equilibrium", new("反应与合成", Icon: "process-sim")),
        ("batch-reactor-sim", new("反应与合成", Icon: "process-sim")),
        ("reactor-temp-control", new("反应与合成", Icon: "calculation-report")),
        ("equipment-selection", new("设备与装备", Icon: "research-to-selection")),
        ("pressure-vessel", new("设备与装备", Icon: "vessel-drawing")),
        ("agitation-sealing", new("设备与装备", Icon: "vessel-drawing")),
        ("flange-gasket-bolt", new("设备与装备", Icon: "datasheet")),
        ("material-selection", new("设备与装备", Icon: "research-to-selection")),
        ("control-valve", new("设备与装备", Icon: "datasheet")),
        ("gas-charge", new("设备与装备", Icon: "calculation-report")),
        ("maintenance-spares", new("生产与运营", Icon: "operating-procedure")),
        ("troubleshooting", new("生产与运营", Icon: "inquiry-clarify")),
        ("chemical-safety", new("安全与控制", Icon: "hazop-risk")),
        ("hazard-process", new("安全与控制", Icon: "hazop-risk")),
        ("thermal-risk", new("安全与控制", Icon: "hazop-risk")),
        ("explosion-purge", new("安全与控制", Icon: "hazop-risk")),
        ("pressure-relief", new("安全与控制", Icon: "hazop-risk")),
        ("instrumentation-control", new("安全与控制", Icon: "pfd-pid")),
        ("drawings-charts", new("工程设计", Icon: "ppt-files")),
    ];

    /// <summary>公司介绍、产品目录这类问一句就自动用上的，不当成技能摆出来（也不让卸载）。</summary>
    private static readonly string[] NotInStore = ["公司与产品"];

    private async Task<List<AssistantSkill>> MineAsync(CancellationToken ct)
    {
        var rows = await db.AssistantSkills.AsNoTracking()
            .Where(s => s.CompanyId == me.CompanyId && s.Status == SkillStatus.Enabled && !NotInStore.Contains(s.Category))
            .ToListAsync(ct);
        var internalUser = me.Permissions.Contains(PermissionKeys.QaInternal);
        return rows.Where(r => r.Roles.Count == 0 ? internalUser : r.Roles.Contains(me.RoleCode, StringComparer.OrdinalIgnoreCase)).ToList();
    }

    private Task<string?> OffRawAsync(CancellationToken ct)
        => db.Users.AsNoTracking().Where(u => u.Id == me.UserId).Select(u => u.SkillsOff).FirstOrDefaultAsync(ct);

    private static Entry EntryOf(AssistantSkill s)
        => Catalog.FirstOrDefault(c => c.Code == s.Code).E ?? new Entry("通用工具");

    private static int OrderOf(string code)
    {
        var i = Array.FindIndex(Catalog, c => c.Code == code);
        return i < 0 ? int.MaxValue : i;
    }

    /// <summary>技能库的卡片：栏目、名字、卡片上那句话、图、装没装、能不能在「＋」里点着用。</summary>
    [HttpGet]
    public async Task<IActionResult> List(CancellationToken ct)
    {
        var off = CodeList.Parse(await OffRawAsync(ct));
        var list = (await MineAsync(ct))
            .OrderBy(s => OrderOf(s.Code)).ThenBy(s => s.Name)
            .Select(s =>
            {
                var e = EntryOf(s);
                return new
                {
                    s.Code, s.Name, category = e.Cat, blurb = e.Blurb ?? s.Description,
                    icon = e.Icon ?? (e.Blurb is not null ? s.Code : null),
                    installed = !off.Contains(s.Code), usable = s.InMenu
                };
            }).ToList();
        return Ok(new { categories = Cats, skills = list });
    }

    /// <summary>详情（弹窗）：技能描述、示例的问和答。</summary>
    [HttpGet("{code}")]
    public async Task<IActionResult> Detail(string code, CancellationToken ct)
    {
        var s = (await MineAsync(ct)).FirstOrDefault(x => x.Code == code);
        if (s is null) return NotFound(new { code = "NOT_FOUND", message = "没有这个技能" });
        var e = EntryOf(s);
        var off = CodeList.Parse(await OffRawAsync(ct));
        return Ok(new
        {
            s.Code, s.Name, category = e.Cat, icon = e.Icon ?? (e.Blurb is not null ? s.Code : null),
            detail = e.Detail ?? e.Blurb ?? s.Description,
            exampleIn = e.In, exampleOut = e.Out,
            installed = !off.Contains(s.Code), usable = s.InMenu
        });
    }

    /// <summary>装上（从自己的卸载名单里拿掉）。</summary>
    [HttpPut("{code}/install")]
    public Task<IActionResult> Install(string code, CancellationToken ct) => SetAsync(code, true, ct);

    /// <summary>卸载：只管自己。</summary>
    [HttpDelete("{code}/install")]
    public Task<IActionResult> Uninstall(string code, CancellationToken ct) => SetAsync(code, false, ct);

    private async Task<IActionResult> SetAsync(string code, bool on, CancellationToken ct)
    {
        if (!(await MineAsync(ct)).Any(x => x.Code == code)) return NotFound(new { code = "NOT_FOUND", message = "没有这个技能" });
        var off = CodeList.Parse(await OffRawAsync(ct));
        if (on) off.Remove(code); else if (!off.Contains(code)) off.Add(code);
        var raw = CodeList.Write(off);
        await db.Users.Where(u => u.Id == me.UserId).ExecuteUpdateAsync(x => x.SetProperty(u => u.SkillsOff, raw), ct);
        return Ok(new { code, installed = on });
    }
}
