import type { Ref } from 'react';

/**
 * Draws HTML as markup, and lint allows that nowhere else. `html` must be a body that Rust sends as `SanitizedHtml`
 * (src-tauri/src/dto.rs), or such a body rewritten without adding markup taken from its text.
 */
export function SanitizedHtml({ html, className, ref }: { html: string; className: string; ref?: Ref<HTMLDivElement> }) {
  return <div ref={ref} className={className} dangerouslySetInnerHTML={{ __html: html }} />;
}
