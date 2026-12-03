import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

const IP_ERROR = /^(?:Codex error: )?Your IP is not authorized to make this request\.$/;

export default function (pi: ExtensionAPI) {
  pi.on("message_end", ({ message }) => {
    if (
      message.role !== "assistant" ||
      message.provider !== "openai-codex" ||
      message.api !== "openai-codex-responses" ||
      message.stopReason !== "error" ||
      !message.errorMessage ||
      !IP_ERROR.test(message.errorMessage.trim())
    ) return;

    // Pi 1.7.0 classifies the finalized message before applying its native retry policy.
    return {
      message: {
        ...message,
        errorMessage: `${message.errorMessage.trimEnd()}\n[pi-codex-ip-retry: eligible for retry delay]`,
      },
    };
  });
}
