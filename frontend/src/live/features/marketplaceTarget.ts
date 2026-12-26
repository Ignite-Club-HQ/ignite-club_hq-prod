export function marketplaceTarget(environment?: string, configured?: string) {
  if (environment === "opencloud-dev") return "cxazs-kaaaa-aaac5-aaerq-cai";
  const id = configured?.trim();
  const production = "cqb7g-hyaaa-aaac5-aaera-cai";
  if (environment === "opencloud-prod")
    return !id || id === production ? production : undefined;
  if (id === production) return undefined;
  return id === "cxazs-kaaaa-aaac5-aaerq-cai" ? undefined : id;
}
