// 多步任务答完后的交付说明：自查结论、按什么假设做的、还没做 / 没核实的（分栏），最后问一句，配两三个回复按钮（点了直接发给助手）。
// 计划没做完的（轮数用完等）也收在这张卡里给「接着做」。只有最后一条回答的按钮能点。外壳是 ResultCard（设计稿「对话组件库 ②」WrapCard）。
import type { WrapData } from '../../lib/types';
import { Btn, FootNote, ResultCard } from '../../components/Kit';

export function WrapCard({ wrap, unfinished, active, onSend }: {
  wrap: WrapData; unfinished?: string[]; active: boolean; onSend: (text: string) => void;
}) {
  const left = wrap.left ?? [];
  const assumptions = wrap.assumptions ?? [];
  const options = wrap.options ?? [];
  const more = unfinished && unfinished.length > 0 ? unfinished : null;
  const hasFoot = !!(wrap.ask || more || options.length > 0);
  return (
    <ResultCard className="wrap-card" icon="checks" title="交付说明" sub={wrap.check ? `自查：${wrap.check}` : undefined} label="交付说明"
      foot={hasFoot && <>
        <FootNote>{wrap.ask}</FootNote>
        {options.map((o, i) => (
          <Btn key={o} kind={!more && i === 0 ? 'pri' : 'ghost'} disabled={!active} onClick={() => onSend(o)}>{o}</Btn>
        ))}
        {more && (
          <Btn kind="pri" icon="play" disabled={!active}
            onClick={() => onSend(`接着做没做完的步骤：${more.join('、')}。前面查到的直接用，不用重新查。`)}>接着做</Btn>
        )}
      </>}>
      {(assumptions.length > 0 || left.length > 0) && (
        <div className="wrap-cols">
          {assumptions.length > 0 && (
            <div className="wrap-sec">
              <b>按这些假设做的</b>
              <ul>{assumptions.map((a) => <li key={a}>{a}</li>)}</ul>
            </div>
          )}
          {left.length > 0 && (
            <div className="wrap-sec">
              <b>还没做 / 没核实的</b>
              <ul>{left.map((a) => <li key={a}>{a}</li>)}</ul>
            </div>
          )}
        </div>
      )}
    </ResultCard>
  );
}
