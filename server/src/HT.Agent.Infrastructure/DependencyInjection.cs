using HT.Agent.Application.Abstractions;
using HT.Agent.Application.Logic;
using HT.Agent.Infrastructure.Auth;
using HT.Agent.Infrastructure.Clients;
using HT.Agent.Infrastructure.Persistence;
using HT.Agent.Infrastructure.Services;
using HT.Agent.Infrastructure.Storage;
using HT.Agent.Infrastructure.Workers;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;

namespace HT.Agent.Infrastructure;

public static class DependencyInjection
{
    public static IServiceCollection AddInfrastructure(this IServiceCollection services, IConfiguration config)
    {
        services.Configure<PersistenceOptions>(config.GetSection("Persistence"));
        services.Configure<JwtOptions>(config.GetSection("Jwt"));
        services.Configure<StorageOptions>(config.GetSection("Storage"));
        services.Configure<NodeOptions>(config.GetSection("Node"));

        services.AddDbContext<AppDbContext>((sp, options) =>
        {
            var conn = config.GetConnectionString("Default")
                ?? throw new InvalidOperationException("缺少连接串 ConnectionStrings:Default");
            options.UseNpgsql(conn, o => o.UseVector());
        });

        services.AddMemoryCache();
        services.AddHttpClient("model");
        // 通用助手：一轮里可能先思考再输出长回答，给足时间
        // 助手的模型调用：长回答写十几分钟也正常，不设总时限；卡住（几分钟没有新内容）由调用方判断、重试
        services.AddHttpClient("assistant", c => c.Timeout = Timeout.InfiniteTimeSpan);
        // 解析请求各自按「解析超时」设置截止（大 PDF 要十几分钟）；HttpClient 默认 100 秒会先把它掐掉
        services.AddHttpClient("parser", c => c.Timeout = Timeout.InfiniteTimeSpan);
        services.AddHttpClient("sync");

        services.AddSingleton<IPasswordHasher, Pbkdf2PasswordHasher>();
        services.AddSingleton<IJwtIssuer, JwtIssuer>();
        services.AddSingleton<IAuditWriter, AuditWriter>();
        services.AddSingleton<IRuntimeConfig, RuntimeConfig>();
        services.AddSingleton<IFileStorage, LocalFileStorage>();

        // 四个模型槽位（对话/向量化/重排/解析）全部经 Switching* 客户端按运行时配置选择——
        // 在线接口与本地部署在「系统设置」里切，改后即时生效不用重启（FR-9.6）。
        // 部署期 Models:UseStubs / Models:Parser 只作为运行时未选择时的兜底默认。
        services.AddSingleton<StubChatClient>();
        services.AddSingleton<OpenAiChatClient>();
        services.AddSingleton<IChatModelClient, SwitchingChatClient>();
        services.AddSingleton<StubEmbeddingClient>();
        services.AddSingleton<HttpEmbeddingClient>();
        services.AddSingleton<IEmbeddingClient, SwitchingEmbeddingClient>();
        services.AddSingleton<StubRerankClient>();
        services.AddSingleton<HttpRerankClient>();
        services.AddSingleton<IRerankClient, SwitchingRerankClient>();
        services.AddSingleton<StubParserClient>();
        services.AddSingleton<HttpParserClient>();
        services.AddSingleton<MinerUParserClient>();
        services.AddSingleton<MinerUOnlineParserClient>();
        services.AddSingleton<OfficeParser>();
        services.AddSingleton<IDocumentParserClient, SwitchingParserClient>();

        services.AddScoped<IAuthService, AuthService>();
        services.AddSingleton<RemoteGateCache>();
        services.AddScoped<IRemoteKeyService, RemoteKeyService>();
        services.AddScoped<IUserAdminService, UserAdminService>();
        services.AddScoped<IRoleService, RoleService>();
        services.AddScoped<IVocabService, VocabService>();
        services.AddScoped<IKnowledgeBaseService, KnowledgeBaseService>();
        services.AddScoped<IDocumentService, DocumentService>();
        services.AddScoped<ICorpusReviewService, CorpusReviewService>();
        services.AddScoped<IDocAccess, DocAccess>();
        services.AddScoped<IDriveService, DriveService>();
        services.AddScoped<ISignupService, SignupService>();
        services.AddScoped<IPositionService, PositionService>();
        services.AddScoped<IOrgImportService, OrgImportService>();
        // 钉钉通讯录：单独一个客户端，不记请求日志（凭证带在地址上，不能进日志）
        services.AddHttpClient("dingtalk", c => c.Timeout = TimeSpan.FromSeconds(20)).RemoveAllLoggers();
        services.AddSingleton<DingTalkClient>();
        services.AddScoped<DingTalkSyncService>();
        services.AddScoped<AvatarService>();   // 头像：第一次用到时从钉钉下载存一份
        services.AddScoped<IOrgService, OrgService>();
        services.AddScoped<IMemoryService, MemoryService>();
        services.AddScoped<IPriceService, PriceService>();
        services.AddScoped<HomeService>();
        services.AddScoped<WeatherService>();
        services.AddScoped<AdminHomeService>();
        services.AddHttpClient("weather", c => c.Timeout = TimeSpan.FromSeconds(8));
        services.AddSingleton<ModelContextProbe>();
        services.AddScoped<IProjectService, ProjectService>();
        services.AddScoped<IFaultCaseService, FaultCaseService>();
        services.AddScoped<ITranslationService, TranslationService>();
        services.AddScoped<ITermService, TermService>();
        services.AddScoped<ISharedSyncService, SharedSyncService>();
        services.AddScoped<IPublishService, PublishService>();
        services.AddScoped<ICustomerService, CustomerService>();
        services.AddScoped<IPortalService, PortalService>();
        services.AddScoped<ITemplateService, TemplateService>();
        services.AddScoped<IGenerationService, GenerationService>();
        services.AddScoped<IGenerationChatService, GenerationChatService>();
        services.AddScoped<IProjectQueryPlanner, ProjectQueryPlanner>();
        services.AddScoped<IProjectResearchAgent, ProjectResearchAgent>();
        services.AddScoped<IClauseService, ClauseService>();
        services.AddScoped<ICaseReviewService, CaseReviewService>();
        services.AddScoped<IRetrievalService, RetrievalService>();
        services.AddScoped<IMultiAgentQaService, MultiAgentQaService>();
        services.AddScoped<IQaService, QaService>();
        services.AddScoped<EvoOverlay>();
        services.AddScoped<IAssistantService, AssistantService>();
        services.AddSingleton<IToolChatClient, OpenAiToolChatClient>();
        // 助手工具的出站客户端：沙箱/PubChem/搜索共用 tools；打开网页走 webfetch（只连公网地址）
        services.AddHttpClient("tools", c => c.Timeout = TimeSpan.FromSeconds(60));
        // 运行代码（最长 120 秒）和检查做好的文件（LibreOffice 转一遍）要更久，另起一个
        services.AddHttpClient("sandbox", c => c.Timeout = TimeSpan.FromSeconds(240));
        services.AddHttpClient("dwsim", c => c.Timeout = TimeSpan.FromSeconds(200));
        // 图像服务：一张约 7 秒，一次出两张，前面有人在出还要排队
        services.AddHttpClient("imagegen", c => c.Timeout = TimeSpan.FromSeconds(180));
        // 内置浏览器的实时画面：一直开着的流，不设超时（员工关掉面板就断）
        services.AddHttpClient("browser-stream", c => c.Timeout = Timeout.InfiniteTimeSpan);
        services.AddHttpClient("webfetch", c => c.Timeout = TimeSpan.FromSeconds(15))
            .ConfigurePrimaryHttpMessageHandler(WebFetcher.CreateHandler);
        // 文献任务下全文：同样连接前拦内网地址，PDF 大，超时放宽
        services.AddHttpClient("litfetch", c => c.Timeout = TimeSpan.FromSeconds(90))
            .ConfigurePrimaryHttpMessageHandler(WebFetcher.CreateHandler);
        services.AddSingleton<SandboxClient>();
        services.AddSingleton<ModelMeshService>();   // 三维模型（STEP）转成网页上能看的网格
        services.AddSingleton<OfficeCheckClient>();
        services.AddSingleton<PaperCoverService>();
        services.AddSingleton<JournalCoverService>();
        services.AddSingleton<CnJournalService>();   // 化工学报、化工进展：从期刊官网取新论文
        services.AddSingleton<LeadService>();        // 商机线索：每天用联网搜索找招标、采购、环评公告
        services.AddSingleton<BrowserClient>();
        services.AddSingleton<DwsimClient>();
        services.AddSingleton<ImageGenClient>();
        // 钉钉、ERP 的 MCP 接入：客户端、后端自带的两个 MCP 服务、它们之间的口令
        services.AddHttpClient("mcp", c => c.Timeout = TimeSpan.FromSeconds(120));
        services.AddSingleton<ConnectorMcpSecret>();
        services.AddSingleton<ConnectorMcpClient>();
        services.AddScoped<ConnectorMcpServer>();
        services.AddScoped<ProcessSimRunner>();
        services.AddSingleton<BrowserActivity>();
        services.AddScoped<HazardCatalog>();
        services.AddScoped<PptTemplateService>();
        services.AddScoped<PptDesignService>();
        // 电脑助手：桥要全站一份（回话的请求和等着的那个请求不是同一个）
        services.AddSingleton<PcBridge>();
        services.AddSingleton<PcMemory>();
        services.AddScoped<PcAgentService>();
        services.AddScoped<PcHandoff>();
        services.AddSingleton<PubChemClient>();
        services.AddSingleton<SearxClient>();
        services.AddSingleton<WebFetcher>();
        services.AddSingleton<LiteratureClient>();
        services.AddSingleton<AcademicClient>();
        services.AddScoped<IChatAttachmentService, ChatAttachmentService>();
        services.AddScoped<IVisionClient, OpenAiVisionClient>();
        services.AddScoped<Vision.ImageDescriber>();

        services.AddScoped<BackupService>();
        services.AddHostedService<ParseWorker>();
        services.AddHostedService<AttachmentParseWorker>();
        services.AddHostedService<BackupWorker>();
        services.AddHostedService<MadeFileCleanupWorker>();
        services.AddHostedService<PptTemplateImportWorker>();
        services.AddHostedService<LitTaskWorker>();
        services.AddHostedService<CnJournalWorker>();
        services.AddHostedService<LeadWorker>();
        return services;
    }
}
