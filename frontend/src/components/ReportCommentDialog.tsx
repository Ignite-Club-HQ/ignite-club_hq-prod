import { ReportContentDialog, type ReportReason } from "@/components/reporting/ReportContentDialog";

interface ReportCommentDialogProps {
  conversationId?: string;
  isOpen: boolean;
  onClose: () => void;
  commentId: string;
}

const REPORT_REASONS: readonly ReportReason[] = [
  { value: "inappropriate", label: "Inappropriate content" },
  { value: "offensive", label: "Offensive or harmful" },
  { value: "harassment", label: "Harassment or bullying" },
  { value: "spam", label: "Spam or misleading" },
  { value: "other", label: "Other" },
];

export function ReportCommentDialog({ isOpen, onClose, commentId, conversationId }: ReportCommentDialogProps) {
  return (
    <ReportContentDialog
      isOpen={isOpen}
      onClose={onClose}
      subjectKind="comment"
      subjectId={commentId}
      conversationId={conversationId}
      subject="Comment"
      description="Report an inappropriate or unsafe comment."
      question="Why are you reporting this comment?"
      reasons={REPORT_REASONS}
      radioIdPrefix="comment"
      detailsId="comment-details"
      invokeName="send-comment-report-email"
      buildBody={(reason, additionalDetails) => ({
        commentId,
        reason,
        additionalDetails,
      })}
    />
  );
}
