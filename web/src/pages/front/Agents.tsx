// 前台「智能体库」：照客户设计稿「技能库-智能体」1:1。
// 每个智能体背后是平台已有的一套本事（技能 + 工具）：深度研究 = 文献调研（论文、专利、公司资料，多了转后台文献任务）；
// 化工物性查询 = 物性查询（CoolProp、thermo、PubChem）；流程模拟 = DWSIM 流程模拟。点卡片或「使用」开一条新对话，挂好对应的技能。
import { useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Icon } from '../../components/Icons';

interface Agent { code: string; skill: string; name: string; art: string; blurb: string }

const AGENTS: Agent[] = [
  {
    code: 'research', skill: 'literature-review', name: '深度研究', art: 'research',
    blurb: '面向科研工作者，根据你输入的调研内容，自动理解研究需求，规划检索策略，在论文库、专利库和公司资料里中英文分头查，'
      + '读开放全文，整理成带出处的对比表和结论；要汇总的文献多时，转成后台文献任务慢慢做。',
  },
  {
    code: 'property', skill: 'physical-properties', name: '化工物性查询智能体', art: 'property',
    blurb: '面向纯物质与混合物的热力学和传递性质：密度、粘度、比热、导热系数、蒸气压、沸点等。常见物质用 CoolProp 计算，'
      + '其他用 thermo 估算并标明是估算；闪点、爆炸极限等安全数据查 PubChem，公司手册里有实测值的优先用实测。',
  },
  {
    code: 'sim', skill: 'process-sim', name: '流程模拟智能体', art: 'sim',
    blurb: '面向化工流程模拟任务，支持从自然语言描述流程到模拟结果的端到端执行。基于 DWSIM 算物料和热量衡算、'
      + '各物流的温度压力组成、换热负荷和泵功率，出流程图、物流表和 DWSIM 文件。',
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
            <img className="agl-ic" src={`/front/agents/${a.art}.png`} alt="" aria-hidden="true" />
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
