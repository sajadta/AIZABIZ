import { botConfig } from "../state";
import { isRunningUnderTest } from "../lib/testEnv";

export interface TelegramNotificationOptions {
  /** Only intended for explicit unit tests injecting a mock transport. */
  forceInTest?: boolean;
  transport?: typeof fetch;
}

export async function sendTelegramNotification(
  message: string,
  options?: TelegramNotificationOptions,
) {
  if (isRunningUnderTest() && !options?.forceInTest) {
    return;
  }

  const token = botConfig.telegramBotToken;
  const chatId = botConfig.telegramChatId;
  if (!botConfig.telegramAlertsEnabled || !token || !chatId) return;

  const fetchImpl = options?.transport ?? fetch;

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 4000);
    const res = await fetchImpl(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        chat_id: chatId,
        text: message,
        parse_mode: "HTML",
      }),
      signal: controller.signal,
    });
    clearTimeout(timer);
    if (!res.ok) {
      // Non-blocking log for telegram api error status
    }
  } catch (e: any) {
    // Gracefully handle network timeouts or sandbox egress restrictions without throwing or logging noisy stack traces
    if (e?.name !== "AbortError") {
      // Silently ignore or log cleanly
    }
  }
}
