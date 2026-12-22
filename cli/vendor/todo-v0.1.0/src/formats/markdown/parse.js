import { scan } from './scan.js';
import { emptyTask, emptyPerson } from '../../model/task.js';
import { TASK_FIELDS, PERSON_FIELDS, NAME, readField, assignFields, nearMiss } from '../fields.js';
import { checkImageURL } from '../../model/images.js';
// Markdown checklists. Tasklines, GitHub and Obsidian lists share this reader
// and differ only in their flavor.
const IMAGE = /!\[([^\]\n]*)\]\(([^)\s]*)\)/g;

export function parseMarkdown(src, flavor) {
  const result = { title: null, sections: [], tasks: [], people: [], diagnostics: [] };
  const owners = new Map(); // block → task or person
  let section = null;
  for (const block of scan(src)) {
    const warn = message => result.diagnostics.push({ severity: 'warning', line: block.line, message });
    if (block.type === 'heading') {
      if (block.level === 1 && result.title === null) { result.title = block.text; section = null; }
      else { result.sections.push({ title: block.text, level: block.level, line: block.line }); section = result.sections.length - 1; }
      continue;
    }
    if (block.type === 'text') {
      const owner = owners.get(block.owner) ?? null;
      if (!owner) continue;
      const read = readWords(block.text, block.from, owner.kind, flavor, () => {});
      if (!read.title && read.fields.length) { owner.fields.push(...read.fields); Object.assign(owner.item.source, { end: block.to }); }
      else if (owner.kind === 'task') owner.item.notes += (owner.item.notes ? '\n' : '') + block.text;
      continue;
    }
    const box = /^\[(.)\](?:[ \t]+|$)/u.exec(block.text), status = box ? flavor.boxes[box[1]] : undefined;
    if (status) {
      let parent = null;
      for (let at = block.parent; at && parent === null; at = at.parent) { const owner = owners.get(at); if (owner?.kind === 'task') parent = owner.index; }
      const read = readWords(block.text.slice(box[0].length), block.from + box[0].length, 'task', flavor, warn);
      const item = { ...emptyTask(), parent, section, status, title: read.title,
        source: { line: block.line, endLine: block.line, from: block.from, box: block.from + 1, end: block.to, titleEnd: read.titleEnd, fields: {} } };
      owners.set(block, { kind: 'task', item, index: result.tasks.length, fields: read.fields, warn, block });
      result.tasks.push(item);
      continue;
    }
    const person = flavor.people && new RegExp(`^@(${NAME})(?=\\s|$)`).exec(block.text);
    if (person) {
      const read = readWords(block.text.slice(person[0].length).trimStart(), block.from, 'person', flavor, warn);
      const item = { ...emptyPerson(), key: person[1], title: read.title, source: { line: block.line, endLine: block.line } };
      owners.set(block, { kind: 'person', item, fields: read.fields, warn, block });
      result.people.push(item);
      continue;
    }
    // A plain bullet under a task is one of its notes.
    const owner = block.parent && owners.get(block.parent);
    if (owner?.kind === 'task') { owner.item.notes += (owner.item.notes ? '\n' : '') + '• ' + block.text; }
  }
  for (const { item, fields, warn, block } of owners.values()) {
    assignFields(item, fields, warn);
    item.source.endLine = block.endLine;
    if (item.source.fields) for (const field of fields) item.source.fields[field.key] ??= { from: field.from, to: field.to };
  }
  return result;
}

// Splits an item's text into its title and the fields at its end, right to left.
function readWords(text, base, kind, flavor, warn) {
  const specs = kind === 'person' ? PERSON_FIELDS : flavor.fields, fields = [];
  const pattern = kind === 'person' ? PERSON_WORD : flavor.word;
  let rest = text.trimEnd();
  for (;;) {
    const match = pattern.exec(rest);
    if (!match) break;
    const raw = match[1], from = match.index + match[0].indexOf(raw), span = { from: base + from, to: base + from + raw.length };
    const field = flavor.read?.(raw, specs, kind) ?? readWord(raw, specs);
    if (!field) break;
    if (field.error) { if (!raw.startsWith('![')) warn(field.error); break; } // bad pictures are reported below
    fields.push({ ...field, ...span });
    rest = rest.slice(0, match.index).trimEnd();
  }
  strayFields(rest, specs, pattern, flavor, kind, warn);
  // Pictures inside the title count too.
  const titleEnd = base + rest.length;
  rest = rest.replace(IMAGE, (raw, alt, url) => {
    const checked = checkImageURL(url);
    if (!checked.ok) { warn(checked.message); return raw; }
    fields.push({ key: 'image', raw, property: 'images', value: [{ url: checked.url, alt }], adds: true, from: base, to: base });
    return ' ';
  });
  return { title: rest.replace(/\\([:#^!@])/g, '$1').replace(/[ \t]{2,}/g, ' ').trim(), titleEnd, fields };
}
// Words at the end of a title that look like fields but were not read as
// fields: a misspelled key, or real fields hidden by a word to their right.
const WORD = /(?:^|\s)((?:"[^"\n]*"|[^\s"])+)$/u, SHAPED = /^(?:[\^#!]\S|[A-Za-z][A-Za-z-]*:(?!\/\/)\S)/u;
function strayFields(rest, specs, pattern, flavor, kind, warn) {
  const words = [];
  for (let text = rest, match; (match = WORD.exec(text)) && (SHAPED.test(match[1]) || isField(match[1], specs, pattern, flavor, kind) !== null); text = text.slice(0, match.index).trimEnd()) words.unshift(match[1]);
  for (const word of words) { const meant = nearMiss(word, specs); if (meant) warn(`“${word}” is not a field. Did you mean “${meant}”?`); }
  const lost = words.slice(0, -1).filter(word => isField(word, specs, pattern, flavor, kind));
  if (lost.length) warn(`“${lost.join(' ')}” ${lost.length > 1 ? 'are' : 'is'} read as text, because fields stop at “${words.at(-1)}”.`);
}
// true for a good field, false for a field with a bad value, null for no field.
function isField(word, specs, pattern, flavor, kind) {
  if (pattern.exec(word)?.[1] !== word) return null;
  const field = flavor.read?.(word, specs, kind) ?? readWord(word, specs);
  return field ? !field.error : null;
}
const VALUE = String.raw`(?:"[^"\n]*"|[^\s"])+`, PICTURE = String.raw`!\[[^\]\n]*\]\([^)\s]*\)`;
export const wordPattern = (specs, extra = []) => new RegExp(String.raw`(?:^|\s)(${[PICTURE, `(?:${Object.keys(specs).join('|')}):${VALUE}`, ...extra].join('|')})$`, 'u');
const PERSON_WORD = wordPattern(PERSON_FIELDS);

export function readWord(raw, specs) {
  if (raw.startsWith('![')) {
    const [, alt, url] = new RegExp(IMAGE.source).exec(raw), checked = checkImageURL(url);
    return checked.ok ? { key: 'image', raw, property: 'images', value: [{ url: checked.url, alt }], adds: true } : { error: checked.message };
  }
  if (raw.startsWith('#')) return { key: raw, raw, property: 'tags', value: [raw.slice(1)], adds: true };
  if (raw.startsWith('^')) return { key: 'id', raw, property: 'key', value: raw.slice(1), adds: false };
  if (raw === '!high' || raw === '!low') return { key: 'priority', raw, property: 'priority', value: raw.slice(1), adds: false };
  const colon = raw.indexOf(':');
  return readField(specs, raw.slice(0, colon), raw, raw.slice(colon + 1));
}
export { TASK_FIELDS };
