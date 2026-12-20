import { splitNewsBody, type NewsAttachment } from "@/features/news/newsAttachments";
import NewsAttachments, { NewsAttachmentItem } from "@/components/news/NewsAttachments";

/**
 * Article body with attachments rendered exactly where the author placed them.
 * Anything the author never placed inline falls back to the trailing gallery.
 */
export default function NewsArticleBody({
  content,
  attachments,
}: {
  content: string;
  attachments: NewsAttachment[];
}) {
  const { segments, usedAnchors } = splitNewsBody(content || "", attachments);
  const leftovers = attachments.filter(a => !a.anchor || !usedAnchors.has(a.anchor));

  return (
    <div className="space-y-3">
      {segments.map((segment, index) =>
        segment.type === "text" ? (
          <p key={`text-${index}`} className="whitespace-pre-wrap text-sm leading-relaxed text-foreground">
            {segment.text.trim()}
          </p>
        ) : (
          <NewsAttachmentItem key={`attachment-${index}`} attachment={segment.attachment} />
        ),
      )}
      <NewsAttachments attachments={leftovers} />
    </div>
  );
}
