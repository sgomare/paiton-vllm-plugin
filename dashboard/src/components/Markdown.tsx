/**
 * A small markdown renderer for chat answers and model blurbs: headings, lists, fenced code,
 * inline code, bold, italic and links. No dependencies — the dashboard keeps Strata's zero-UI-kit
 * philosophy (Strata ships katex/prism/pdfjs; this port does not need them).
 */
import { useMemo } from 'react';

function escapeHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function inline(text: string): string {
  let out = escapeHtml(text);
  out = out.replace(/`([^`]+)`/g, '<code>$1</code>');
  out = out.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  out = out.replace(/(^|[^*])\*([^*\n]+)\*/g, '$1<em>$2</em>');
  out = out.replace(/\[([^\]]+)\]\((https?:[^)\s]+)\)/g, '<a href="$2" target="_blank" rel="noreferrer">$1</a>');
  return out;
}

function render(source: string): string {
  const lines = source.split('\n');
  const html: string[] = [];
  let listType: 'ul' | 'ol' | null = null;
  let paragraph: string[] = [];

  const closeList = () => {
    if (listType) { html.push(`</${listType}>`); listType = null; }
  };
  const closeParagraph = () => {
    if (paragraph.length) { html.push(`<p>${inline(paragraph.join(' '))}</p>`); paragraph = []; }
  };

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];

    const fence = /^```(\w*)\s*$/.exec(line);
    if (fence) {
      closeParagraph();
      closeList();
      const code: string[] = [];
      index += 1;
      while (index < lines.length && !/^```\s*$/.test(lines[index])) { code.push(lines[index]); index += 1; }
      html.push(`<pre class="log-view"><code>${escapeHtml(code.join('\n'))}</code></pre>`);
      continue;
    }

    const heading = /^(#{1,4})\s+(.*)$/.exec(line);
    if (heading) {
      closeParagraph();
      closeList();
      const level = Math.min(heading[1].length + 2, 6);
      html.push(`<h${level}>${inline(heading[2])}</h${level}>`);
      continue;
    }

    const unordered = /^\s*[-*]\s+(.*)$/.exec(line);
    const ordered = /^\s*\d+[.)]\s+(.*)$/.exec(line);
    if (unordered || ordered) {
      closeParagraph();
      const nextType = unordered ? 'ul' : 'ol';
      if (listType !== nextType) { closeList(); html.push(`<${nextType}>`); listType = nextType; }
      html.push(`<li>${inline((unordered ?? ordered)![1])}</li>`);
      continue;
    }

    if (line.trim() === '') {
      closeParagraph();
      closeList();
      continue;
    }

    closeList();
    paragraph.push(line);
  }
  closeParagraph();
  closeList();
  return html.join('\n');
}

export function Markdown({ text }: { text: string }) {
  const html = useMemo(() => render(text), [text]);
  return <div className="markdown" dangerouslySetInnerHTML={{ __html: html }} />;
}