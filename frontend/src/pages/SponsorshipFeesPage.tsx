import { ArrowLeft } from "lucide-react";
import { useNavigate } from "react-router-dom";
import { SponsorshipFees } from "@/components/sponsor/SponsorshipFees";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { useIsAppAdmin } from "@/hooks/useIsAppAdmin";
import { resolveAuthBackend } from "@/live/authBackendMode";

export default function SponsorshipFeesPage() {
  const navigate = useNavigate();
  const { isAppAdmin, isLoading, error } = useIsAppAdmin();

  return (
    <div className="container mx-auto max-w-3xl space-y-6 px-4 py-6">
      <div className="flex items-center gap-3">
        <Button
          variant="ghost"
          size="icon"
          aria-label="Back to Admin"
          onClick={() => navigate("/admin")}
        >
          <ArrowLeft className="h-5 w-5" />
        </Button>
        <h1 className="text-2xl font-bold">Sponsorship Fees</h1>
      </div>
      {isLoading ? (
        <p role="status">Checking admin access…</p>
      ) : error || !isAppAdmin || resolveAuthBackend() !== "icp" ? (
        <p role="alert">
          Sign in with your Ignite app administrator Internet Identity to manage
          fees.
        </p>
      ) : (
        <Card>
          <CardHeader>
            <CardTitle className="text-lg">Marketplace commission</CardTitle>
            <CardDescription>
              The website shows sponsors the club price plus the Ignite fee. The
              club receives its full price.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <SponsorshipFees />
          </CardContent>
        </Card>
      )}
    </div>
  );
}
