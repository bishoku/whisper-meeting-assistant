import { memo, type ReactNode } from 'react';
import Markdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';

// Replies are untrusted. Never fetch remote media or navigate the recording window.
const components = {
  img: ({ alt }) => (alt ? <span>{alt}</span> : null),
  a: ({ href, children }) => {
    if (!href || !/^https?:\/\//i.test(href)) return <>{children}</>;
    return (
      <span className="answerLink">
        {children}
        {String(children) !== href && <span> ({href})</span>}
      </span>
    );
  },
  table: ({ children }) => (
    <div className="answerTable">
      <table>{children}</table>
    </div>
  ),
} satisfies Components;
const plugins = [remarkGfm];
export const ChatAnswer = memo(function ChatAnswer({
  text,
  cite,
}: {
  text: string;
  cite?: (id: number) => ReactNode;
}) {
  const render: Components = cite
    ? {
        ...components,
        a: (props) => {
          const match = props.href?.match(/^#source-(\d+)$/);
          if (match) return <>{cite(Number(match[1]))}</>;
          const Link = components.a!;
          return <Link {...props} />;
        },
      }
    : components;
  return (
    <div className="chatAnswer">
      <Markdown skipHtml remarkPlugins={plugins} components={render}>
        {cite ? text.replace(/\[S(\d+)\](?!\()/g, '[S$1](#source-$1)') : text}
      </Markdown>
    </div>
  );
});
