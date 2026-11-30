import { describe, expect, it } from "vitest";
import { clubMemberPrincipalsFromGrants } from "./messaging";

const A = "aaaaa-aa";
const B = "rrkah-fqaaa-aaaaa-aaaaq-cai";

describe("clubMemberPrincipalsFromGrants", () => {
  it("returns each member of this club once, from principal-prefixed account ids", () => {
    const out = clubMemberPrincipalsFromGrants([
      { account_id: `principal:${A}`, club: ["club-1"] },
      { account_id: A, club: ["club-1"] },
      { account_id: `principal:${B}`, club: ["club-1"] },
    ], "club-1");
    expect(out.map(p => p.toText())).toEqual([A, B]);
  });

  it("leaves out other clubs, app-wide grants, anonymous and malformed ids", () => {
    const out = clubMemberPrincipalsFromGrants([
      { account_id: `principal:${A}`, club: ["club-2"] },
      { account_id: `principal:${B}`, club: [] },
      { account_id: "principal:2vxsx-fae", club: ["club-1"] },
      { account_id: "not-a-principal", club: ["club-1"] },
    ], "club-1");
    expect(out).toEqual([]);
  });
});
