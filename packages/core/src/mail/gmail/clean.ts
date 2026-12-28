import { compile } from 'html-to-text';

/** Architecture §5.4: cleaned bodies passed downstream are capped at about 12k characters. */
export const MESSAGE_CONTENT_MAX_CHARS = 12_000;

const convertHtml = compile({
  wordwrap: false,
  selectors: [
    { selector: 'a', options: { hideLinkHrefIfSameAsText: true } },
    { selector: 'img', format: 'skip' },
    { selector: 'script', format: 'skip' },
    { selector: 'style', format: 'skip' },
    { selector: 'head', format: 'skip' },
  ],
});

export function htmlToPlainText(html: string): string {
  try {
    return convertHtml(html);
  } catch {
    return html.replace(/<[^>]{0,200}>/g, ' ');
  }
}

export function cleanMessageText(raw: string): { text: string; truncated: boolean } {
  let text = raw.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  text = stripQuotedReplies(text);
  text = stripSignatures(text);
  text = collapseBlankLines(text).trim();
  if (text.length > MESSAGE_CONTENT_MAX_CHARS) {
    return { text: text.slice(0, MESSAGE_CONTENT_MAX_CHARS), truncated: true };
  }
  return { text, truncated: false };
}

function stripQuotedReplies(text: string): string {
  const lines = text.split('\n');
  let cut = lines.length;
  for (let i = 0; i < lines.length; i += 1) {
    const line = (lines[i] ?? '').trim();
    const next = (lines[i + 1] ?? '').trim();
    if (isQuoteBoundary(line, next)) {
      cut = i;
      break;
    }
  }
  const kept = lines.slice(0, cut);
  while (kept.length > 0 && /^\s*>/.test(kept[kept.length - 1] ?? '')) kept.pop();
  return kept.join('\n');
}

function isQuoteBoundary(line: string, next: string): boolean {
  if (/^on\s.{1,240}\swrote:$/i.test(line)) return true;
  if (/^on\s.{1,240}$/i.test(line) && /^wrote:$/i.test(next)) return true;
  if (/^-{2,}\s*original message\s*-{2,}$/i.test(line)) return true;
  if (/^_{8,}$/.test(line)) return true;
  if (/^from:\s.+/i.test(line) && /^(sent|date):\s.+/i.test(next)) return true;
  return false;
}

function stripSignatures(text: string): string {
  const lines = text.split('\n');
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] ?? '';
    if (line === '--' || line === '-- ') return lines.slice(0, i).join('\n');
    if (/^sent from my /i.test(line.trim())) return lines.slice(0, i).join('\n');
  }
  return text;
}

function collapseBlankLines(text: string): string {
  return text.replace(/\n{3,}/g, '\n\n');
}
