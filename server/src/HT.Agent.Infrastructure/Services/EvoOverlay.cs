using HT.Agent.Application.Logic;

namespace HT.Agent.Infrastructure.Services;

/// <summary>自我改进「试改法」：这一次问答里临时生效的那条改法（别名、公司规则、技能加的话）。
/// 只有测试题的那次问答会设上（EvoWorker），平时为空，员工的问答完全不受影响。一次请求一个（Scoped）。</summary>
public sealed class EvoOverlay
{
    public EvoPlan.Trial? Trial { get; set; }
}
