// Tricobot's answer, set out: the model writes Markdown, the window shows it
// (bold, lists, headings, tables, links) instead of its signs.
//
// ⚠️ An answer can quote a mail or a document written by anyone, so:
//  - no image is ever loaded (its address could carry data out without a
//    click): only its alternative text is shown;
//  - raw HTML stays text (react-markdown's default, never add rehype-raw);
//  - a link shows its real address on hover and opens in a new tab.

import type { ComponentProps } from 'react'
import Markdown, { type Components } from 'react-markdown'
import remarkBreaks from 'remark-breaks'
import remarkGfm from 'remark-gfm'

// « ~500 kg … ~300 kg » means « about », not struck through: two tildes only.
const PLUGINS: ComponentProps<typeof Markdown>['remarkPlugins'] = [[remarkGfm, { singleTilde: false }], remarkBreaks]

const ELEMENTS: Components = {
  h1: ({ children }) => <h3 className="pt-1 text-base font-heading font-bold tracking-tight">{children}</h3>,
  h2: ({ children }) => <h4 className="pt-1 text-[15px] font-heading font-bold tracking-tight">{children}</h4>,
  h3: ({ children }) => <h5 className="pt-1 text-sm font-heading font-bold">{children}</h5>,
  h4: ({ children }) => <h6 className="text-sm font-heading font-semibold">{children}</h6>,
  h5: ({ children }) => <h6 className="text-sm font-heading font-semibold">{children}</h6>,
  h6: ({ children }) => <h6 className="text-sm font-heading font-semibold">{children}</h6>,
  p: ({ children }) => <p>{children}</p>,
  strong: ({ children }) => <strong className="font-semibold">{children}</strong>,
  ul: ({ children }) => <ul className="list-disc space-y-1 pl-5 marker:text-muted-foreground [&_ul]:mt-1">{children}</ul>,
  ol: ({ children, start }) => (
    <ol start={start} className="list-decimal space-y-1 pl-5 marker:text-muted-foreground [&_ul]:mt-1">{children}</ol>
  ),
  blockquote: ({ children }) => <blockquote className="space-y-2 border-l-2 border-gold pl-3 text-muted-foreground">{children}</blockquote>,
  hr: () => <hr className="border-border" />,
  a: ({ href, children }) =>
    href ? (
      <a href={href} title={href} target="_blank" rel="noopener noreferrer" className="font-medium text-primary underline underline-offset-2 hover:text-primary/70">
        {children}
      </a>
    ) : (
      <>{children}</>
    ),
  img: ({ alt }) => <>{alt}</>,
  code: ({ children }) => <code className="rounded bg-zinc-100 px-1 py-0.5 font-mono text-[13px]">{children}</code>,
  pre: ({ children }) => (
    <pre className="overflow-x-auto rounded-md border border-border/60 bg-zinc-100 p-2.5 scrollbar-transparent [&_code]:bg-transparent [&_code]:p-0">{children}</pre>
  ),
  table: ({ children }) => (
    <div className="overflow-x-auto rounded-md border border-border/60 scrollbar-transparent">
      <table className="w-full border-collapse text-[13px] tabular-nums">{children}</table>
    </div>
  ),
  thead: ({ children }) => <thead className="border-b-2 border-gold bg-zinc-100">{children}</thead>,
  tr: ({ children }) => <tr className="border-b border-border/60 last:border-b-0">{children}</tr>,
  th: ({ children, style }) => <th style={style} className="whitespace-nowrap px-2.5 py-1.5 text-left font-semibold">{children}</th>,
  td: ({ children, style }) => <td style={style} className="px-2.5 py-1.5 align-top">{children}</td>,
}

export function TexteTricobot({ texte }: { texte: string }) {
  return (
    <div className="space-y-2 break-words">
      <Markdown remarkPlugins={PLUGINS} components={ELEMENTS}>{texte}</Markdown>
    </div>
  )
}
