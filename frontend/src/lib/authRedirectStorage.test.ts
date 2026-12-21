import { describe, it, expect, vi, afterEach } from "vitest";
import {
  buildAuthPathWithRedirect,
  readIcpInviteProfileReturn,
  readRedirectParam,
  safeSessionGet,
  safeSessionSet,
} from "@/lib/authRedirectStorage";

describe("authRedirectStorage", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("carries the invite path in the auth URL", () => {
    expect(buildAuthPathWithRedirect("/join/p/abc123")).toBe("/auth?redirect=%2Fjoin%2Fp%2Fabc123");
  });

  it("refuses external destinations", () => {
    expect(buildAuthPathWithRedirect("//evil.example")).toBe("/auth");
    expect(buildAuthPathWithRedirect("https://reference.invalid")).toBe("/auth");
  });

  it("reads the redirect param back", () => {
    expect(readRedirectParam("?redirect=%2Fjoin%2Fp%2Fabc123")).toBe("/join/p/abc123");
    expect(readRedirectParam("")).toBeNull();
  });

  it("only resumes app invitation paths after ICP profile setup", () => {
    expect(readIcpInviteProfileReturn("/join/shared-token")).toBe("/join/shared-token");
    expect(readIcpInviteProfileReturn("/join/p/pinv-example?ignored=1")).toBe("/join/p/pinv-example");
    expect(readIcpInviteProfileReturn("/join-club/pinv-example")).toBe("/join-club/pinv-example");
    for (const path of ["//example.invalid/join/token", "/profile", "/join/..", "/join/%2Fexample.invalid", "/join/example\n"]) {
      expect(readIcpInviteProfileReturn(path)).toBeNull();
    }
  });

  it("never throws when storage is blocked", () => {
    vi.stubGlobal("sessionStorage", {
      getItem: () => {
        throw new Error("SecurityError");
      },
      setItem: () => {
        throw new Error("SecurityError");
      },
      removeItem: () => {
        throw new Error("SecurityError");
      },
    });
    expect(safeSessionSet("redirectAfterAuth", "/join/p/abc123")).toBe(false);
    expect(safeSessionGet("redirectAfterAuth")).toBeNull();
  });
});
