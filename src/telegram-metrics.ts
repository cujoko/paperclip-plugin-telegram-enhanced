import type { PluginContext } from "@paperclipai/plugin-sdk";

// A background Telegram poll may run while the host handles another invocation.
// Paperclip can then decline unscoped metrics even when company reads succeed.
// A declined counter must never cancel a command or replay an accepted message.
export const metricHealth = { droppedMetrics: 0 };

export function countTelegramEvent(ctx: PluginContext, name: string): void {
  try {
    void ctx.metrics.write(name, 1).catch(() => { metricHealth.droppedMetrics++; });
  } catch {
    // A client may reject a call synchronously before creating its promise.
    metricHealth.droppedMetrics++;
  }
}
