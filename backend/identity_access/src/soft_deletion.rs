//! Recoverable administrator soft deletion. Additive marker in memory 41:
//! the account, profile, roles, families, encrypted-name references and all
//! shared club content stay intact; the account is held `Suspended` so every
//! existing suspension guard (self-service writes, member admission, directory
//! lookup) refuses it. Restore returns the exact prior status. Permanent
//! deletion stays the separate existing erasure/bound-deletion protocol.
use super::*;

const MEM_SOFT_DELETIONS: u8 = 41;
thread_local! {
    static SOFT_DELETIONS: RefCell<StableBTreeMap<String, Vec<u8>, Memory>> =
        RefCell::new(StableBTreeMap::init(memory(MEM_SOFT_DELETIONS)));
}

#[derive(Clone, Debug, CandidType, Serialize, Deserialize, PartialEq, Eq)]
pub struct SoftDeletion {
    pub deleted_at_ns: u64,
    pub deleted_by: Principal,
    pub previous_status: AccountStatus,
}

pub fn marker(account_id: &str) -> Option<SoftDeletion> {
    SOFT_DELETIONS.with(|m| m.borrow().get(&account_id.to_string())).map(|b| decode(&b))
}
pub fn clear(account_id: &str) { SOFT_DELETIONS.with(|m| m.borrow_mut().remove(&account_id.to_string())); }

/// Governor, configured service authorities and canister (non-human) principals
/// are infrastructure and can never be soft- or permanently deleted by an admin.
pub fn protected_identity(core: &CoreState, account: &Account) -> Option<&'static str> {
    let authorities = service_authorities();
    if account.principals.contains(&core.governor) { return Some("Governor account cannot be deleted"); }
    if account.principals.iter().any(|p| authorities.contains(p)) { return Some("Infrastructure service account cannot be deleted"); }
    // Canister IDs are opaque principals (trailing 0x01); people sign in with
    // self-authenticating keys. Never treat a canister as a deletable member.
    if account.principals.iter().any(|p| p.as_slice().last() == Some(&0x01)) { return Some("Infrastructure service account cannot be deleted"); }
    None
}

fn preconditions(core: &CoreState, caller: Principal, account: &Account) -> Outcome<()> {
    if let Some(reason) = protected_identity(core, account) { return Err(reason.into()); }
    if account_is_erased(&account.id) { return Err("Account already permanently deleted".into()); }
    if account.principals.contains(&caller) { return Err("You cannot delete your own administrator account".into()); }
    if removal_intent(&account.id).is_some() { return Err("Account removal already in progress".into()); }
    if DELETION_TICKETS.with(|m| m.borrow().contains_key(&account.id)) { return Err("Deletion reservation pending".into()); }
    if link_lifecycle().pending.iter().any(|job| job.account_id == account.id) { return Err("Unlink recovery pending".into()); }
    if private_name_coordination::pending(&account.id) { return Err("Private-name suspension recovery pending".into()); }
    Ok(())
}

pub fn soft_delete(core: &CoreState, caller: Principal, account_id: &str, now: u64) -> Outcome<SoftDeletion> {
    admin_accounts::authorize(core, caller)?;
    let mut account = get_account(account_id).ok_or("Unknown account")?;
    preconditions(core, caller, &account)?;
    if marker(account_id).is_some() { return Err("Account already deleted".into()); }
    let record = SoftDeletion { deleted_at_ns: now, deleted_by: caller, previous_status: account.status };
    SOFT_DELETIONS.with(|m| m.borrow_mut().insert(account_id.to_string(), encode(&record)));
    account.status = AccountStatus::Suspended;
    put_account(&account);
    Ok(record)
}

pub fn restore(core: &CoreState, caller: Principal, account_id: &str) -> Outcome<Account> {
    admin_accounts::authorize(core, caller)?;
    let record = marker(account_id).ok_or("Account is not deleted")?;
    if account_is_erased(account_id) { clear(account_id); return Err("Account was permanently deleted and cannot be restored".into()); }
    let mut account = get_account(account_id).ok_or("Unknown account")?;
    if DELETION_TICKETS.with(|m| m.borrow().contains_key(&account_id.to_string())) { return Err("Permanent deletion in progress; cancel it first".into()); }
    if removal_intent(account_id).is_some() { return Err("Account removal already in progress".into()); }
    if link_lifecycle().pending.iter().any(|job| job.account_id == account_id) { return Err("Unlink recovery pending".into()); }
    if private_name_coordination::pending(account_id) { return Err("Private-name suspension recovery pending".into()); }
    account.status = record.previous_status;
    put_account(&account);
    clear(account_id);
    Ok(account)
}

/// Administrator permanent deletion must follow a recoverable soft deletion.
/// Self-erasure and governor-operated erasure keep their existing paths.
pub fn require_for_admin_erasure(core: &CoreState, caller: Principal, account: &Account) -> Outcome<()> {
    if caller == core.governor || account.principals.contains(&caller) { return Ok(()); }
    if let Some(reason) = protected_identity(core, account) { return Err(reason.into()); }
    if marker(&account.id).is_none() { return Err("Soft delete the account before permanent deletion".into()); }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    fn core(governor: Principal) -> CoreState {
        CoreState { schema: SCHEMA, governor, roles: vec![], families: vec![], exclusions: vec![], challenges: vec![], external_bindings: vec![], privacy_consents: vec![], terms_acceptances: vec![], verifiers: vec![], attestation_secret: vec![], next_challenge: 0, dev_separate_principals: vec![] }
    }
    fn admin_core(tag: &[u8]) -> (CoreState, Principal, Principal) {
        let governor = Principal::self_authenticating([tag, b"-gov"].concat());
        let admin = Principal::self_authenticating([tag, b"-admin"].concat());
        let admin_id = ensure_account(admin).unwrap();
        let mut c = core(governor);
        c.roles.push(RoleGrant { account_id: admin_id, role: "app_admin".into(), site_id: None, club: None, team: None });
        (c, governor, admin)
    }
    #[test]
    fn soft_delete_suspends_preserves_records_and_restores_prior_status() {
        let (c, _, admin) = admin_core(b"sd-roundtrip");
        let member = Principal::self_authenticating(b"sd-roundtrip-member");
        let id = ensure_account(member).unwrap();
        let before = get_account(&id).unwrap();
        let rec = soft_delete(&c, admin, &id, 42).unwrap();
        assert_eq!(rec.previous_status, AccountStatus::Active);
        let held = get_account(&id).unwrap();
        assert_eq!(held.status, AccountStatus::Suspended);
        assert_eq!(held.principals, before.principals);
        assert!(account_for_write(member).is_err());
        assert_eq!(soft_delete(&c, admin, &id, 43), Err("Account already deleted".into()));
        let restored = restore(&c, admin, &id).unwrap();
        assert_eq!(restored.status, AccountStatus::Active);
        assert!(marker(&id).is_none());
        assert!(account_for_write(member).is_ok());
        assert_eq!(restore(&c, admin, &id), Err("Account is not deleted".into()));
    }
    #[test]
    fn restore_keeps_a_previously_suspended_account_suspended() {
        let (c, _, admin) = admin_core(b"sd-suspended");
        let id = ensure_account(Principal::self_authenticating(b"sd-suspended-member")).unwrap();
        let mut a = get_account(&id).unwrap(); a.status = AccountStatus::Suspended; put_account(&a);
        soft_delete(&c, admin, &id, 1).unwrap();
        assert_eq!(restore(&c, admin, &id).unwrap().status, AccountStatus::Suspended);
    }
    #[test]
    fn governor_infrastructure_self_and_non_admin_are_refused() {
        let (c, governor, admin) = admin_core(b"sd-protect");
        let gov_id = ensure_account(governor).unwrap();
        assert_eq!(soft_delete(&c, admin, &gov_id, 1), Err("Governor account cannot be deleted".into()));
        let canister = Principal::from_slice(&[0, 0, 0, 0, 0, 0, 0, 9, 1, 1]);
        let infra = ensure_account(canister).unwrap();
        assert_eq!(soft_delete(&c, admin, &infra, 1), Err("Infrastructure service account cannot be deleted".into()));
        let own = account_for(admin).unwrap().id;
        assert_eq!(soft_delete(&c, admin, &own, 1), Err("You cannot delete your own administrator account".into()));
        let member = ensure_account(Principal::self_authenticating(b"sd-protect-member")).unwrap();
        let outsider = Principal::self_authenticating(b"sd-protect-outsider"); ensure_account(outsider).unwrap();
        assert!(soft_delete(&c, outsider, &member, 1).is_err());
        assert!(restore(&c, outsider, &member).is_err());
        assert!(marker(&member).is_none());
    }
    #[test]
    fn admin_permanent_deletion_requires_prior_soft_deletion() {
        let (c, governor, admin) = admin_core(b"sd-erase");
        let member = Principal::self_authenticating(b"sd-erase-member");
        let id = ensure_account(member).unwrap();
        let account = get_account(&id).unwrap();
        assert_eq!(require_for_admin_erasure(&c, admin, &account), Err("Soft delete the account before permanent deletion".into()));
        assert!(require_for_admin_erasure(&c, member, &account).is_ok());
        assert!(require_for_admin_erasure(&c, governor, &account).is_ok());
        soft_delete(&c, admin, &id, 5).unwrap();
        assert!(require_for_admin_erasure(&c, admin, &get_account(&id).unwrap()).is_ok());
    }
    #[test]
    fn soft_delete_restore_preserve_encrypted_profile_roles_family_and_other_accounts() {
        let (mut c, _, admin) = admin_core(b"sd-content");
        let member = Principal::self_authenticating(b"sd-content-member");
        let id = ensure_account(member).unwrap();
        let other = Principal::self_authenticating(b"sd-content-other");
        let other_id = ensure_account(other).unwrap();
        let other_before = get_account(&other_id).unwrap();
        let profile = Profile { account_id: id.clone(), display_name: "pii-display-name:original-encrypted-reference".into(), avatar_ref: Some("encrypted-original-photo".into()), updated_at_ns: 17, theme_preference: None, club_switcher_hint_seen_at: None };
        put_profile_entry(&profile);
        c.roles.push(RoleGrant { account_id: id.clone(), role: "club_admin".into(), site_id: None, club: Some("shared-club".into()), team: None });
        c.families.push(FamilyLink { account_id: id.clone(), child_id: "retained-child".into() });
        let core_before = encode(&c);
        soft_delete(&c, admin, &id, 99).unwrap();
        assert_eq!(get_profile_entry(&id), Some(profile.clone()));
        assert_eq!(encode(&c), core_before);
        assert_eq!(get_account(&other_id), Some(other_before.clone()));
        assert_eq!(account_for(other).unwrap().id, other_id);
        assert!(!account_is_erased(&id));
        restore(&c, admin, &id).unwrap();
        assert_eq!(get_profile_entry(&id), Some(profile));
        assert_eq!(encode(&c), core_before);
        assert_eq!(get_account(&other_id), Some(other_before));
    }
    #[test]
    fn permanent_deletion_ticket_blocks_restore_without_losing_recoverable_marker() {
        let (c, _, admin) = admin_core(b"sd-held");
        let id = ensure_account(Principal::self_authenticating(b"sd-held-member")).unwrap();
        let record = soft_delete(&c, admin, &id, 123).unwrap();
        DELETION_TICKETS.with(|m| m.borrow_mut().insert(id.clone(), vec![0]));
        assert_eq!(restore(&c, admin, &id), Err("Permanent deletion in progress; cancel it first".into()));
        assert_eq!(marker(&id), Some(record));
        assert_eq!(get_account(&id).unwrap().status, AccountStatus::Suspended);
        DELETION_TICKETS.with(|m| m.borrow_mut().remove(&id));
        assert_eq!(restore(&c, admin, &id).unwrap().status, AccountStatus::Active);
    }
    #[test]
    fn admission_only_mode_keeps_global_erasure_closed_after_soft_deletion() {
        let (c, _, admin) = admin_core(b"sd-admission");
        let id = ensure_account(Principal::self_authenticating(b"sd-admission-member")).unwrap();
        GROUP2_ADMISSION.with(|m| m.borrow_mut().set(encode(&admission::Config { member_access: true, ..Default::default() })));
        soft_delete(&c, admin, &id, 7).unwrap();
        assert_eq!(deferred_account_operations_clear(), Err("Global account erasure and recovery are deferred".into()));
        assert!(!bound_deletion_released());
        assert_eq!(get_account(&id).unwrap().status, AccountStatus::Suspended);
        assert!(marker(&id).is_some());
        assert_eq!(restore(&c, admin, &id).unwrap().status, AccountStatus::Active);
    }
    #[test]
    fn admin_names_survive_suspension_soft_delete_and_restore_but_not_erasure() {
        let (c, _, admin) = admin_core(b"sd-admin-names");
        let member = Principal::self_authenticating(b"sd-admin-names-member");
        let id = ensure_account(member).unwrap();
        let profile = Profile { account_id: id.clone(), display_name: "pii-display-name:v1:original:member".into(), avatar_ref: None, updated_at_ns: 1, theme_preference: None, club_switcher_hint_seen_at: None };
        put_profile_entry(&profile);
        let before = admin_name_subject(member).unwrap();
        soft_delete(&c, admin, &id, 10).unwrap();
        assert!(membership_lookup_viewer(member).is_err());
        assert_eq!(admin_name_subject(member).unwrap(), before);
        assert_eq!(get_profile_entry(&id), Some(profile.clone()));
        restore(&c, admin, &id).unwrap();
        assert_eq!(admin_name_subject(member).unwrap(), before);
        let erased = get_account(&id).unwrap();
        erase_account_core(&mut c.clone(), &erased).unwrap();
        assert!(admin_name_subject(member).is_err());
    }
    #[test]
    fn pending_unlink_blocks_restore_and_retains_marker_until_completion() {
        let (c, _, admin) = admin_core(b"sd-unlink");
        let member = Principal::self_authenticating(b"sd-unlink-member");
        let id = ensure_account(member).unwrap();
        let record = soft_delete(&c, admin, &id, 456).unwrap();
        let prior = link_lifecycle();
        let mut held = prior.clone();
        held.pending.push(UnlinkIntent { account_id: id.clone(), principal: member, version: 1, acknowledged: vec![], authorities: vec![] });
        store_link_lifecycle(&held);
        assert_eq!(restore(&c, admin, &id), Err("Unlink recovery pending".into()));
        assert_eq!(marker(&id), Some(record));
        assert_eq!(get_account(&id).unwrap().status, AccountStatus::Suspended);
        store_link_lifecycle(&prior);
        assert_eq!(restore(&c, admin, &id).unwrap().status, AccountStatus::Active);
    }
}
