// Human wording for project work in chat. Exact ids and provenance stay in the records.
export const plain = value => String(value ?? '').replace(/!\[[^\]]*\]\([^)]*\)/g, ' ').replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/[*_`>#]+/g, '').replace(/\s+/g, ' ').trim();

export function brief(value, max = 110) {
  const text = plain(value), sentence = text.split(/(?<=[.!?])\s/)[0];
  if (sentence.length <= max) return sentence;
  const cut = sentence.slice(0, max), space = cut.lastIndexOf(' ');
  return `${(space > max / 2 ? cut.slice(0, space) : cut).replace(/[\s,;:.-]+$/, '')}…`;
}

/** "Tot: Fix login" under project "Tot" reads as "Fix login". */
export const withoutProject = (title, project) => project && title.toLowerCase().startsWith(project.toLowerCase()) && /^\s*[:·-]\s*\S/.test(title.slice(project.length))
  ? title.slice(project.length).replace(/^\s*[:·-]\s*/, '') : title;

export const sameText = (a, b) => plain(a).toLowerCase().replace(/[^a-z0-9]+/g, '') === plain(b).toLowerCase().replace(/[^a-z0-9]+/g, '');
