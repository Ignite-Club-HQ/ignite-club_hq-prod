// @vitest-environment jsdom
import { describe, expect, it, beforeEach } from "vitest";
import {
  IGNITE_SUPPORT_USER_ID,
  isIgniteSupportPeer,
  isIgniteSupportUser,
  isRememberedSupportPeer,
  rememberSupportPeer,
} from "./systemUser";

const ME = "h5lly-yyaaa-aaac5-aadqq-cai";
const SUPPORT_SIGNER = "e4jpf-qqaaa-aaac5-aaegq-cai";
const OTHER_MEMBER = "fyeax-jqaaa-aaac5-aaeaq-cai";

describe("Ignite Support identity", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it("keeps the legacy system-user UUID working", () => {
    expect(isIgniteSupportUser(IGNITE_SUPPORT_USER_ID)).toBe(true);
    expect(isIgniteSupportPeer(ME, IGNITE_SUPPORT_USER_ID)).toBe(true);
  });

  it("treats the remembered secure-sign-in welcome signer as Ignite Support", () => {
    rememberSupportPeer(ME, SUPPORT_SIGNER);
    expect(isRememberedSupportPeer(ME, SUPPORT_SIGNER)).toBe(true);
    expect(isIgniteSupportPeer(ME, SUPPORT_SIGNER)).toBe(true);
  });

  it("never treats an unrelated peer as Ignite Support", () => {
    rememberSupportPeer(ME, SUPPORT_SIGNER);
    expect(isIgniteSupportPeer(ME, OTHER_MEMBER)).toBe(false);
    expect(isIgniteSupportPeer(ME, null)).toBe(false);
    expect(isIgniteSupportPeer(null, SUPPORT_SIGNER)).toBe(false);
  });

  it("keeps the remembered peer out of another account", () => {
    rememberSupportPeer(ME, SUPPORT_SIGNER);
    expect(isRememberedSupportPeer("another-account", SUPPORT_SIGNER)).toBe(false);
    expect(isIgniteSupportPeer("another-account", SUPPORT_SIGNER)).toBe(false);
  });

  it("stores the peer under the swept ignite_ prefix", () => {
    rememberSupportPeer(ME, SUPPORT_SIGNER);
    expect(Object.keys(localStorage).every((k) => k.startsWith("ignite_"))).toBe(true);
  });
});
