import type { PluginContext, PluginEvent } from "@paperclipai/plugin-sdk";
import { escapeMarkdownV2, type SendMessageOptions } from "./telegram-api.js";
import { escapeHtml } from "./rich-messages.js";

// Resolve the author through the company-scoped SDK. Assignment is not authorship.
export async function senderLabel(ctx: PluginContext, company: string, agentId: unknown): Promise<string> {
  if (typeof agentId === "string" && agentId) {
    try {
      const agent = await ctx.agents.get(agentId, company);
      const name = agent?.name?.replace(/[\r\n\t]+/g, " ").trim();
      if (name && name.length <= 160 && (!agent?.companyId || agent.companyId === company)) return "🤖 " + name;
    } catch { /* Missing profiles must not suppress the notification. */ }
  }
  return "📎 Paperclip";
}

export function withSender(label: string, text: string, mode?: SendMessageOptions["parseMode"]): string {
  const header = mode === "HTML" ? `<b>${escapeHtml(label)}</b>`
    : mode === "MarkdownV2" ? `*${escapeMarkdownV2(label)}*` : label;
  return text ? header + "\n" + text : header;
}

export async function signIssue(ctx: PluginContext, event: PluginEvent,
    msg: { text: string; options: SendMessageOptions }): Promise<void> {
  const p = event.payload as Record<string,unknown>;
  const actor = event.actorType === "agent" ? event.actorId : undefined;
  // When the worker appends a separately fetched comment, it can have a
  // different author, including a human. Null is intentional in that case.
  const id = Object.hasOwn(p, "_noteAuthorId") ? p._noteAuthorId
    : p.authorAgentId ?? actor ?? (event.eventType === "issue.created" ? p.createdByAgentId : undefined);
  const label = await senderLabel(ctx, event.companyId, id);
  msg.text = withSender(label, msg.text, msg.options.parseMode);
  for (const page of msg.options.richPages ?? []) {
    page.html = `<p><b>${escapeHtml(label)}</b></p>` + page.html;
    if (page.plain) page.plain = withSender(label, page.plain);
  }
}
