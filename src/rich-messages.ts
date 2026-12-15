import { splitTelegramMessage } from "./telegram-api.js";

// Only emit inert, attribute-free Rich HTML. Never let agent Markdown supply
// Telegram actions, embedded media, or a destination hidden behind link text.
export function escapeHtml(s: string): string {
  return s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

function inline(s: string): string {
  return escapeHtml(s).replace(/`([^`\n]+)`|\*\*([^*\n]+)\*\*/g,
    (_, code, bold) => code ? `<code>${code}</code>` : `<b>${bold}</b>`);
}

const cells = (line: string) => line.trim().slice(1, -1).split("|").map(c => c.trim());
const tableRow = (line: string) => /^\|.*\|$/.test(line);

function blocks(lines: string[]): string {
  const out: string[] = [];
  for (let i = 0; i < lines.length;) {
    const line = lines[i++].trim();
    if (!line) continue;
    if (line.startsWith("```")) {
      const code: string[] = [];
      while (i < lines.length && !lines[i].trim().startsWith("```")) code.push(lines[i++]);
      i++;
      if (code.length) out.push(`<pre>${escapeHtml(code.join("\n"))}</pre>`);
      else if (line !== "```") out.push(`<p>${escapeHtml(line)}</p>`);
      continue;
    }
    const next = lines[i]?.trim() ?? "";
    if (tableRow(line) && tableRow(next) && cells(line).length <= 20 &&
        cells(next).length === cells(line).length && cells(next).every(c => /^:?-{3,}:?$/.test(c))) {
      i++;
      const row = (s: string, tag: string) =>
        "<tr>" + cells(s).map(c => `<${tag}>${inline(c)}</${tag}>`).join("") + "</tr>";
      const rows = [row(line, "th")];
      while (i < lines.length && tableRow(lines[i].trim()) && cells(lines[i]).length === cells(line).length)
        rows.push(row(lines[i++], "td"));
      out.push("<table>" + rows.join("") + "</table>");
      continue;
    }
    if (/^[-*+]\s+/.test(line)) {
      const items = [line];
      while (i < lines.length && /^[-*+]\s+/.test(lines[i].trim())) items.push(lines[i++].trim());
      out.push("<ul>" + items.map(t => `<li>${inline(t.slice(2))}</li>`).join("") + "</ul>");
    } else if (/^#{1,6}\s+/.test(line)) {
      out.push(`<h3>${escapeHtml(line.replace(/^#+\s+/, ""))}</h3>`);
    } else {
      out.push(`<p>${inline(line)}</p>`);
    }
  }
  return out.join("");
}

export function richBody(text: string): string {
  const html = blocks(text.split(/\r?\n/));
  // Keep the entire page visible even for lists beyond Telegram's block limit.
  if (!html || (html.match(/<[a-z]/g) ?? []).length > 470)
    return `<pre>${escapeHtml(text)}</pre>`;
  return html;
}

export type RichPage = { html: string; plain?: string };

export function reportPages(heading: string, title: string, source: string | null, limit?: number): RichPage[] | undefined {
  if (!source || /\uFFFD{2,}/u.test(source) || heading.length + title.length > 1500) return;
  const raw = source.trim();
  if (!raw || (limit != null && raw.length > limit)) return;
  if (raw.length < 280 && !/^#{1,6}\s+|^```|^\|.*\|$|^[-*+]\s+|\*\*.+\*\*|`.+`/m.test(raw) && raw.split("\n").length < 6) return;
  // Split raw text before generating markup. Each part stays independently
  // readable and carries a plain copy for a rejected Bot API request.
  const chunks = splitTelegramMessage(raw, undefined, 30000);
  return chunks.map((part, i) => {
    const name = heading + (chunks.length > 1 ? ` · ${i+1}/${chunks.length}` : "");
    const header = `<p><b>${escapeHtml(name)}</b></p>` + (title ? `<p>${escapeHtml(title)}</p>` : "");
    return { html: header + richBody(part), plain: [name, title, part].filter(Boolean).join("\n") };
  });
}
