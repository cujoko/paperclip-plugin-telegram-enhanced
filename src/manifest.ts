import type { PaperclipPluginManifestV1 } from "@paperclipai/plugin-sdk";
import { PLUGIN_ID, PLUGIN_VERSION } from "./constants.js";

const manifest: PaperclipPluginManifestV1 = {
  id: PLUGIN_ID,
  apiVersion: 1,
  version: PLUGIN_VERSION,
  displayName: "Telegram Enhanced · Private Chat",
  description:
    "Уведомления и ответы на вопросы в личном чате. Согласования остаются в Paperclip.",
  author: "Odience Network",
  categories: ["connector", "automation"],
  capabilities: [
    "companies.read",
    "projects.read",
    "issues.read",
    "issue.comments.read",
    // Question cards: find agent questions when a run ends (hosts do not emit
    // an interaction event to plugins) and notice when they are settled.
    "issue.interactions.read",
    "agents.read",
    "agent.tools.register",
    "events.subscribe",
    "events.emit",
    "plugin.state.read",
    "plugin.state.write",
    "http.outbound",
    "activity.log.write",
    "metrics.write",
    "jobs.schedule",
  ],
  entrypoints: {
    worker: "./dist/private-worker.js",
  },
  jobs: [
    {
      jobKey: "telegram-daily-digest",
      displayName: "Telegram Digest",
      description: "Send a summary of agent activity to Telegram (daily or bidaily).",
      schedule: "0 * * * *",
    },
    {
      jobKey: "check-escalation-timeouts",
      displayName: "Check Escalation Timeouts",
      description: "Check for timed-out escalations and apply default actions.",
      schedule: "* * * * *",
    },
    {
      jobKey: "sync-question-cards",
      displayName: "Sync Question Cards",
      description: "Close Telegram question cards settled in Paperclip and remind about unanswered ones.",
      schedule: "*/5 * * * *",
    },
    {
      jobKey: "check-watches",
      displayName: "Check Proactive Watches",
      description: "Evaluate registered watches and send suggestions when conditions are met.",
      schedule: "*/15 * * * *",
    },
    {
      jobKey: "refresh-company-directory",
      displayName: "Refresh Company Directory",
      description: "Keep the /connect company list current from an invocation-scoped context.",
      schedule: "*/10 * * * *",
    },
  ],
  tools: [
    {
      name: "escalate_to_human",
      displayName: "Escalate to Human",
      description: "Escalate a conversation to a human when you cannot handle it confidently",
      parametersSchema: { type: "object" },
    },
    {
      name: "handoff_to_agent",
      displayName: "Handoff to Agent",
      description: "Hand off work to another agent in this thread",
      parametersSchema: { type: "object" },
    },
    {
      name: "discuss_with_agent",
      displayName: "Discuss with Agent",
      description: "Start a back-and-forth conversation with another agent",
      parametersSchema: { type: "object" },
    },
    {
      name: "register_watch",
      displayName: "Register Watch",
      description: "Register a proactive watch that monitors entities and sends suggestions",
      parametersSchema: { type: "object" },
    },
    {
      name: "send_to_telegram",
      displayName: "Send Telegram Message",
      description: "Send text and Markdown content to a Telegram chat, with optional thread and project-key file routing.",
      parametersSchema: { type: "object" },
    },
    {
      name: "send_file_to_telegram",
      displayName: "Send File to Telegram",
      description: "Deprecated compatibility alias for send_to_telegram.",
      parametersSchema: { type: "object" },
    },
  ],
};

export default manifest;
