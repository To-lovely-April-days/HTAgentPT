// 左栏里设计稿有、还在照稿做的三页：学术发现、技能库、智能体。先占住地址，写清这一页以后做什么。
const PAGES: Record<string, { title: string; text: string }> = {
  discover: { title: '学术发现', text: '订阅期刊、关键词和学者，每天看新出的文献，AI 帮你速览。这一页正在照设计稿做。' },
  skills: { title: '技能库', text: '看平台上有哪些技能，装上后在对话里直接用。这一页正在照设计稿做。' },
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
