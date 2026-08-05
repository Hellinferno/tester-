'use client';

import React from 'react';
import ReactMarkdown, { defaultUrlTransform } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import rehypeKatex from 'rehype-katex';
import 'katex/contrib/mhchem'; // registers \ce / \pu so chemical equations render

// Models emit math as \( \) / \[ \] as often as $ $ / $$ $$ — remark-math only
// parses the dollar forms, so normalize first.
const normalizeMath = (s: string) =>
  s
    .replace(/\\\[([\s\S]*?)\\\]/g, (_, m) => `\n$$\n${m}\n$$\n`)
    .replace(/\\\((.*?)\\\)/g, (_, m) => `$${m}$`);

// Allow inline data: images (Mistral OCR figures) that the default transform strips.
const urlTransform = (url: string) => (url.startsWith('data:image/') ? url : defaultUrlTransform(url));

/** Rendered model output: GitHub-flavored markdown + LaTeX math (KaTeX,
 *  including \ce chemistry) + tables + inline images. Inherits the caller's
 *  font size; block spacing is kept tight to suit result panes. */
export const MarkdownOutput: React.FC<{ text: string; className?: string }> = ({ text, className }) => (
  <div className={className}>
    <ReactMarkdown
      remarkPlugins={[remarkGfm, remarkMath]}
      rehypePlugins={[[rehypeKatex, { errorColor: '#b91c1c' }]]}
      urlTransform={urlTransform}
      components={{
        p: (p) => <p className="my-1.5 first:mt-0 last:mb-0" {...p} />,
        h1: (p) => <h1 className="mb-1.5 mt-3 text-[1.15em] font-semibold first:mt-0" {...p} />,
        h2: (p) => <h2 className="mb-1.5 mt-3 text-[1.1em] font-semibold first:mt-0" {...p} />,
        h3: (p) => <h3 className="mb-1 mt-2.5 text-[1.05em] font-semibold first:mt-0" {...p} />,
        ul: (p) => <ul className="my-1.5 list-disc space-y-0.5 pl-5" {...p} />,
        ol: (p) => <ol className="my-1.5 list-decimal space-y-0.5 pl-5" {...p} />,
        a: (p) => <a className="text-studio-blue underline" target="_blank" rel="noreferrer" {...p} />,
        blockquote: (p) => <blockquote className="my-1.5 border-l-2 border-studio-border pl-3 text-studio-muted" {...p} />,
        hr: () => <hr className="my-2 border-studio-line" />,
        pre: (p) => <pre className="my-2 overflow-x-auto rounded-lg bg-studio-surface p-2.5 font-mono text-[12px] leading-5" {...p} />,
        code: (p) => <code className="rounded bg-studio-surface px-1 font-mono text-[0.92em]" {...p} />,
        table: (p) => (
          <div className="my-2 overflow-x-auto">
            <table className="border-collapse" {...p} />
          </div>
        ),
        th: (p) => <th className="border border-studio-border bg-studio-surface px-2 py-1 text-left font-medium" {...p} />,
        td: (p) => <td className="border border-studio-border px-2 py-1 align-top" {...p} />,
        img: ({ alt, ...p }) => (
          // eslint-disable-next-line @next/next/no-img-element
          <img className="my-2 max-h-80 max-w-full rounded-lg ring-1 ring-studio-border" alt={alt ?? ''} {...p} />
        ),
      }}
    >
      {normalizeMath(text)}
    </ReactMarkdown>
  </div>
);
