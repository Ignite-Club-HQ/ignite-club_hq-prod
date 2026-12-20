import type { NewsAudienceTag } from "@/features/news/newsAudienceTags";

export default function NewsAudienceTags({ tags }: { tags: readonly NewsAudienceTag[] }) {
  if (tags.length === 0) return null;
  return (
    <span className="flex min-w-0 flex-wrap gap-1.5" role="group" aria-label="Audience">
      {tags.map(tag => (
        <span key={tag.key} className="max-w-full break-words rounded-full bg-primary/10 px-2 py-0.5 text-xs font-medium text-primary">
          {tag.label}
        </span>
      ))}
    </span>
  );
}
