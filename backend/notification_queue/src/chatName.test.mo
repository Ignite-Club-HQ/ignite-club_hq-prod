import ChatName "chatName";
let reference = "pii-display-name:v1:ekzhk-jaaaa-aaac5-aadya-cai:ixboh-zq5lj-example-long-principal-cai";
assert ChatName.stored(reference) == reference;
assert ChatName.stored("Sam\u{1F} Lee") == "Sam Lee";
assert ChatName.stored("pii-display-name:v1:bad\u{1F}text") == "";