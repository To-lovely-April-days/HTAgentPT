// 前台「智能体库」：照客户设计稿「技能库-智能体」1:1。
// 每个智能体背后是平台已有的一个技能和它用的工具（skill 写的就是技能代码），卡片上只写真做得到的。
// 前三个是设计稿上的；后面几个用技能库同一套插画，缩到和设计稿的一样大（public/front/agents）。点卡片或「使用」开一条新对话，挂好对应的技能。
import { useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Icon } from '../../components/Icons';

interface Agent { code: string; skill: string; name: string; art: string; blurb: string }

const AGENTS: Agent[] = [
  {
    code: 'research', skill: 'literature-review', name: '深度研究', art: 'agents/research',
    blurb: '面向科研工作者，根据你输入的调研内容，自动理解研究需求，规划检索策略，在论文库、专利库和公司资料里中英文分头查，'
      + '读开放全文，整理成带出处的对比表和结论；要汇总的文献多时，转成后台文献任务慢慢做。',
  },
  {
    code: 'property', skill: 'physical-properties', name: '化工物性查询智能体', art: 'agents/property',
    blurb: '面向纯物质与混合物的热力学和传递性质：密度、粘度、比热、导热系数、蒸气压、沸点等。常见物质用 CoolProp 计算，'
      + '其他用 thermo 估算并标明是估算；闪点、爆炸极限等安全数据查 PubChem，公司手册里有实测值的优先用实测。',
  },
  {
    code: 'sim', skill: 'process-sim', name: '流程模拟智能体', art: 'agents/sim',
    blurb: '面向化工流程模拟任务，支持从自然语言描述流程到模拟结果的端到端执行。基于 DWSIM 算物料和热量衡算、'
      + '各物流的温度压力组成、换热负荷和泵功率，出流程图、物流表和 DWSIM 文件。',
  },
  {
    code: 'thermal', skill: 'thermal-risk', name: '反应热安全评估智能体', art: 'agents/thermal',
    blurb: '评估反应在釜里失控的风险：按反应热、浓度、比热和加料方式算绝热温升、MTSR，给出危险度等级，'
      + '一次全投和滴加两种并排对比；按等级给冷却、泄放和联锁措施，缺的物性自动查，缺 DSC 数据的会直说。',
  },
  {
    code: 'hazop', skill: 'hazop-risk', name: 'HAZOP 分析智能体', art: 'agents/hazop',
    blurb: '参照 AQ/T 3049，根据流程描述或管道仪表图划分节点，逐个用引导词找偏差，写出原因、后果、现有保护和建议措施，'
      + '出 HAZOP 记录表和风险矩阵，并参考公司以往的 HAZOP 报告和事故案例；结论以正式 HAZOP 会议为准。',
  },
  {
    code: 'pid', skill: 'pfd-pid', name: '流程图与 PID 智能体', art: 'agents/pid',
    blurb: '把工艺描述整理成工艺流程图（PFD）或管道仪表图（PID）：设备、管线、阀门、仪表按国标图例自动画、自动排版，'
      + '附仪表清单，可下载 draw.io、DXF 和 PDF。',
  },
  {
    code: 'drawing', skill: 'vessel-drawing', name: '设备外形图与三维模型智能体', art: 'agents/drawing',
    blurb: '按内径、直边段、夹套、管口方位和支腿出设备外形图（DXF，含管口方位图和管口表）和三维模型（STEP）；'
      + '尺寸先参考公司同类产品，估的会标出来请你核对，说一句「N4 换成 DN32」就能改了重出。',
  },
  {
    code: 'agreement', skill: 'tech-agreement', name: '技术协议审核智能体', art: 'agents/agreement',
    blurb: '对客户的技术要求逐条响应：以公司同类协议和模板为底稿，标出无偏离、正偏离、负偏离和理由，核对引用标准的编号和版本，'
      + '把质保、验收、性能保证这些高风险条款单独标出来，出偏离表。',
  },
  {
    code: 'selection', skill: 'research-to-selection', name: '研究资料转选型智能体', art: 'agents/selection',
    blurb: '读客户发来的论文、实验记录、研究报告，提取工艺条件并标明是原文写的、推算的还是没写的；'
      + '查是否危险工艺，推荐设备型号，没写的项整理成询价缺项单发给客户。',
  },
];

export default function AgentsPage() {
  const nav = useNavigate();
  const [q, setQ] = useState('');
  const shown = useMemo(() => {
    const k = q.trim().toLowerCase();
    return k ? AGENTS.filter((a) => a.name.toLowerCase().includes(k) || a.blurb.toLowerCase().includes(k)) : AGENTS;
  }, [q]);
  const use = (a: Agent) => nav('/chat', { state: { useSkill: a.skill, skillName: a.name, n: Date.now() } });

  return (
    <div className="agl-page">
      <header className="agl-head">
        <div className="agl-hl">
          <h1 className="agl-t">智能体库</h1>
          <p className="agl-d">浏览平台已上架的专业智能体，为任务选择更匹配的处理能力。</p>
        </div>
        <label className="agl-search">
          <Icon name="search" size={22} stroke={2.2} />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="搜索智能体" aria-label="搜索智能体" />
        </label>
      </header>
      <div className="agl-grid">
        {shown.map((a) => (
          <div key={a.code} className="agl-card" role="button" tabIndex={0} onClick={() => use(a)}
            onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); use(a); } }} title={a.blurb}>
            <img className="agl-ic" src={`/front/${a.art}.png`} alt="" aria-hidden="true" />
            <h3 className="agl-n">{a.name}</h3>
            <p className="agl-b">{a.blurb}</p>
            <span className="agl-go" aria-hidden="true">使用</span>
          </div>
        ))}
      </div>
      {shown.length === 0 && <p className="agl-empty">没有找到相关的智能体</p>}
    </div>
  );
}
