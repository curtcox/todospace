import { parseMarkdown, wordPattern } from './parse.js';
import { TASK_FIELDS, NAME, readField } from '../fields.js';
const { id, img: _img, ...FIELDS } = TASK_FIELDS, TAG = String.raw`#[\p{L}][\p{L}\p{N}_/-]*`;
const BOXES = { ' ': 'open', x: 'done', X: 'done' }, ALL_BOXES = { ...BOXES, '/': 'active', '-': 'cancelled' };
const TASKLINES = { boxes: ALL_BOXES, people: true, fields: FIELDS, word: wordPattern(FIELDS, [String.raw`\^${NAME}`, TAG, '!high', '!low']) };

// GitHub task lists have no fields of their own; ours are extensions.
const WITH_ID = { ...FIELDS, id };
const GFM = { boxes: BOXES, people: false, fields: WITH_ID, word: wordPattern(WITH_ID, [TAG]) };

// Obsidian Tasks: emoji fields, https://publish.obsidian.md/tasks
const PRIORITY = { '🔺': 'highest', '⏫': 'high', '🔼': 'medium', '🔽': 'low', '⏬': 'lowest' };
const DATES = { '📅': 'due', '📆': 'due', '🗓': 'due', '🛫': 'start', '⏳': 'scheduled', '➕': 'created', '✅': 'done', '❌': 'cancelled' };
const KEY = String.raw`[A-Za-z0-9_-]+`;
const EMOJI = [String.raw`(?:${Object.keys(DATES).join('|')})️? *\d{4}-\d\d-\d\d`, String.raw`(?:${Object.keys(PRIORITY).join('|')})️?`,
  String.raw`🔁️? *[A-Za-z0-9 ,!]+`, String.raw`🆔️? *${KEY}`, String.raw`⛔️? *${KEY}(?: *, *${KEY})*`, String.raw`🏁️? *\w+`, String.raw`\^[A-Za-z0-9-]+`];
function readEmoji(raw) {
  const [icon] = raw, value = raw.slice(icon.length).replace(/^️/, '').trim(), field = (key, property, content, adds = false) => ({ key, raw, property, value: content, adds });
  if (Object.hasOwn(DATES, icon)) {
    const key = DATES[icon], read = readField({ [key]: [key, FIELDS.due[1]] }, key, raw, value);
    return read;
  }
  if (Object.hasOwn(PRIORITY, icon)) return field('priority', 'priority', PRIORITY[icon]);
  switch (icon) {
    case '🔁': return field('recurrence', 'recurrence', value);
    case '🆔': return field('id', 'key', value);
    case '⛔': return field('after', 'after', value.split(/ *, */).map(key => ({ key, lag: 0 })), true);
    case '🏁': return field('onDone', 'onDone', value);
    case '^': return field('block', 'block', value);
    default: return null;
  }
}
const OBSIDIAN = { boxes: ALL_BOXES, people: false, fields: WITH_ID, word: wordPattern(WITH_ID, [...EMOJI, TAG]), read: readEmoji };
function obsidianTasks(src) {
  const result = parseMarkdown(src, OBSIDIAN);
  for (const task of result.tasks) {
    task.start ??= task.scheduled ?? null;
    // Block links must stay last on their line.
    const block = task.source.fields.block;
    if (block) { task.source.end = block.from; while (/[ \t]/.test(src[task.source.end - 1])) task.source.end--; }
    for (const key of ['scheduled', 'cancelled', 'onDone', 'block']) delete task[key];
  }
  return result;
}
export const tasklines = src => parseMarkdown(src, TASKLINES);
export const gfm = src => parseMarkdown(src, GFM);
export const obsidian = obsidianTasks;
