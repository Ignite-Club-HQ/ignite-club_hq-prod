import { useState, type ReactNode } from "react";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";

type ClubPlanTier = "pro" | "pro_football";

interface ClubPlanTabsProps {
  activeTier: ClubPlanTier | null;
  proContent: ReactNode;
  footballContent: ReactNode;
}

/** Browsing a product is independent of the club's subscription. */
export function ClubPlanTabs({ activeTier, proContent, footballContent }: ClubPlanTabsProps) {
  const [selection, setSelection] = useState<ClubPlanTier | null>(null);
  // Let asynchronous subscription reads choose the initial tab, but never
  // override an explicit user selection during a background refetch.
  const selectedTab = selection ?? activeTier ?? "pro";

  return (
    <Tabs
      value={selectedTab}
      onValueChange={(value) => {
        if (value === "pro" || value === "pro_football") setSelection(value);
      }}
      className="w-full"
    >
      <TabsList className="grid w-full grid-cols-2">
        <TabsTrigger value="pro">
          Ignite Pro {activeTier === "pro" && "✓"}
        </TabsTrigger>
        <TabsTrigger value="pro_football">
          Ignite Football Pro {activeTier === "pro_football" && "✓"}
        </TabsTrigger>
      </TabsList>
      <TabsContent value="pro" className="mt-4 space-y-4">
        {proContent}
      </TabsContent>
      <TabsContent value="pro_football" className="mt-4 space-y-4">
        {footballContent}
      </TabsContent>
    </Tabs>
  );
}
