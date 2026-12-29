export const graphemes = new Intl.Segmenter('en', { granularity: 'grapheme' });

const wide = /[\p{Emoji_Presentation}\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe10-\ufe6f\uff01-\uff60\uffe0-\uffe6\u{20000}-\u{3ffff}]/u;
export const segmentWidth = segment => /\uFE0F/u.test(segment) || wide.test(segment) ? 2 : 1;

export function textWidth(text) {
  let width = 0;
  for (const { segment } of graphemes.segment(text)) width += segmentWidth(segment);
  return width;
}

export function padText(text, width) {
  return text + ' '.repeat(Math.max(0, width - textWidth(text)));
}

export function wrapText(text, width) {
  if (textWidth(text) <= width) return [text];
  const lines = [];
  let line = '', used = 0, gap = '';
  const nextLine = () => {
    if (line) lines.push(line);
    line = '';
    used = 0;
  };
  for (const word of text.match(/\s+|\S+/gu) ?? []) {
    if (/^\s/u.test(word)) {
      gap = word;
      continue;
    }
    const wordWidth = textWidth(word);
    const gapWidth = textWidth(gap);
    if (line && used + gapWidth + (wordWidth <= width ? wordWidth : 2) > width) nextLine();
    if (line) {
      line += gap;
      used += gapWidth;
    }
    if (wordWidth <= width) {
      line += word;
      used += wordWidth;
    } else {
      for (const { segment } of graphemes.segment(word)) {
        const size = segmentWidth(segment);
        if (used + size > width) nextLine();
        line += segment;
        used += size;
      }
    }
  }
  return [...lines, line];
}
