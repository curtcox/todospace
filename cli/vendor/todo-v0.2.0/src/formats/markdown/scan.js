// Finds headings, list items and the text under them in Markdown, with source
// offsets. Only what checklists need: a child is any item indented at least two
// columns past its parent's marker. Front matter and fenced code are skipped. As in
// CommonMark, a marker four or more columns past where its container's text starts
// (four at the top level) is code or a paragraph's continuation, not an item.
const width = text => [...text].reduce((sum, char) => sum + (char === '\t' ? 4 - sum % 4 : 1), 0);

export function scan(src) {
  const blocks = [], stack = [], lines = src.split('\n');
  let offset = 0, fence = null, front = /^---\s*$/.test(lines[0]) && lines.slice(1).some(line => /^---\s*$/.test(line));
  lines.forEach((raw, index) => {
    const text = raw.endsWith('\r') ? raw.slice(0, -1) : raw, from = offset, line = index + 1;
    offset += raw.length + 1;
    if (front) { if (index > 0 && /^---\s*$/.test(text)) front = false; return; }
    const mark = /^\s*(`{3,}|~{3,})/.exec(text);
    if (fence) { if (mark && mark[1].startsWith(fence)) fence = null; return; }
    if (mark) { fence = mark[1]; return; }
    if (!text.trim()) return;
    const heading = /^ {0,3}(#{1,6})\s+(.*?)(?:\s+#+)?\s*$/.exec(text);
    if (heading) { stack.length = 0; blocks.push({ type: 'heading', line, level: heading[1].length, text: heading[2] }); return; }
    let item = /^([ \t]*)([-*+]|\d{1,9}[.)])([ \t]+)(.*)$/.exec(text);
    const parentOf = indent => { while (stack.length && indent < stack.at(-1).indent + 2) stack.pop(); return stack.at(-1) ?? null; };
    if (item && width(item[1]) >= (parentOf(width(item[1]))?.content ?? 0) + 4) item = null;
    if (item) {
      const indent = width(item[1]);
      const at = item[0].length - item[4].length;
      const block = { type: 'item', line, endLine: line, indent, content: width(item[1] + item[2] + item[3]), parent: stack.at(-1) ?? null, text: item[4], from: from + at, to: from + text.trimEnd().length };
      for (const open of stack) open.endLine = line;
      stack.push(block); blocks.push(block); return;
    }
    const indent = width(/^[ \t]*/.exec(text)[0]);
    while (stack.length && indent <= stack.at(-1).indent) stack.pop();
    for (const open of stack) open.endLine = line;
    if (stack.length) { const at = text.length - text.trimStart().length; blocks.push({ type: 'text', line, owner: stack.at(-1), text: text.trim(), from: from + at, to: from + text.trimEnd().length }); }
  });
  return blocks;
}
