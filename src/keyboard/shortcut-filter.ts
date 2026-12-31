/** What the user might type for one part of a key string, including the symbol `KeybindingHint` draws. */
function partSpellings(part: string, isMac: boolean): string[] {
  if (part === 'Mod') {
    return isMac ? ['cmd', 'command', '⌘'] : ['ctrl', '⌃'];
  }
  if (part === 'Control') {
    return ['ctrl', 'control', '⌃'];
  }
  if (part === 'Alt') {
    return isMac ? ['option', 'alt', '⌥'] : ['alt'];
  }
  if (part === 'Shift') {
    return ['shift', '⇧'];
  }
  return [part === 'Plus' ? '+' : part.toLowerCase()];
}

/** Every way to type a key string, with nothing between its parts. */
function keySpellings(key: string, isMac: boolean): string[] {
  return key.split(/[+ ]/).reduce((heads, part) => heads.flatMap((head) => partSpellings(part, isMac).map((tail) => head + tail)), ['']);
}

/** Whether the filter text is part of the action's name or of its key. A `+` typed between keys and any spaces don't count against a key. */
export function matchesShortcut(query: string, label: string, key: string | null, isMac: boolean): boolean {
  if (label.toLowerCase().includes(query.trim().toLowerCase())) {
    return true;
  }
  const typed = query
    .toLowerCase()
    .replace(/\s/g, '')
    .replace(/(.)\+(?=.)/g, '$1');
  // Half of `Cmd+K` is `Cmd+`, whose `+` joins keys, while `Cmd++` ends in the key itself.
  const beforeNextKey = typed.replace(/(.)\+$/, '$1');
  return key !== null && keySpellings(key, isMac).some((spelling) => spelling.includes(typed) || spelling.includes(beforeNextKey));
}
