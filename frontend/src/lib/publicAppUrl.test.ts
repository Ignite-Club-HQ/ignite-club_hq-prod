import { afterEach, describe, expect, it, vi } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import {
  appStoreLink, clubEnrolLink, competitionClaimLink, eventLink, getPublicAppUrl,
  pendingInviteLink, publicAppLink, shortInviteLink, teamJoinLink, teamLink,
} from "./publicAppUrl";
import { PUBLIC_INVITE_ORIGIN } from "./inviteLinks";
import { getDeepLink, getShareUrl } from "./shareUtils";
import { buildPublicEoiUrl } from "./eoiUtils";

const PUBLIC = "https://igniteclubhq.app";

function pretendOrigin(origin: string) {
  vi.stubGlobal("location", { ...window.location, origin, href: `${origin}/teams/t1`, hostname: new URL(origin).hostname });
}

afterEach(() => vi.unstubAllGlobals());

describe("getPublicAppUrl", () => {
  it.each(["https://localhost", "capacitor://localhost", "http://localhost:8080", "https://preview.example.app"])(
    "returns the public address when the app runs at %s", origin => {
      pretendOrigin(origin);
      expect(getPublicAppUrl()).toBe(PUBLIC);
      expect(PUBLIC_INVITE_ORIGIN).toBe(PUBLIC);
    });
});

describe("share link builders inside the phone app (origin https://localhost)", () => {
  it("every generated link starts with the public address", () => {
    pretendOrigin("https://localhost");
    const links = [
      teamJoinLink("fdPnPKUArKAW36Xg"), pendingInviteLink("tok"), shortInviteLink("Ab12Cd"),
      eventLink("e1"), teamLink("t1"), clubEnrolLink("c1"), competitionClaimLink("claim"),
      appStoreLink("ios"), appStoreLink("android"), publicAppLink("competitions/join?token=x"),
      getShareUrl("event", "e1"), getDeepLink("photo", "p1"), getDeepLink("folder", "f1"),
      buildPublicEoiUrl("Basket Range", "2027"),
    ];
    for (const link of links) {
      expect(link.startsWith(`${PUBLIC}/`)).toBe(true);
      expect(link).not.toContain("localhost");
    }
  });

  it("keeps the token and route unchanged", () => {
    expect(teamJoinLink("fdPnPKUArKAW36Xg")).toBe(`${PUBLIC}/join/fdPnPKUArKAW36Xg`);
    expect(shortInviteLink("Ab12Cd")).toBe(`${PUBLIC}/j/Ab12Cd`);
    expect(pendingInviteLink("a/b")).toBe(`${PUBLIC}/join/p/a%2Fb`);
    expect(competitionClaimLink("claim")).toBe(`${PUBLIC}/claim-team?token=claim`);
  });
});

describe("source guard", () => {
  // Payment and sign-in return addresses legitimately use the current origin;
  // links given to other people must not.
  const SHARED = /location\.origin\}?\s*[`"']?\s*\+?\s*[`"']?\/(join|j\/|i\/|events|teams|claim-team|clubs\/[^`"']*\/enrol|eoi|competitions|media|vault\/folder|mini-leagues)/;
  const RETURN_ADDRESS = /payment=|success_?url|cancel_?url/i;
  const walk = (dir: string): string[] => readdirSync(dir).flatMap(name => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === "node_modules" || name === "generated" ? [] : walk(path);
    return /\.(ts|tsx)$/.test(name) && !/\.test\./.test(name) ? [path] : [];
  });
  it("no shared link is built from the browser or phone origin", () => {
    const offenders = walk(join(process.cwd(), "src")).filter(file =>
      readFileSync(file, "utf8").split("\n").some(line => SHARED.test(line) && !RETURN_ADDRESS.test(line)));
    expect(offenders).toEqual([]);
  });
});
