// 前台「智能体库」：照客户设计稿「技能库-智能体」1:1。
// 智能体清单在 agentList.ts。点卡片或「使用」开一条新对话，挂好对应的技能，第一屏是这个智能体的欢迎页。
import { useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Icon } from '../../components/Icons';
import { AGENTS, type AgentDef as Agent } from './agentList';

export default function AgentsPage() {
  const nav = useNavigate();
  const [q, setQ] = useState('');
  const shown = useMemo(() => {
    const k = q.trim().toLowerCase();
    return k ? AGENTS.filter((a) => a.name.toLowerCase().includes(k) || a.blurb.toLowerCase().includes(k)) : AGENTS;
  }, [q]);
  // 电脑助手不是开对话：去它自己那一页，桌面端把主窗口收成小窗口
  const use = (a: Agent) => (a.pc ? nav('/pc') : nav('/chat', { state: { useSkill: a.skill, skillName: a.name, useAgent: a.code, n: Date.now() } }));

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
            {a.icon
              ? <span className="agl-ic agl-ic-i" aria-hidden="true"><Icon name={a.icon} size={22} /></span>
              : <img className="agl-ic" src={`/front/${a.art}.png`} alt="" aria-hidden="true" />}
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
