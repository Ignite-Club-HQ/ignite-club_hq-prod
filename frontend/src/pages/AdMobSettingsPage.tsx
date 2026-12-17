import { AdvertisingControl } from "@/components/ads/AdvertisingControl";
import { useNavigate } from "react-router-dom";
import { ArrowLeft } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { safeOpenUrl } from "@/lib/safeOpenUrl";
import placements from "../../native/admob-placements.json";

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
      <AdvertisingControl />
      <Card>
        <CardHeader>
          <CardTitle className="text-base">Native ads and sponsorship placements</CardTitle>
          <CardDescription>Store builds exclude AdMob during privacy review. DEV builds use Google test units only.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4 text-sm">
          <p>Register the Android app and iOS app using the package or bundle ID <code>app.lovable.igniteteamhub</code>. A platform can use one shared ad unit or separate units for individual placements.</p>
          <p>AdMob fills empty advertising slots for eligible adults in Free clubs. Club sponsors and Ignite-managed ads use their existing settings.</p>
          <ul className="grid gap-1 sm:grid-cols-2">
            {Object.entries(placements).map(([id, name]) => <li key={id}>{name}</li>)}
          </ul>
          <Button variant="outline" onClick={() => void safeOpenUrl("https://admob.google.com/")}>Open Google AdMob</Button>
        </CardContent>
      </Card>
    </div>
  );
}
