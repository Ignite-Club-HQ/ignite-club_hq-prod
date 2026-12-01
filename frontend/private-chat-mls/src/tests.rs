use super::*;

#[test]
fn enrollment_signature_uses_worker_signer_and_rejects_foreign_scope() {
    let d = Device::new(scope(1)).unwrap();
    let hex: String = d.signer.public().iter().map(|b| format!("{b:02x}")).collect();
    let payload = format!("ignite-private-device-enrollment-v1\n{}\n{}\n1\n{}\n{}\n{}\nnone\n{}\n123", d.scope.messaging_canister, d.scope.principal, d.scope.device_id, hex, "00".repeat(32), "01".repeat(32));
    let signature = d.sign_enrollment(payload.as_bytes()).unwrap();
    assert_eq!(signature.len(), 64);
    assert_eq!(signature, d.signer.sign(payload.as_bytes()).unwrap());
    for (from, to) in [(d.scope.principal.as_str(), "aaaaa-aa"), (d.scope.messaging_canister.as_str(), "fyeax-jqaaa-aaac5-aaeaq-cai"), (d.scope.device_id.as_str(), "wrong-device"), (hex.as_str(), "00")] {
        assert!(d.sign_enrollment(payload.replace(from, to).as_bytes()).is_err());
    }
    assert!(d.sign_enrollment(b"unrestricted arbitrary signing request").is_err());
}

fn scope(seed: u8) -> Scope {
    Scope { environment: "opencloud-dev".into(), host: "https://s53an-5aaaa-aaac5-aaaaa-cai.icp.net".into(),
        identity_canister: "h5lly-yyaaa-aaac5-aadqq-cai".into(), messaging_canister: "gzgek-byaaa-aaac5-aadwq-cai".into(),
        principal: Principal::self_authenticating([seed; 32]).to_text(), device_id: format!("device-{seed}"), conversation_id: "dm-worker-test".into(), generation: None }
}
#[test]
fn bootstrap_forks_fresh_conversations_without_replacing_device_signer() {
    let mut base = scope(1); base.conversation_id = "device-bootstrap".into();
    let bootstrap = Device::new(base.clone()).unwrap();
    let snapshot = bootstrap.snapshot().unwrap();
    let mut packages = Vec::new();
    for id in ["dm-first", "dm-second"] {
        let mut d = Device::restore(base.clone(), &snapshot).unwrap();
        let mut destination = base.clone(); destination.conversation_id = id.into();
        d.fork_conversation(destination.clone()).unwrap();
        assert_eq!(d.signer.public(), bootstrap.signer.public());
        packages.push(d.key_package().unwrap());
        assert!(Device::restore(destination.clone(), &d.snapshot().unwrap()).is_ok());
        assert!(Device::restore(base.clone(), &d.snapshot().unwrap()).is_err());
        assert!(d.fork_conversation(destination).is_err());
    }
    assert_ne!(packages[0], packages[1]);
    for change in ["account", "device", "authority"] {
        let mut d = Device::restore(base.clone(), &snapshot).unwrap();
        let mut destination = base.clone(); destination.conversation_id = "dm-other".into();
        match change { "account" => destination.principal = scope(2).principal,
          "device" => destination.device_id = "another-device".into(), _ => destination.messaging_canister = "f4s7b-4qaaa-aaac5-aad5a-cai".into() }
        assert!(d.fork_conversation(destination).is_err());
    }
}
fn member(d: &Device) -> Member { Member { principal: d.scope.principal.clone(), device_id: d.scope.device_id.clone(), signing_key: d.signer.public().into() } }
fn pair() -> (Device, Device, Roster) {
    let mut a = Device::new(scope(1)).unwrap();
    let mut b = Device::new(scope(2)).unwrap();
    let package = b.key_package().unwrap();
    a.create().unwrap();
    let welcome = a.add(&package, &member(&b)).unwrap();
    let roster = Roster { revision: "9007199254740993".into(), members: vec![member(&a), member(&b)] };
    b.join(&welcome, &roster).unwrap();
    (a, b, roster)
}
fn header(d: &Device, roster: &Roster, n: usize) -> Header {
    Header { conversation: String::from_utf8(d.scope.conversation().unwrap()).unwrap(), revision: roster.revision.clone(),
        epoch: d.group.as_ref().unwrap().epoch().as_u64().to_string(), sender_principal: d.scope.principal.clone(),
        sender_device_id: d.scope.device_id.clone(), message_id: format!("msg-{n}") }
}

#[test]
fn real_principal_credentials_roundtrip_100_messages_both_directions() {
    let (mut a, mut b, roster) = pair();
    let text = "Private DEV message ⚽ — exact Unicode".as_bytes();
    for n in 0..100 {
        let (sender, receiver) = if n % 2 == 0 { (&mut a, &mut b) } else { (&mut b, &mut a) };
        let h = header(sender, &roster, n);
        let wire = sender.encrypt(text, &h, &roster).unwrap();
        assert_ne!(wire, text);
        assert!(!wire.windows(text.len()).any(|w| w == text));
        assert_eq!(receiver.decrypt(&wire, &h, &roster).unwrap(), text);
    }
}
#[test]
fn refuses_synthetic_anonymous_management_and_prod_credentials() {
    for value in ["synthetic:alice", "2vxsx-fae", "aaaaa-aa"] {
        let mut s = scope(1); s.principal = value.into(); assert!(Device::new(s).is_err());
    }
    let mut s = scope(1); s.environment = "opencloud-prod".into(); assert!(Device::new(s).is_err());
    let mut s = scope(1); s.identity_canister = "fyeax-jqaaa-aaac5-aaeaq-cai".into(); assert!(Device::new(s).is_err());
    let mut s = scope(1); s.host = "https://icp-api.io".into(); assert!(Device::new(s).is_err());
}
#[test]
fn both_devices_share_group_scope_but_not_snapshot_scope() {
    let (a, b, _) = pair();
    assert_eq!(a.scope.conversation().unwrap(), b.scope.conversation().unwrap());
    assert!(Device::restore(a.scope.clone(), &b.snapshot().unwrap()).is_err());
}
#[test]
fn wrong_group_welcome_and_wrong_key_package_owner_are_refused() {
    let mut a = Device::new(scope(1)).unwrap();
    let b = Device::new(scope(2)).unwrap();
    a.create().unwrap();
    let mut wrong = member(&b); wrong.principal = scope(3).principal;
    assert!(a.add(&b.key_package().unwrap(), &wrong).is_err());
    let welcome = a.add(&b.key_package().unwrap(), &member(&b)).unwrap();
    let roster = Roster { revision: "1".into(), members: vec![member(&a), member(&b)] };
    let mut other = Device::restore(b.scope.clone(), &b.snapshot().unwrap()).unwrap();
    other.scope.conversation_id = "another-dm".into();
    assert!(other.join(&welcome, &roster).is_err());
}
#[test]
fn stale_revision_epoch_or_revoked_device_cannot_send() {
    let (mut a, _b, roster) = pair();
    let h = header(&a, &roster, 1);
    let mut stale = h.clone(); stale.revision = "9007199254740992".into();
    assert!(a.encrypt(b"text", &stale, &roster).is_err());
    let mut stale = h.clone(); stale.epoch = "0".into();
    assert!(a.encrypt(b"text", &stale, &roster).is_err());
    let mut revoked = roster.clone(); revoked.members.remove(0);
    assert!(a.encrypt(b"text", &h, &revoked).is_err());
    let mut key_changed = roster.clone(); key_changed.members[1].signing_key[0] ^= 1;
    assert!(a.encrypt(b"text", &h, &key_changed).is_err());
}
#[test]
fn all_application_metadata_is_authenticated() {
    let (mut a, b, roster) = pair();
    let before = b.snapshot().unwrap();
    let h = header(&a, &roster, 1);
    let wire = a.encrypt(b"private", &h, &roster).unwrap();
    let mut altered = h.clone(); altered.message_id = "other-message".into();
    assert!(Device::restore(b.scope.clone(), &before).unwrap().decrypt(&wire, &altered, &roster).is_err());
    let mut altered = h.clone(); altered.sender_principal = b.scope.principal.clone(); altered.sender_device_id = b.scope.device_id.clone();
    assert!(Device::restore(b.scope.clone(), &before).unwrap().decrypt(&wire, &altered, &roster).is_err());
    assert_eq!(Device::restore(b.scope.clone(), &before).unwrap().decrypt(&wire, &h, &roster).unwrap(), b"private");
}
#[test]
fn tampered_candidate_is_discarded_and_genuine_retry_works() {
    let (mut a, b, roster) = pair();
    let before = b.snapshot().unwrap(); let h = header(&a, &roster, 1);
    let wire = a.encrypt(b"private", &h, &roster).unwrap();
    let mut altered = wire.clone(); let last = altered.len() - 1; altered[last] ^= 1;
    assert!(Device::restore(b.scope.clone(), &before).unwrap().decrypt(&altered, &h, &roster).is_err());
    let mut accepted = Device::restore(b.scope.clone(), &before).unwrap();
    assert_eq!(accepted.decrypt(&wire, &h, &roster).unwrap(), b"private");
    assert!(accepted.decrypt(&wire, &h, &roster).is_err());
}
#[test]
fn snapshots_cannot_cross_account_device_conversation_or_group() {
    let (a, _, _) = pair(); let snapshot = a.snapshot().unwrap();
    assert!(Device::restore(scope(2), &snapshot).is_err());
    let mut s = a.scope.clone(); s.device_id = "other-device".into(); assert!(Device::restore(s, &snapshot).is_err());
    let mut s = a.scope.clone(); s.conversation_id = "other-dm".into(); assert!(Device::restore(s, &snapshot).is_err());
    let mut s = a.scope.clone(); s.messaging_canister = "f4s7b-4qaaa-aaac5-aad5a-cai".into(); assert!(Device::restore(s, &snapshot).is_err());
    assert!(Device::restore(a.scope.clone(), &vec![0; MAX_STATE + 1]).is_err());
}
#[test]
fn plaintext_wire_and_roster_bounds_are_enforced() {
    let (mut a, mut b, roster) = pair(); let h = header(&a, &roster, 1);
    assert!(a.encrypt(&vec![1; 16 * 1024 + 1], &h, &roster).is_err());
    assert!(b.decrypt(&vec![1; MAX_WIRE + 1], &h, &roster).is_err());
    let mut duplicates = roster.clone(); duplicates.members.push(duplicates.members[0].clone()); assert!(duplicates.validate().is_err());
    let mut three = roster.clone(); let c = Device::new(scope(3)).unwrap(); three.members.push(member(&c)); assert!(three.validate().is_err());
}
#[test]
fn lossless_revision_and_closed_schema_validation() {
    assert_eq!(decimal("9007199254740993").unwrap(), 9007199254740993);
    for value in ["01", "-1", "18446744073709551616", "1.0"] { assert!(decimal(value).is_err()); }
    let mut value = serde_json::to_value(scope(1)).unwrap(); value["synthetic"] = true.into();
    assert!(parse::<Scope>(&serde_json::to_vec(&value).unwrap()).is_err());
}#[test]
fn spare_package_from_bootstrap_joins_a_later_conversation_while_offline() {
    // Recipient pre-publishes a spare while signed in, then goes offline.
    let mut base = scope(2); base.conversation_id = "device-bootstrap".into();
    let bootstrap = Device::new(base.clone()).unwrap();
    let spare = bootstrap.key_package().unwrap();
    let saved = bootstrap.snapshot().unwrap();
    // Sender starts a brand-new DM using that spare.
    let mut a = Device::new(scope(1)).unwrap();
    a.create().unwrap();
    let mut b_member = member(&bootstrap); b_member.device_id = base.device_id.clone();
    let welcome = a.add(&spare, &b_member).unwrap();
    // Recipient later restores its bootstrap, forks into the DM and joins.
    let mut b = Device::restore(base.clone(), &saved).unwrap();
    let mut destination = base.clone(); destination.conversation_id = "dm-worker-test".into();
    b.fork_conversation(destination).unwrap();
    let roster = Roster { revision: "1".into(), members: vec![member(&a), member(&b)] };
    b.join(&welcome, &roster).unwrap();
    let h = header(&a, &roster, 1);
    let wire = a.encrypt(b"hello offline", &h, &roster).unwrap();
    assert_eq!(b.decrypt(&wire, &h, &roster).unwrap(), b"hello offline");
}

#[test]
fn six_devices_for_two_humans_use_one_generation_and_all_to_all_messages() {
    for authority in ["gzgek-byaaa-aaac5-aadwq-cai", "f4s7b-4qaaa-aaac5-aad5a-cai"] {
        let mut devices = Vec::new();
        for seed in 1..=6 {
            let mut s = scope(seed); s.messaging_canister = authority.into(); s.generation = Some("2".into());
            s.principal = scope(if seed <= 3 { 1 } else { 2 }).principal;
            devices.push(Device::new(s).unwrap());
        }
        let packages: Vec<_> = devices.iter().skip(1).map(|d| d.key_package().unwrap()).collect();
        let members: Vec<_> = devices.iter().skip(1).map(member).collect();
        devices[0].create().unwrap();
        let welcome = devices[0].add_many(&packages, &members).unwrap();
        assert!(welcome.len() <= 16_384);
        let roster = Roster { revision: "2".into(), members: devices.iter().map(member).collect() };
        for d in devices.iter_mut().skip(1) { d.join(&welcome, &roster).unwrap(); }
        for sender in 0..6 {
            let h = header(&devices[sender], &roster, sender);
            let wire = devices[sender].encrypt(b"bounded desktop ios android", &h, &roster).unwrap();
            for (i, d) in devices.iter_mut().enumerate() {
                if i != sender { assert_eq!(d.decrypt(&wire, &h, &roster).unwrap(), b"bounded desktop ios android"); }
            }
        }
        for d in &devices { assert!(Device::restore(d.scope.clone(), &d.snapshot().unwrap()).is_ok()); }
        assert!(devices[0].add_many(&packages, &members).is_err());
    }
}

#[test]
fn approval_signature_is_owner_authority_and_existing_device_bound() {
    let d = Device::new(scope(1)).unwrap();
    let payload = format!("ignite-private-device-enrollment-v1\n{}\n{}\n3\nnew-phone\n{}\n{}\ndevice:{}\n{}\n123", d.scope.messaging_canister,d.scope.principal,"02".repeat(32),"03".repeat(32),d.scope.device_id,"04".repeat(32));
    assert_eq!(d.sign_approval(payload.as_bytes()).unwrap(),d.signer.sign(payload.as_bytes()).unwrap());
    assert!(d.sign_enrollment(payload.as_bytes()).is_err());
    assert!(d.sign_approval(payload.replace(&d.scope.principal,&scope(2).principal).as_bytes()).is_err());
    assert!(d.sign_approval(payload.replace("device:device-1","device:wrong").as_bytes()).is_err());
    assert!(d.sign_approval(b"arbitrary signing oracle").is_err());
}
