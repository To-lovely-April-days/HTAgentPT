using System.Text.Json;
using HT.Agent.Application.Logic;
using HT.Agent.Domain;
using HT.Agent.Domain.Entities;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.ChangeTracking;
using Microsoft.EntityFrameworkCore.Storage.ValueConversion;
using Microsoft.Extensions.Options;

namespace HT.Agent.Infrastructure.Persistence;

public class PersistenceOptions
{
    /// <summary>向量维度随向量化模型定（默认 bge-m3 的 1024）。换模型改维度须全量重建（E15）。</summary>
    public int VectorDimension { get; set; } = 1024;
}

public class AppDbContext(DbContextOptions<AppDbContext> options, IOptions<PersistenceOptions> persistence)
    : DbContext(options)
{
    private readonly int _dim = persistence.Value.VectorDimension;

    public override int SaveChanges(bool acceptAllChangesOnSuccess)
    {
        StripNul();
        return base.SaveChanges(acceptAllChangesOnSuccess);
    }

    public override Task<int> SaveChangesAsync(bool acceptAllChangesOnSuccess, CancellationToken ct = default)
    {
        StripNul();
        return base.SaveChangesAsync(acceptAllChangesOnSuccess, ct);
    }

    /// <summary>PostgreSQL 的文字列存不了空字符（0x00），一碰到整次保存就失败（回答存不进去、解析结果存不进去）。
    /// PDF、Excel 抽出来的字和工具结果里偶尔夹着它：存之前统一去掉。</summary>
    private void StripNul()
    {
        foreach (var e in ChangeTracker.Entries())
        {
            if (e.State is not (EntityState.Added or EntityState.Modified)) continue;
            foreach (var prop in e.Properties)
            {
                if (prop.Metadata.ClrType != typeof(string) || prop.CurrentValue is not string v) continue;
                var clean = TextSafe.StripNul(v);
                if (!ReferenceEquals(clean, v)) prop.CurrentValue = clean;
            }
        }
    }

    public DbSet<Company> Companies => Set<Company>();
    public DbSet<Role> Roles => Set<Role>();
    public DbSet<AppUser> Users => Set<AppUser>();
    public DbSet<UserTerminal> UserTerminals => Set<UserTerminal>();
    public DbSet<RemoteKey> RemoteKeys => Set<RemoteKey>();
    public DbSet<AuditLog> AuditLogs => Set<AuditLog>();
    public DbSet<SyncLog> SyncLogs => Set<SyncLog>();
    public DbSet<SysConfig> SysConfigs => Set<SysConfig>();
    public DbSet<BackupRun> BackupRuns => Set<BackupRun>();
    public DbSet<KnowledgeBase> KnowledgeBases => Set<KnowledgeBase>();
    public DbSet<Document> Documents => Set<Document>();
    public DbSet<DocFolder> DocFolders => Set<DocFolder>();
    public DbSet<DocShare> DocShares => Set<DocShare>();
    public DbSet<Position> Positions => Set<Position>();
    public DbSet<Signup> Signups => Set<Signup>();
    public DbSet<Department> Departments => Set<Department>();
    public DbSet<DocumentKb> DocumentKbs => Set<DocumentKb>();
    public DbSet<CustomerRequest> CustomerRequests => Set<CustomerRequest>();
    public DbSet<UserMemory> UserMemories => Set<UserMemory>();
    public DbSet<AcademicSub> AcademicSubs => Set<AcademicSub>();
    public DbSet<PaperMark> PaperMarks => Set<PaperMark>();
    public DbSet<PriceTable> PriceTables => Set<PriceTable>();
    public DbSet<PriceVersion> PriceVersions => Set<PriceVersion>();
    public DbSet<PriceItem> PriceItems => Set<PriceItem>();
    public DbSet<DocMetadata> DocMetadatas => Set<DocMetadata>();
    public DbSet<VocabTerm> VocabTerms => Set<VocabTerm>();
    public DbSet<Chunk> Chunks => Set<Chunk>();
    public DbSet<DocImage> DocImages => Set<DocImage>();
    public DbSet<ParseJob> ParseJobs => Set<ParseJob>();
    public DbSet<PublishRecord> PublishRecords => Set<PublishRecord>();
    public DbSet<Project> Projects => Set<Project>();
    public DbSet<FaultCase> FaultCases => Set<FaultCase>();
    public DbSet<Ticket> Tickets => Set<Ticket>();
    public DbSet<CustomerDevice> CustomerDevices => Set<CustomerDevice>();
    public DbSet<Term> Terms => Set<Term>();
    public DbSet<TranslationTask> TranslationTasks => Set<TranslationTask>();
    public DbSet<Clause> Clauses => Set<Clause>();
    public DbSet<Template> Templates => Set<Template>();
    public DbSet<TemplateSlot> TemplateSlots => Set<TemplateSlot>();
    public DbSet<GenerationSession> GenerationSessions => Set<GenerationSession>();
    public DbSet<GenChatMessage> GenChatMessages => Set<GenChatMessage>();
    public DbSet<QaSession> QaSessions => Set<QaSession>();
    public DbSet<QaMessage> QaMessages => Set<QaMessage>();
    public DbSet<ChatAttachment> ChatAttachments => Set<ChatAttachment>();
    public DbSet<AnswerIssue> AnswerIssues => Set<AnswerIssue>();
    public DbSet<EvalQuestion> EvalQuestions => Set<EvalQuestion>();
    public DbSet<EvalRun> EvalRuns => Set<EvalRun>();
    public DbSet<EvalResult> EvalResults => Set<EvalResult>();
    public DbSet<AssistantSkill> AssistantSkills => Set<AssistantSkill>();
    public DbSet<AssistantSkillVersion> AssistantSkillVersions => Set<AssistantSkillVersion>();
    public DbSet<SkillUse> SkillUses => Set<SkillUse>();
    public DbSet<MadeFile> MadeFiles => Set<MadeFile>();
    public DbSet<LitTask> LitTasks => Set<LitTask>();
    public DbSet<Improvement> Improvements => Set<Improvement>();
    public DbSet<PptTemplate> PptTemplates => Set<PptTemplate>();
    public DbSet<ChatProject> ChatProjects => Set<ChatProject>();
    public DbSet<HazardProcess> HazardProcesses => Set<HazardProcess>();
    public DbSet<HazardChemical> HazardChemicals => Set<HazardChemical>();
    public DbSet<ControlledChemical> ControlledChemicals => Set<ControlledChemical>();

    protected override void OnModelCreating(ModelBuilder b)
    {
        b.HasPostgresExtension("vector");
        b.HasPostgresExtension("pg_trgm");

        b.Entity<Company>(e =>
        {
            e.HasIndex(x => x.Code).IsUnique();
        });

        b.Entity<Role>(e =>
        {
            e.HasIndex(x => x.Code).IsUnique();
            e.Property(x => x.Classifications).HasColumnType("jsonb")
                .HasConversion(JsonList<Classification>(), JsonListComparer<Classification>());
            e.Property(x => x.Permissions).HasColumnType("jsonb")
                .HasConversion(JsonList<string>(), JsonListComparer<string>());
        });

        b.Entity<AppUser>(e =>
        {
            e.HasIndex(x => x.Username).IsUnique();
            e.HasOne(x => x.Role).WithMany().OnDelete(DeleteBehavior.Restrict);
            e.HasOne(x => x.Company).WithMany().OnDelete(DeleteBehavior.Restrict);
            e.HasIndex(x => x.CustomerNo);
        });

        b.Entity<UserTerminal>(e =>
        {
            e.HasIndex(x => new { x.UserId, x.TerminalId }).IsUnique();
        });
        b.Entity<RemoteKey>(e =>
        {
            e.HasIndex(x => x.Address).IsUnique();
            e.HasIndex(x => x.Name).IsUnique();
            e.HasIndex(x => new { x.UserId, x.DeviceId });
        });

        // 审计：只写不改（FR-9.1）。分区键须入主键，按月分区在专用迁移里以原生 SQL 落地（7.2）。
        b.Entity<AuditLog>(e =>
        {
            e.HasKey(x => new { x.Id, x.At });
            e.Property(x => x.Id).UseIdentityByDefaultColumn();
            e.Property(x => x.Detail).HasColumnType("jsonb");
            e.HasIndex(x => x.At);
            e.HasIndex(x => new { x.UserId, x.At });
            e.HasIndex(x => new { x.Action, x.At });
        });

        b.Entity<SyncLog>(e => e.Property(x => x.Detail).HasColumnType("jsonb"));

        b.Entity<SysConfig>(e =>
        {
            e.HasKey(x => x.Key);
            e.Property(x => x.Value).HasColumnType("jsonb");
        });

        b.Entity<KnowledgeBase>(e =>
        {
            e.HasIndex(x => new { x.Tier, x.CompanyId });
        });

        b.Entity<Document>(e =>
        {
            // 过滤条件走索引而非全表扫描（7.2）
            e.HasIndex(x => new { x.KbId, x.Classification, x.ParseStatus });
            e.HasIndex(x => new { x.Review, x.UploadedAt });
            e.HasIndex(x => x.UploadedById);
            e.HasIndex(x => new { x.InDrive, x.UploadedById, x.FolderId });
            e.HasOne(x => x.Metadata).WithOne(m => m.Document!)
                .HasForeignKey<DocMetadata>(m => m.DocumentId).OnDelete(DeleteBehavior.Cascade);
        });

        b.Entity<DocFolder>(e => e.HasIndex(x => new { x.OwnerId, x.ParentId }));
        b.Entity<DocShare>(e =>
        {
            e.HasKey(x => new { x.DocumentId, x.DepartmentId });
            e.HasIndex(x => x.DepartmentId);
            e.HasOne<Document>().WithMany().HasForeignKey(x => x.DocumentId).OnDelete(DeleteBehavior.Cascade);
        });
        b.Entity<Position>(e => e.HasIndex(x => new { x.CompanyId, x.DepartmentId }));
        b.Entity<Signup>(e => { e.HasIndex(x => x.Username); e.HasIndex(x => new { x.CompanyId, x.Status }); });
        b.Entity<Department>(e =>
        {
            e.HasIndex(x => new { x.CompanyId, x.ParentId });
            e.HasIndex(x => x.HeadUserId);
        });
        b.Entity<DocumentKb>(e =>
        {
            e.HasKey(x => new { x.DocumentId, x.KbId });
            e.HasIndex(x => x.KbId);
            e.HasOne<Document>().WithMany().HasForeignKey(x => x.DocumentId).OnDelete(DeleteBehavior.Cascade);
        });
        b.Entity<CustomerRequest>(e =>
        {
            e.HasIndex(x => new { x.CompanyId, x.Status });
            e.HasIndex(x => x.RequestedById);
        });

        b.Entity<UserMemory>(e => e.HasIndex(x => new { x.UserId, x.CreatedAt }));
        b.Entity<AcademicSub>(e => e.HasIndex(x => new { x.UserId, x.Kind, x.Lang, x.Key }).IsUnique());
        b.Entity<PaperMark>(e =>
        {
            e.HasIndex(x => new { x.UserId, x.WorkId, x.Kind }).IsUnique();
            e.HasIndex(x => new { x.CompanyId, x.WorkId, x.Kind });
            e.HasIndex(x => new { x.UserId, x.Kind, x.CreatedAt });
        });
        b.Entity<PriceTable>(e => e.HasIndex(x => new { x.CompanyId, x.Name }).IsUnique());
        b.Entity<PriceVersion>(e => e.HasIndex(x => x.TableId));
        b.Entity<PriceItem>(e =>
        {
            e.HasIndex(x => x.VersionId);
            e.HasIndex(x => new { x.TableId, x.Key });
            e.Property(x => x.TaxLow).HasPrecision(14, 4);
            e.Property(x => x.TaxHigh).HasPrecision(14, 4);
            e.Property(x => x.NetLow).HasPrecision(14, 4);
            e.Property(x => x.NetHigh).HasPrecision(14, 4);
        });

        b.Entity<DocMetadata>(e =>
        {
            e.HasKey(x => x.DocumentId);
            e.HasIndex(x => x.ProjectNo);
            e.HasIndex(x => x.CustomerName);
        });

        b.Entity<VocabTerm>(e =>
        {
            e.HasIndex(x => new { x.VocabKey, x.Value }).IsUnique();
        });

        b.Entity<Chunk>(e =>
        {
            // kb_id 与 classification 冗余，使权限过滤参与候选选取（7.2、FR-4.4）
            e.HasIndex(x => new { x.KbId, x.Classification });
            e.HasIndex(x => x.DocId);
            e.Property(x => x.Embedding).HasColumnType($"vector({_dim})");
            e.HasOne(x => x.Doc).WithMany().OnDelete(DeleteBehavior.Cascade);
        });

        b.Entity<ParseJob>(e =>
        {
            e.HasIndex(x => new { x.Status, x.QueuedAt });
            e.HasOne(x => x.Doc).WithMany().OnDelete(DeleteBehavior.Cascade);
        });

        b.Entity<DocImage>(e =>
        {
            // 来源命中分块后按 (doc, page) 取该页图片（FR-4.9）
            e.HasIndex(x => new { x.DocId, x.PageNo });
            e.HasOne(x => x.Doc).WithMany().OnDelete(DeleteBehavior.Cascade);
        });

        b.Entity<Project>(e =>
        {
            e.HasKey(x => x.ProjectNo);
            e.Property(x => x.ProjectNo).HasMaxLength(64);
            e.Property(x => x.ContractAmount).HasColumnType("numeric(14,2)");
            e.HasIndex(x => new { x.CustomerName, x.Year, x.DeviceType });
        });

        b.Entity<FaultCase>(e =>
        {
            e.HasIndex(x => x.CaseNo).IsUnique();
            e.HasIndex(x => new { x.DeviceModel, x.AlarmCode });
            e.HasIndex(x => x.SyncStatus);
            e.Property(x => x.Extra).HasColumnType("jsonb");
        });

        b.Entity<Ticket>(e =>
        {
            e.HasIndex(x => x.TicketNo).IsUnique();
            e.HasIndex(x => x.CustomerNo);
            e.Property(x => x.Updates).HasColumnType("jsonb");
        });

        b.Entity<CustomerDevice>(e =>
        {
            e.HasIndex(x => new { x.CustomerNo, x.DeviceNo }).IsUnique();
        });

        b.Entity<Term>(e =>
        {
            e.HasIndex(x => new { x.Domain, x.Zh });
        });

        b.Entity<TranslationTask>(e =>
        {
            e.HasIndex(x => new { x.UserId, x.CreatedAt });
            e.Property(x => x.Report).HasColumnType("jsonb");
        });

        b.Entity<Clause>(e =>
        {
            e.HasIndex(x => new { x.Category, x.Code });
        });

        b.Entity<Template>(e =>
        {
            e.HasMany(x => x.Slots).WithOne(s => s.Template!).OnDelete(DeleteBehavior.Cascade);
        });

        b.Entity<TemplateSlot>(e =>
        {
            e.HasIndex(x => new { x.TemplateId, x.Tag }).IsUnique();
            e.Property(x => x.Choices).HasColumnType("jsonb");
            e.Property(x => x.SubFields).HasColumnType("jsonb");
        });

        // 槽位取值按整会话序列化（7.2：避免数十项规模的逐槽往返）
        b.Entity<GenerationSession>(e =>
        {
            e.Property(x => x.SlotValues).HasColumnType("jsonb");
            e.Property(x => x.ChatState).HasColumnType("jsonb");
            e.Property(x => x.Equipment).HasColumnType("jsonb");
        });

        b.Entity<ChatAttachment>(e =>
        {
            e.Property(x => x.Chunks).HasColumnType("jsonb");
            e.HasIndex(x => x.QaSessionId);
            e.HasIndex(x => new { x.UploaderId, x.QaSessionId });
            e.HasIndex(x => x.ProjectId);
        });

        b.Entity<GenChatMessage>(e =>
        {
            e.HasIndex(x => new { x.SessionId, x.Id });
            e.Property(x => x.Payload).HasColumnType("jsonb");
            e.HasOne(x => x.Session).WithMany().OnDelete(DeleteBehavior.Cascade);
        });

        b.Entity<QaSession>(e =>
        {
            e.HasIndex(x => new { x.UserId, x.UpdatedAt });
            e.HasIndex(x => x.ProjectId);
            e.HasMany(x => x.Messages).WithOne(m => m.Session!).OnDelete(DeleteBehavior.Cascade);
        });

        b.Entity<QaMessage>(e =>
        {
            e.Property(x => x.Sources).HasColumnType("jsonb");
            e.Property(x => x.Payload).HasColumnType("jsonb");
        });

        // 回答质量：一条回答一种来源最多一条记录（员工改了主意就更新那一条）
        b.Entity<AnswerIssue>(e =>
        {
            e.HasIndex(x => new { x.MessageId, x.Source }).IsUnique();
            e.HasIndex(x => new { x.CompanyId, x.Status, x.CreatedAt });
            e.HasIndex(x => new { x.ReporterId, x.Status });
            e.HasOne(x => x.Message).WithMany().HasForeignKey(x => x.MessageId).OnDelete(DeleteBehavior.Cascade);
        });
        b.Entity<EvalQuestion>(e =>
        {
            e.HasIndex(x => new { x.CompanyId, x.Code }).IsUnique();
            e.Property(x => x.ExpectDocs).HasColumnType("jsonb").HasConversion(JsonList<string>(), JsonListComparer<string>());
            e.Property(x => x.ExpectProjects).HasColumnType("jsonb").HasConversion(JsonList<string>(), JsonListComparer<string>());
            e.Property(x => x.ExpectPoints).HasColumnType("jsonb").HasConversion(JsonList<string>(), JsonListComparer<string>());
        });
        // 技能：同一公司代号唯一；版本按技能 + 版本号唯一；使用记录按时间统计
        b.Entity<AssistantSkill>(e =>
        {
            e.HasIndex(x => new { x.CompanyId, x.Code }).IsUnique();
            e.HasIndex(x => new { x.CompanyId, x.Status });
            e.Property(x => x.Roles).HasColumnType("jsonb").HasConversion(JsonList<string>(), JsonListComparer<string>());
            e.Property(x => x.RefDocIds).HasColumnType("jsonb").HasConversion(JsonList<Guid>(), JsonListComparer<Guid>());
        });
        b.Entity<AssistantSkillVersion>(e =>
        {
            e.HasIndex(x => new { x.SkillId, x.Version }).IsUnique();
            e.HasOne<AssistantSkill>().WithMany().HasForeignKey(x => x.SkillId).OnDelete(DeleteBehavior.Cascade);
        });
        b.Entity<SkillUse>(e =>
        {
            e.HasIndex(x => new { x.CompanyId, x.At });
            e.HasIndex(x => new { x.SkillId, x.At });
            e.HasIndex(x => x.MessageId);
            e.HasOne<AssistantSkill>().WithMany().HasForeignKey(x => x.SkillId).OnDelete(DeleteBehavior.Cascade);
        });
        b.Entity<HazardProcess>(e =>
        {
            e.Property(x => x.Name).HasMaxLength(40);
            e.HasIndex(x => x.No).IsUnique();
        });
        b.Entity<HazardChemical>(e =>
        {
            e.Property(x => x.Name).HasMaxLength(400);
            e.Property(x => x.Cas).HasMaxLength(100);   // 有的条目登记几个 CAS 号，分号隔开
            e.HasIndex(x => x.Seq);
            e.HasIndex(x => x.Cas);
        });
        b.Entity<ControlledChemical>(e =>
        {
            e.Property(x => x.List).HasMaxLength(8);
            e.Property(x => x.No).HasMaxLength(20);
            e.Property(x => x.Name).HasMaxLength(200);
            e.Property(x => x.Cas).HasMaxLength(20);
            e.HasIndex(x => new { x.List, x.No }).IsUnique();
        });
        b.Entity<ChatProject>(e =>
        {
            e.Property(x => x.Name).HasMaxLength(80);
            e.Property(x => x.LedgerNo).HasMaxLength(64);
            e.HasIndex(x => new { x.OwnerId, x.UpdatedAt });
        });
        b.Entity<PptTemplate>(e =>
        {
            e.Property(x => x.Slug).HasMaxLength(120);
            e.Property(x => x.Name).HasMaxLength(60);
            e.Property(x => x.Tags).HasMaxLength(120);
            e.Property(x => x.Source).HasMaxLength(500);
            e.Property(x => x.License).HasMaxLength(60);
            e.Property(x => x.Credit).HasMaxLength(200);
            e.Property(x => x.PageTypes).HasMaxLength(200);
            e.Property(x => x.Status).HasMaxLength(16);
            e.Property(x => x.Analysis).HasColumnType("jsonb");
            e.HasIndex(x => x.Slug).IsUnique();
        });
        b.Entity<Improvement>(e =>
        {
            e.Property(x => x.Code).HasMaxLength(16);
            e.Property(x => x.Type).HasMaxLength(16);
            e.Property(x => x.Title).HasMaxLength(300);
            e.Property(x => x.Category).HasMaxLength(16);
            e.Property(x => x.Change).HasColumnType("jsonb");
            e.Property(x => x.Before).HasColumnType("jsonb");
            e.Property(x => x.Evidence).HasColumnType("jsonb");
            e.Property(x => x.Test).HasColumnType("jsonb");
            e.Property(x => x.Error).HasMaxLength(500);
            e.HasIndex(x => new { x.CompanyId, x.Status });
            e.HasIndex(x => new { x.CompanyId, x.CreatedAt });
        });

        b.Entity<LitTask>(e =>
        {
            e.Property(x => x.Title).HasMaxLength(200);
            e.Property(x => x.Spec).HasColumnType("jsonb");
            e.Property(x => x.Progress).HasColumnType("jsonb");
            e.Property(x => x.Error).HasMaxLength(1000);
            e.HasIndex(x => new { x.Status, x.CreatedAt });
            e.HasIndex(x => new { x.UserId, x.CreatedAt });
            e.HasIndex(x => x.SessionId);
        });

        b.Entity<MadeFile>(e =>
        {
            e.Property(x => x.FileName).HasMaxLength(200);
            e.Property(x => x.Kind).HasMaxLength(8);
            e.Property(x => x.Info).HasColumnType("jsonb");
            e.HasIndex(x => new { x.CompanyId, x.CreatedAt });
            e.HasIndex(x => x.SessionId);
            e.HasIndex(x => x.ExpiresAt);
        });
        b.Entity<EvalRun>(e =>
        {
            e.HasIndex(x => new { x.CompanyId, x.StartedAt });
            e.Property(x => x.Config).HasColumnType("jsonb");
        });
        b.Entity<EvalResult>(e =>
        {
            e.HasIndex(x => new { x.RunId, x.QuestionId });
            e.HasOne<EvalRun>().WithMany().HasForeignKey(x => x.RunId).OnDelete(DeleteBehavior.Cascade);
            e.HasOne<EvalQuestion>().WithMany().HasForeignKey(x => x.QuestionId).OnDelete(DeleteBehavior.Cascade);
            e.Property(x => x.MissingPoints).HasColumnType("jsonb").HasConversion(JsonList<string>(), JsonListComparer<string>());
            e.Property(x => x.FoundDocs).HasColumnType("jsonb").HasConversion(JsonList<string>(), JsonListComparer<string>());
        });

        ApplyConventions(b);
    }

    /// <summary>全局约定：枚举存字符串（可读、与 PRD 的取值描述一致），表列名 snake_case。</summary>
    private static void ApplyConventions(ModelBuilder b)
    {
        foreach (var entity in b.Model.GetEntityTypes())
        {
            entity.SetTableName(ToSnake(entity.ClrType.Name));
            foreach (var property in entity.GetProperties())
            {
                property.SetColumnName(ToSnake(property.Name));
                var t = Nullable.GetUnderlyingType(property.ClrType) ?? property.ClrType;
                if (t.IsEnum && property.GetValueConverter() is null)
                    property.SetProviderClrType(typeof(string));
            }
            foreach (var key in entity.GetKeys())
                key.SetName(ToSnake(key.GetName()!));
            foreach (var fk in entity.GetForeignKeys())
                fk.SetConstraintName(ToSnake(fk.GetConstraintName()!));
            foreach (var index in entity.GetIndexes())
                index.SetDatabaseName(ToSnake(index.GetDatabaseName()!));
        }
    }

    internal static string ToSnake(string name)
    {
        var sb = new System.Text.StringBuilder(name.Length + 8);
        for (var i = 0; i < name.Length; i++)
        {
            var c = name[i];
            if (char.IsUpper(c))
            {
                if (i > 0 && (char.IsLower(name[i - 1]) || (i + 1 < name.Length && char.IsLower(name[i + 1]))))
                    sb.Append('_');
                sb.Append(char.ToLowerInvariant(c));
            }
            else sb.Append(c);
        }
        return sb.ToString();
    }

    private static ValueConverter<List<T>, string> JsonList<T>() => new(
        v => JsonSerializer.Serialize(v, (JsonSerializerOptions?)null),
        v => JsonSerializer.Deserialize<List<T>>(v, (JsonSerializerOptions?)null) ?? new List<T>());

    private static ValueComparer<List<T>> JsonListComparer<T>() => new(
        (a, b) => (a ?? new List<T>()).SequenceEqual(b ?? new List<T>()),
        v => v.Aggregate(0, (h, x) => HashCode.Combine(h, x)),
        v => v.ToList());
}
