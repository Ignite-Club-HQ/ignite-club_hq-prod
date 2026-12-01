import Blob "mo:core/Blob";
import Error "mo:core/Error";
import Map "mo:core/Map";
import Nat64 "mo:core/Nat64";
import Principal "mo:core/Principal";
import Runtime "mo:core/Runtime";
import Devices "privateChatDevices";

mixin (registry : Devices.Registry, confirmations : Map.Map<Principal, Devices.Challenge>, authority : Principal,
  allowedTarget : () -> Bool, allowedCaller : Principal -> Bool, authorize : Principal -> async (), nowMs : () -> Nat64,
  enter : Principal -> Bool, leave : Principal -> ()) {
  func requireDevicePilot(caller : Principal) {
    if (caller.isAnonymous()) Runtime.trap("Authenticated account required");
    if (not allowedTarget() or not allowedCaller(caller)) Runtime.trap("Private chat device enrollment is not enabled for this DEV account");
  };
  public shared ({ caller }) func begin_private_chat_device_enrollment(request : Devices.Request, expected : Nat64)
    : async Devices.Result<{ challenge : Devices.Challenge; signing_bytes : Blob }> {
    requireDevicePilot(caller);
    if (not enter(caller)) throw Error.reject("Account removal fenced or operation capacity reached");
    try {
      await authorize(caller);
      let random : actor { raw_rand : shared () -> async Blob } = actor("aaaaa-aa");
      let nonce = await (with timeout = 10) random.raw_rand();
      await authorize(caller);
      requireDevicePilot(caller);
      switch (Devices.issue(registry, caller, authority, request, nonce, nowMs(), expected)) {
        case (#Err(reason)) #Err(reason);
        case (#Ok(challenge)) #Ok({ challenge; signing_bytes = Devices.signingBytes(challenge) });
      }
    } finally { leave(caller) }
  };
  // Separate owner-confirmed action; ordinary/old clients cannot silently take over.
  // The retained exact challenge binds the nonce, expiry and registry CAS.
  public shared ({ caller }) func begin_private_chat_device_replacement(request : Devices.Request, expected : Nat64)
    : async Devices.Result<{ challenge : Devices.Challenge; signing_bytes : Blob }> {
    requireDevicePilot(caller);
    if (not enter(caller)) throw Error.reject("Account removal fenced or operation capacity reached");
    try {
      await authorize(caller);
      if (request.approving_device_id != null) return #Err("Exact replacement request required");
      let random : actor { raw_rand : shared () -> async Blob } = actor("aaaaa-aa");
      let nonce = await (with timeout = 10) random.raw_rand();
      await authorize(caller); requireDevicePilot(caller);
      switch (Devices.issueConfirmed(registry, caller, authority, request, nonce, nowMs(), expected, true)) {
        case (#Err(reason)) #Err(reason);
        case (#Ok(challenge)) {
          confirmations.add(caller, challenge);
          #Ok({ challenge; signing_bytes = Devices.signingBytes(challenge) })
        };
      }
    } finally { leave(caller) }
  };
  public shared ({ caller }) func complete_private_chat_device_enrollment(challenge : Devices.Challenge,
    signature : Blob, approving_signature : ?Blob) : async Devices.Result<Devices.Device> {
    requireDevicePilot(caller);
    if (not enter(caller)) throw Error.reject("Account removal fenced or operation capacity reached");
    try {
      await authorize(caller);
      requireDevicePilot(caller);
      let replacement = confirmations.get(caller) == ?challenge;
      let result = Devices.enrollConfirmed(registry, caller, authority, challenge, signature, approving_signature, nowMs(), replacement);
      switch result { case (#Ok(_)) { ignore confirmations.remove(caller) }; case (#Err(_)) {} };
      result
    } finally { leave(caller) }
  };
  public shared ({ caller }) func read_private_chat_devices() : async Devices.Result<Devices.Account> {
    requireDevicePilot(caller);
    if (not enter(caller)) throw Error.reject("Account removal fenced or operation capacity reached");
    try {
      await authorize(caller);
      requireDevicePilot(caller);
      #Ok(Devices.account(registry, caller))
    } finally { leave(caller) }
  };
  public shared ({ caller }) func revoke_private_chat_device(device_id : Text, expected : Nat64)
    : async Devices.Result<Devices.Account> {
    requireDevicePilot(caller);
    if (not enter(caller)) throw Error.reject("Account removal fenced or operation capacity reached");
    try {
      await authorize(caller);
      requireDevicePilot(caller);
      Devices.revoke(registry, caller, device_id, expected, nowMs())
    } finally { leave(caller) }
  };
};