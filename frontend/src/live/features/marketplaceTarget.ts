export function marketplaceTarget(environment?: string, configured?: string) {
  if (environment === "opencloud-dev") return "cxazs-kaaaa-aaac5-aaerq-cai";
  const id = configured?.trim();
  return id === "cxazs-kaaaa-aaac5-aaerq-cai" ? undefined : id;
}
