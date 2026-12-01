import Activity "privateChatActivity";
import Cipher "privateChatCiphertext";
import Principal "mo:core/Principal";

let sender = Principal.fromText("rrkah-fqaaa-aaaaa-aaaaq-cai");
let reader = Principal.fromText("ryjl3-tyaaa-aaaaa-aaaba-cai");
func row(sequence : Nat64, owner : Principal, id : Text) : Cipher.Receipt {
  { sequence; created_at_ms = sequence * 1000;
    envelope = { ciphertext = "opaque"; header = { conversation = "dm"; revision = 1; epoch = 1;
      sender = owner; sender_device_id = "device"; message_id = id } } }
};
let records = [row(1, sender, "first"), row(2, reader, "own"), row(3, sender, "second")];
// Received encrypted messages are unread without decrypting/opening the DM.
assert Activity.unread(records, reader, 0) == 2;
// A sender's own message is not unread for that sender.
assert Activity.unread([records[0]], sender, 0) == 0;
// Reading one message leaves the later received message unread.
assert Activity.unread(records, reader, 1) == 1;
assert Activity.unread(records, reader, 3) == 0;
// Old acknowledgements cannot move the read frontier backwards.
assert Activity.frontier(records, "first", 3) == ?3;
assert Activity.frontier(records, "second", 0) == ?3;
assert Activity.frontier(records, "missing", 0) == null;
// A deletion-filtered history never restores a deleted unread message.
assert Activity.unread([records[2]], reader, 0) == 1;
// Only a new ciphertext commit alerts; exact receipt retries do not.
assert Activity.newlyCommitted(1, records[0]);
assert not Activity.newlyCommitted(2, records[0]);
// Phone alerts go to the other participant only, never sender/blocked peers.
assert Activity.recipients([sender, reader], sender, func _ = false) == [reader];
assert Activity.recipients([sender, reader], sender, func p = p == reader) == [];