// 左栏里设计稿有、还在照稿做的页：智能体。先占住地址，写清这一页以后做什么。
const PAGES: Record<string, { title: string; text: string }> = {
  agents: { title: '智能体库', text: '浏览平台已上架的专业智能体，为任务选择更匹配的处理能力。这一页正在照设计稿做。' },
};

export default function ComingPage({ page }: { page: keyof typeof PAGES }) {
  const p = PAGES[page];
  return (
    <div className="cm-page">
      <h1 className="cm-t">{p.title}</h1>
      <p className="cm-s">{p.text}</p>
    </div>
  );
}
