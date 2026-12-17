// 从智能体库进来的新对话，第一屏是这个智能体的欢迎页（设计稿没有，按选定的方案 B 做）：
// 名字和一句说明 → 「你需要提供」「它会交给你」两张卡 → 「试试这样问」（点一下填进输入框，改一改再发）→ 输入框。
import type { ReactNode } from 'react';
import { Icon } from '../../components/Icons';
import type { AgentDef } from '../front/agentList';

export function AgentWelcome({ agent, composer, onAsk }: { agent: AgentDef; composer: ReactNode; onAsk: (text: string) => void }) {
  return (
    <div className="agw">
      <div className="agw-box">
        <div className="agw-head">
          <img className="agw-ic" src={`/front/${agent.art}.png`} alt="" aria-hidden="true" />
          <div className="agw-hl">
            <h1 className="agw-n">{agent.name}</h1>
            <p className="agw-d">{agent.desc}</p>
          </div>
        </div>
        <div className="agw-cards">
          <section className="agw-card" aria-label="你需要提供">
            <h2 className="agw-ct">你需要提供</h2>
            {agent.need.map((n) => (
              <div key={n.t} className="agw-row"><Icon name="check" size={15} stroke={2.2} /><span><b>{n.t}</b>{n.d}</span></div>
            ))}
            <div className="agw-lim"><Icon name="info" size={14} /><span>{agent.limit}</span></div>
          </section>
          <section className="agw-card" aria-label="它会交给你">
            <h2 className="agw-ct">它会交给你</h2>
            {agent.give.map((g) => (
              <div key={g.text} className="agw-row"><Icon name={g.icon} size={15} /><span>{g.text}</span></div>
            ))}
          </section>
        </div>
        <h2 className="agw-st">试试这样问</h2>
        {agent.asks.map((a) => (
          <button key={a} type="button" className="agw-ask" title="填进输入框，改一改再发" onClick={() => onAsk(a)}>
            <span>{a}</span><Icon name="arrowRight" size={16} />
          </button>
        ))}
        <div className="agw-comp">{composer}</div>
      </div>
    </div>
  );
}
