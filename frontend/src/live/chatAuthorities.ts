import type { IcpTargetConfig } from "./targetRegistry";

export const baseDevPii = "ekzhk-jaaaa-aaac5-aadya-cai";
export const baseProdPii = "gpwmf-yiaaa-aaac5-aaeia-cai";
const devPiiByMessaging: Readonly<Record<string, string>> = {
  "gzgek-byaaa-aaac5-aadwq-cai": baseDevPii,
  "f4s7b-4qaaa-aaac5-aad5a-cai": "fjvom-5yaaa-aaac5-aad6q-cai",
};

export function isAutomaticDevTarget(target: IcpTargetConfig): boolean {
  const { messaging_domain, pii_access_control, identity_access } = target.canisterIds;
  return target.provider === "icp" && target.networkKind === "cloud_engine" && target.status === "active" &&
    target.host === "https://s53an-5aaaa-aaac5-aaaaa-cai.icp.net" &&
    identity_access === "h5lly-yyaaa-aaac5-aadqq-cai" && !!messaging_domain && !!pii_access_control &&
    devPiiByMessaging[messaging_domain] === pii_access_control;
}

const prodPiiByMessaging: Readonly<Record<string, string>> = {
  "e4jpf-qqaaa-aaac5-aaegq-cai": baseProdPii,
  "hz5uo-nyaaa-aaac5-aaena-cai": "hm2fd-mqaaa-aaac5-aaeoq-cai",
};

export function isAutomaticProdTarget(target: Pick<IcpTargetConfig, "host" | "canisterIds"> &
  Partial<Pick<IcpTargetConfig, "provider" | "networkKind" | "status">>): boolean {
  const { messaging_domain, pii_access_control, identity_access } = target.canisterIds;
  return target.provider === "icp" && target.networkKind === "cloud_engine" && target.status === "active" &&
    target.host === "https://s53an-5aaaa-aaac5-aaaaa-cai.icp.net" &&
    identity_access === "fyeax-jqaaa-aaac5-aaeaq-cai" && !!messaging_domain && !!pii_access_control &&
    prodPiiByMessaging[messaging_domain] === pii_access_control;
}

export function isNativeDmTarget(target: IcpTargetConfig): boolean {
  return isAutomaticDevTarget(target) || isAutomaticProdTarget(target);
}
