type DirectMessagePreview = {
  text?: string | null;
  encrypted_message_count?: number;
  encrypted_preview_loading?: boolean;
  encrypted_send_status?: "sending" | "failed";
};

const legacyPlaceholder = /^\s*(\u{1F512}\s*)?(new )?encrypted message\s*$/iu;

export function directMessagePreview(last?: DirectMessagePreview | null) {
  const storedText = last?.text ?? "";
  const legacy = last?.encrypted_message_count === undefined && !last?.encrypted_send_status && legacyPlaceholder.test(storedText);
  return {
    text: legacy ? "" : storedText,
    encrypted: legacy || !!last?.encrypted_preview_loading || (last?.encrypted_message_count ?? 0) > 0,
  };
}
