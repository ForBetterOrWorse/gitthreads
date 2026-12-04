/** One block of a mock post, rendered both as the Markdown source (`body`) and as GitHub's rendered HTML (`bodyHTML`). */
export type Block =
  | { kind: 'p'; text: string }
  | { kind: 'h3'; text: string }
  | { kind: 'ul'; items: readonly string[] }
  | { kind: 'ol'; items: readonly string[] }
  | { kind: 'tasks'; items: readonly (readonly [done: boolean, text: string])[] }
  | { kind: 'code'; text: string }
  | { kind: 'quote'; text: string; nested?: string };

export interface RenderedBody {
  body: string;
  bodyHtml: string;
}

export function escapeHtml(text: string): string {
  return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}

// GitHub's bodyHTML wraps each @mention in an anchor with the user-mention class. A team links to /orgs/<org>/teams/<slug>.
function inlineHtml(text: string): string {
  return escapeHtml(text)
    .replaceAll(/`([^`]+)`/g, '<code>$1</code>')
    .replaceAll(/@([\w-]+)(?:\/([\w-]+))?/g, (_match, name: string, slug: string | undefined) => {
      const href = slug === undefined ? `https://github.com/${name}` : `https://github.com/orgs/${name}/teams/${slug}`;
      return `<a class="user-mention notranslate" href="${href}">@${name}${slug === undefined ? '' : `/${slug}`}</a>`;
    });
}

function blockMarkdown(block: Block): string {
  switch (block.kind) {
    case 'p':
      return block.text;
    case 'h3':
      return `### ${block.text}`;
    case 'ul':
      return block.items.map((item) => `- ${item}`).join('\n');
    case 'ol':
      return block.items.map((item, index) => `${index + 1}. ${item}`).join('\n');
    case 'tasks':
      return block.items.map(([done, text]) => `- [${done ? 'x' : ' '}] ${text}`).join('\n');
    case 'code':
      return `\`\`\`\n${block.text}\n\`\`\``;
    case 'quote':
      return block.nested === undefined ? `> ${block.text}` : `> ${block.text}\n>\n> > ${block.nested}`;
  }
}

function blockHtml(block: Block): string {
  switch (block.kind) {
    case 'p':
      return `<p>${inlineHtml(block.text)}</p>`;
    case 'h3':
      return `<h3>${inlineHtml(block.text)}</h3>`;
    case 'ul':
      return `<ul>${block.items.map((item) => `<li>${inlineHtml(item)}</li>`).join('')}</ul>`;
    case 'ol':
      return `<ol>${block.items.map((item) => `<li>${inlineHtml(item)}</li>`).join('')}</ol>`;
    case 'tasks':
      return `<ul class="contains-task-list">${block.items.map(([done, text]) => `<li class="task-list-item"><input type="checkbox" class="task-list-item-checkbox" disabled${done ? ' checked' : ''}> ${inlineHtml(text)}</li>`).join('')}</ul>`;
    case 'code':
      return `<pre><code>${escapeHtml(block.text)}</code></pre>`;
    case 'quote':
      return block.nested === undefined ? `<blockquote>\n<p>${inlineHtml(block.text)}</p>\n</blockquote>` : `<blockquote>\n<p>${inlineHtml(block.text)}</p>\n<blockquote>\n<p>${inlineHtml(block.nested)}</p>\n</blockquote>\n</blockquote>`;
  }
}

export function renderBody(blocks: readonly Block[]): RenderedBody {
  return { body: blocks.map(blockMarkdown).join('\n\n'), bodyHtml: blocks.map(blockHtml).join('\n') };
}

/** The HTML of a one-paragraph comment. */
export function paragraphHtml(text: string): string {
  return blockHtml({ kind: 'p', text });
}

/** A one-paragraph comment. */
export function paragraph(text: string): RenderedBody {
  return { body: text, bodyHtml: paragraphHtml(text) };
}
