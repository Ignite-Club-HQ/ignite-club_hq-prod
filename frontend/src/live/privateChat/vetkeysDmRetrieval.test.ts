import { Principal } from "@icp-sdk/core/principal";
import { expect, it, vi } from "vitest";
import { retrieveDmKeyMaterial } from "./vetkeysDmRetrieval";

it("requests a cold DM key while the verification key is still in flight", async () => {
  let rejectVerification!: (error: Error) => void;
  const verification = new Promise<never>((_resolve, reject) => { rejectVerification = reject; });
  const derive = vi.fn(async () => ({ Err: "fixture" } as const));
  const result = retrieveDmKeyMaterial({
    get_dm_vetkey_public_key: vi.fn(),
    get_dm_vetkey: derive,
  }, () => verification, Principal.anonymous(), "dm");
  const rejected = expect(result).rejects.toThrow("DM key retrieval rejected");
  try {
    expect(derive).toHaveBeenCalledOnce();
    await rejected;
  } finally {
    rejectVerification(new Error("Test verifier unavailable"));
  }
});
