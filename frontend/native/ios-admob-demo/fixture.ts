let scope = '"android-ios-au"';
let account = "";
let club = "";
let icp = true;
export const setScope = (value: string) => { scope = value; };
export const setIcpSession = (value: boolean) => { icp = value; };
export function setMember(member: string, memberClub: string) {
  account = member;
  club = memberClub;
}
export const readLiveAppConfig = async (key: string) => key === "commercial_ads_scope_v3" ? scope : "false";
export const isIcpProviderMounted = () => icp;
export const resolveAuthBackend = () => icp ? "icp" : "supabase";
export const supabase = { from() { throw new Error("The demo cannot use legacy storage"); } };
export const withFeatureBackend = async (_area: string, routes: {
  icp: (ctx: { identity: { getPrincipal: () => { toText: () => string } } }) => Promise<unknown>;
}) => routes.icp({ identity: { getPrincipal: () => ({ toText: () => account }) } });
export const getLiveMyRoleGrants = async () => [{ club: [club], team: [] }];
export const getLiveClubSubscription = async () => null;
export const getLiveTeam = async () => [];
export const getLiveTeamSubscription = async () => null;
export const listLiveTeams = async () => [];
export const fetchLiveCallerIapPro = async () => false;
export const liveHasAnyPro = () => false;
export const getLiveClubWebsitePaymentActive = async (_ctx: unknown, id: string) => id === "synthetic-au-paid";
export const getLiveClubHomeCountries = async (_ctx: unknown, ids: string[]) => Object.fromEntries(ids.map(id => [id, id === "synthetic-nz-free" ? "NZ" : "AU"]));
export const ReportAd = () => null;
