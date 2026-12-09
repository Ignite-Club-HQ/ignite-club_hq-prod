import { useNavigate } from "react-router-dom";
import { ArrowLeft } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { safeOpenUrl } from "@/lib/safeOpenUrl";

export default function AdMobSettingsPage() {
  const navigate = useNavigate();
  return (
    <div className="space-y-6 py-6">
      <div className="flex items-center gap-3">
        <Button variant="ghost" size="icon" aria-label="Go back" onClick={() => navigate(-1)}>
          <ArrowLeft className="h-5 w-5" />
        </Button>
        <h1 className="text-2xl font-bold">AdMob Settings</h1>
      </div>
      <Card>
        <CardHeader>
          <CardTitle className="text-base">Native Home ads</CardTitle>
          <CardDescription>Set the Android and iOS app IDs and Home ad unit IDs in Codemagic before building.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4 text-sm">
          <p>Register the Android app and iOS app using the package or bundle ID <code>app.lovable.igniteteamhub</code>. Create a Native advanced ad unit for Home on each platform.</p>
          <p>The Home pilot is limited to approved adult Internet Identity accounts in one-team Free clubs. Each participant chooses whether to show ads.</p>
          <Button variant="outline" onClick={() => void safeOpenUrl("https://admob.google.com/")}>Open Google AdMob</Button>
        </CardContent>
      </Card>
    </div>
  );
}
