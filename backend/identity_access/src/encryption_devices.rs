//! DEV-only account encryption trust registry. Stores public verification
//! keys and counters. Device and recovery secrets stay with the account owner.
use super::*;
use ed25519_dalek::{Signature, VerifyingKey};

const REGISTRY_MEMORY: u8 = 42;
const PILOT_MEMORY: u8 = 43;
const MAX_DEVICES: usize = 8;
const PROOF_TTL_SECONDS: u64 = 120;

thread_local! {
    static REGISTRIES: RefCell<StableBTreeMap<String, Vec<u8>, Memory>> =
        RefCell::new(StableBTreeMap::init(memory(REGISTRY_MEMORY)));
    static PILOT: RefCell<StableCell<Vec<u8>, Memory>> =
        RefCell::new(StableCell::init(memory(PILOT_MEMORY), encode(&None::<DevicePilot>)));
}

#[derive(Clone, Debug, CandidType, Serialize, Deserialize, PartialEq, Eq)]
struct DevicePilot {
    club: String,
    authority: Principal,
    active: bool,
    revision: u64,
}

#[derive(Clone, Debug, CandidType, Serialize, Deserialize, PartialEq, Eq)]
struct EncryptionDevice {
    public_key: Vec<u8>,
    enrolled_by: Principal,
    unlock_counter: u64,
}

#[derive(Clone, Debug, Default, CandidType, Serialize, Deserialize, PartialEq, Eq)]
pub(super) struct EncryptionDevices {
    revision: u64,
    key_generation: u64,
    recovery_key: Option<Vec<u8>>,
    devices: Vec<EncryptionDevice>,
}

#[derive(Clone, Debug, CandidType, Deserialize)]
enum DeviceChange {
    Initialize { device: Vec<u8>, recovery_key: Vec<u8> },
    Add { device: Vec<u8> },
    Revoke { device: Vec<u8> },
    Recover { device: Vec<u8>, new_recovery_key: Vec<u8> },
    RotateRecovery { new_recovery_key: Vec<u8> },
}

#[derive(Clone, Debug, CandidType, Deserialize)]
pub(super) struct DeviceChangeProof {
    revision: u64,
    expires_at: u64,
    change: DeviceChange,
    signer: Vec<u8>,
    signature: Vec<u8>,
    device_signature: Option<Vec<u8>>,
}

#[derive(Clone, Debug, CandidType, Deserialize)]
pub(super) struct EncryptionUnlockProof {
    revision: u64,
    generation: u64,
    device: Vec<u8>,
    counter: u64,
    expires_at: u64,
    signature: Vec<u8>,
}

#[derive(Clone, Debug, CandidType, Deserialize)]
pub(super) struct EncryptionUnlockLease {
    account_id: String,
    account_version: u64,
    revision: u64,
    pilot_revision: u64,
    expires_at: u64,
}

#[derive(CandidType)]
pub(super) struct MyEncryptionDevices {
    account_id: String,
    registry: EncryptionDevices,
    pilot_revision: u64,
}

#[derive(Clone, Debug, CandidType, Deserialize, PartialEq, Eq)]
pub(super) struct DmEncryptionRecipient {
    principal: Principal,
    account: String,
    generation: u64,
}

fn on_dev() -> bool {
    fresh_dev_build()
        && ic_cdk::api::canister_self().to_text() == "h5lly-yyaaa-aaac5-aadqq-cai"
}

fn trusted_relay() -> Outcome<Principal> {
    let caller = ic_cdk::api::msg_caller();
    if !on_dev() || caller.to_text() != "ekzhk-jaaaa-aaac5-aadya-cai" {
        return Err("Pinned DEV encryption relay required".into());
    }
    Ok(caller)
}

fn pilot() -> Option<DevicePilot> {
    PILOT.with(|cell| decode(cell.borrow().get()))
}

fn load(account_id: &str) -> EncryptionDevices {
    REGISTRIES.with(|map| map.borrow().get(&account_id.to_string()))
        .map(|bytes| decode(&bytes))
        .unwrap_or_default()
}

fn save(account_id: String, registry: &EncryptionDevices) {
    REGISTRIES.with(|map| map.borrow_mut().insert(account_id, encode(registry)));
}

pub(super) fn clear_erased_account(account_id: &str) {
    if on_dev() {
        REGISTRIES.with(|map| map.borrow_mut().remove(&account_id.to_string()));
    }
}

fn now() -> u64 {
    ic_cdk::api::time() / 1_000_000_000
}

fn eligible_account(subject: Principal) -> Outcome<Account> {
    if principal_eligibility(subject).decision != EligibilityDecision::Eligible {
        return Err("Active account required".into());
    }
    account_for_write(subject)
}

async fn approved_member(subject: Principal) -> Outcome<(Account, DevicePilot)> {
    if !on_dev() { return Err("Encryption device pilot unavailable".into()); }
    let config = pilot().filter(|pilot| pilot.active).ok_or("Encryption device pilot unavailable")?;
    let first = eligible_account(subject)?;
    let response = ic_cdk::call::Call::bounded_wait(config.authority, "read_has_club_membership")
        .change_timeout(5).with_args(&(subject, &config.club)).await
        .map_err(|_| "Encryption club membership unavailable")?;
    let member: bool = response.candid().map_err(|_| "Invalid encryption club membership")?;
    let current = eligible_account(subject)?;
    if first.id != current.id || first.version != current.version || pilot().as_ref() != Some(&config) {
        return Err("Encryption account or pilot changed".into());
    }
    if !member { return Err("Current pilot club membership required".into()); }
    Ok((current, config))
}

#[ic_cdk::update]
fn configure_encryption_device_pilot(club: String, authority: Principal, active: bool) -> Outcome<()> {
    if !on_dev() || ic_cdk::api::msg_caller() != state().governor {
        return Err("DEV encryption pilot governor required".into());
    }
    if club.is_empty() || club.len() > 64 || !matches!(authority.to_text().as_str(),
        "him2v-zqaaa-aaac5-aadta-cai" | "ed2mw-7iaaa-aaac5-aadzq-cai") {
        return Err("Exact DEV club and authority required".into());
    }
    let previous = pilot();
    if let Some(existing) = &previous {
        if existing.authority != authority || existing.club != club {
            return Err("The encryption device pilot's club is already pinned".into());
        }
        if existing.active == active { return Ok(()); }
    }
    let revision = next(previous.map_or(0, |value| value.revision))?;
    PILOT.with(|cell| cell.borrow_mut().set(encode(&Some(DevicePilot { club, authority, active, revision }))));
    Ok(())
}

#[ic_cdk::update]
async fn read_my_encryption_devices() -> Outcome<MyEncryptionDevices> {
    let (account, config) = approved_member(ic_cdk::api::msg_caller()).await?;
    Ok(MyEncryptionDevices { registry: load(&account.id), pilot_revision: config.revision, account_id: account.id })
}

// Only the two exact DEV messaging authorities may resolve their DM roster.
// This gives a writer a public encryption identity even for an offline peer
// who's yet to enroll. No private device information or key is returned.
#[ic_cdk::update]
async fn read_dev_dm_encryption_recipients(first: Principal, second: Principal) -> Outcome<Option<Vec<DmEncryptionRecipient>>> {
    if !on_dev() || !matches!(ic_cdk::api::msg_caller().to_text().as_str(),
        "gzgek-byaaa-aaac5-aadwq-cai" | "f4s7b-4qaaa-aaac5-aad5a-cai") || first == second {
        return Err("Pinned DEV DM authority and two distinct participants required".into());
    }
    let (a, config) = match approved_member(first).await {
        Err(error) if error == "Current pilot club membership required" || error == "Encryption device pilot unavailable" => return Ok(None),
        result => result?,
    };
    let (b, second_config) = match approved_member(second).await {
        Err(error) if error == "Current pilot club membership required" => return Ok(None),
        result => result?,
    };
    let current = eligible_account(first)?;
    if a.id == b.id || current.id != a.id || current.version != a.version || config != second_config {
        return Err("DM encryption audience changed".into());
    }
    Ok(Some(vec![
        DmEncryptionRecipient { principal: first, generation: load(&a.id).key_generation.max(1), account: a.id },
        DmEncryptionRecipient { principal: second, generation: load(&b.id).key_generation.max(1), account: b.id },
    ]))
}

fn next(value: u64) -> Outcome<u64> {
    value.checked_add(1).ok_or_else(|| "Encryption device counter exhausted".into())
}

fn valid_expiry(expires_at: u64, now: u64) -> bool {
    expires_at > now && expires_at <= now.saturating_add(PROOF_TTL_SECONDS)
}

fn key(bytes: &[u8]) -> Outcome<VerifyingKey> {
    let key = VerifyingKey::from_bytes(bytes.try_into().map_err(|_| "Invalid device public key")?)
        .map_err(|_| "Invalid device public key")?;
    if key.is_weak() { return Err("Invalid device public key".into()); }
    Ok(key)
}

fn verifies(public_key: &[u8], bytes: &[u8], signature: &[u8]) -> Outcome<()> {
    let signature = Signature::from_slice(signature).map_err(|_| "Invalid encryption device proof")?;
    key(public_key)?.verify_strict(bytes, &signature).map_err(|_| "Invalid encryption device proof".into())
}

// Sign a versioned transcript with fixed-width lengths and counters. Candid
// encoders may choose different valid type tables for the same argument.
fn transcript(fields: &[&[u8]]) -> Vec<u8> {
    let mut bytes = Vec::new();
    for field in fields {
        bytes.extend_from_slice(&(field.len() as u16).to_be_bytes());
        bytes.extend_from_slice(field);
    }
    bytes
}

struct ProofScope<'a> {
    authority: Principal,
    subject: Principal,
    account_id: &'a str,
    pilot_revision: u64,
}

fn change_message(scope: &ProofScope<'_>, proof: &DeviceChangeProof) -> Vec<u8> {
    let action = match &proof.change {
        DeviceChange::Initialize { device, recovery_key } => transcript(&[b"initialize", device, recovery_key]),
        DeviceChange::Add { device } => transcript(&[b"add", device]),
        DeviceChange::Revoke { device } => transcript(&[b"revoke", device]),
        DeviceChange::Recover { device, new_recovery_key } => transcript(&[b"recover", device, new_recovery_key]),
        DeviceChange::RotateRecovery { new_recovery_key } => transcript(&[b"rotate-recovery", new_recovery_key]),
    };
    transcript(&[b"ignite-dev-encryption-device-change-v1", scope.authority.as_slice(), scope.subject.as_slice(),
        scope.account_id.as_bytes(), &scope.pilot_revision.to_be_bytes(), &proof.revision.to_be_bytes(),
        &proof.expires_at.to_be_bytes(), &action, &proof.signer])
}

fn new_device(public_key: &[u8], enrolled_by: Principal) -> EncryptionDevice {
    EncryptionDevice { public_key: public_key.to_vec(), enrolled_by, unlock_counter: 0 }
}

fn apply_change(
    mut registry: EncryptionDevices, scope: &ProofScope<'_>,
    now: u64, proof: &DeviceChangeProof, active: impl Fn(Principal) -> bool,
) -> Outcome<EncryptionDevices> {
    if proof.revision != registry.revision || !valid_expiry(proof.expires_at, now) { return Err("Expired device change or registry changed".into()); }
    let valid_keys = match &proof.change {
        DeviceChange::Initialize { device, recovery_key } => device.len() == 32 && recovery_key.len() == 32,
        DeviceChange::Add { device } | DeviceChange::Revoke { device } => device.len() == 32,
        DeviceChange::Recover { device, new_recovery_key } => device.len() == 32 && new_recovery_key.len() == 32,
        DeviceChange::RotateRecovery { new_recovery_key } => new_recovery_key.len() == 32,
    };
    if !valid_keys || proof.signer.len() != 32 || proof.signature.len() != 64 || proof.device_signature.as_ref().is_some_and(|signature| signature.len() != 64) {
        return Err("Invalid encryption device proof".into());
    }
    let message = change_message(scope, proof);
    verifies(&proof.signer, &message, &proof.signature)?;
    let active_signer = registry.devices.iter().any(|device| device.public_key == proof.signer && active(device.enrolled_by));
    let recovery_signer = registry.recovery_key.as_ref() == Some(&proof.signer);
    let validate_device = |public_key: &[u8]| -> Outcome<()> {
        if registry.recovery_key.as_deref() == Some(public_key) || registry.devices.iter().any(|device| device.public_key == public_key) {
            return Err("A distinct new encryption device is required".into());
        }
        verifies(public_key, &message,
            proof.device_signature.as_deref().ok_or("New device proof required")?)
    };
    let validate_recovery = |recovery: &[u8], device: &[u8]| -> Outcome<()> {
        key(recovery)?;
        if recovery == device || registry.recovery_key.as_deref() == Some(recovery) || registry.devices.iter().any(|known| known.public_key == recovery) {
            return Err("A fresh separate recovery key is required".into());
        }
        Ok(())
    };
    match &proof.change {
        DeviceChange::Initialize { device, recovery_key } if registry.revision == 0 && *device == proof.signer => {
            validate_recovery(recovery_key, device)?;
            registry.devices.push(new_device(device, scope.subject));
            registry.recovery_key = Some(recovery_key.clone());
            registry.key_generation = 1;
        }
        DeviceChange::Add { device } if active_signer && registry.devices.len() < MAX_DEVICES => {
            validate_device(device)?;
            registry.devices.push(new_device(device, scope.subject));
        }
        DeviceChange::Revoke { device } if active_signer => {
            if !registry.devices.iter().any(|known| known.public_key == *device) {
                return Err("Unknown encryption device".into());
            }
            registry.devices.retain(|known| known.public_key != *device);
            registry.key_generation = next(registry.key_generation)?;
        }
        DeviceChange::Recover { device, new_recovery_key } if recovery_signer => {
            validate_device(device)?;
            validate_recovery(new_recovery_key, device)?;
            registry.devices = vec![new_device(device, scope.subject)];
            registry.recovery_key = Some(new_recovery_key.clone());
            registry.key_generation = next(registry.key_generation)?;
        }
        DeviceChange::RotateRecovery { new_recovery_key } if active_signer => {
            validate_recovery(new_recovery_key, &proof.signer)?;
            registry.recovery_key = Some(new_recovery_key.clone());
            registry.key_generation = next(registry.key_generation)?;
        }
        _ => return Err("Trusted encryption device or recovery proof required".into()),
    }
    registry.revision = next(registry.revision)?;
    Ok(registry)
}

#[ic_cdk::update]
async fn change_my_encryption_devices(proof: DeviceChangeProof) -> Outcome<EncryptionDevices> {
    let subject = ic_cdk::api::msg_caller();
    let (account, config) = approved_member(subject).await?;
    let active = |principal| eligible_account(principal).is_ok_and(|member| member.id == account.id);
    let scope = ProofScope { authority: ic_cdk::api::canister_self(), subject, account_id: &account.id, pilot_revision: config.revision };
    let registry = apply_change(load(&account.id), &scope, now(), &proof, active)?;
    save(account.id, &registry);
    Ok(registry)
}

fn unlock_message(scope: &ProofScope<'_>, relay: Principal,
    transport: &[u8], proof: &EncryptionUnlockProof) -> Vec<u8> {
    transcript(&[b"ignite-dev-encryption-unlock-v1", scope.authority.as_slice(), relay.as_slice(), scope.subject.as_slice(),
        scope.account_id.as_bytes(), &scope.pilot_revision.to_be_bytes(), &proof.revision.to_be_bytes(), &proof.generation.to_be_bytes(), &proof.device,
        &proof.counter.to_be_bytes(), &proof.expires_at.to_be_bytes(), transport])
}

#[ic_cdk::update]
async fn consume_encryption_unlock(subject: Principal, transport: Vec<u8>, proof: EncryptionUnlockProof) -> Outcome<EncryptionUnlockLease> {
    let relay = trusted_relay()?;
    if transport.len() != 48 || proof.device.len() != 32 || proof.signature.len() != 64 {
        return Err("Invalid encryption unlock proof".into());
    }
    let (account, config) = approved_member(subject).await?;
    let mut registry = load(&account.id);
    if registry.revision != proof.revision || proof.generation == 0 || proof.generation > registry.key_generation || !valid_expiry(proof.expires_at, now()) {
        return Err("Expired unlock or encryption registry changed".into());
    }
    let device = registry.devices.iter_mut().find(|device| device.public_key == proof.device && device.enrolled_by == subject)
        .ok_or("Trusted device required for this sign-in")?;
    if proof.counter <= device.unlock_counter { return Err("Encryption unlock proof already used".into()); }
    let scope = ProofScope { authority: ic_cdk::api::canister_self(), subject, account_id: &account.id, pilot_revision: config.revision };
    verifies(&device.public_key, &unlock_message(&scope, relay, &transport, &proof), &proof.signature)?;
    device.unlock_counter = proof.counter;
    save(account.id.clone(), &registry);
    Ok(EncryptionUnlockLease {
        account_id: account.id, account_version: account.version,
        revision: proof.revision, pilot_revision: config.revision, expires_at: proof.expires_at,
    })
}

#[ic_cdk::update]
async fn confirm_encryption_unlock(subject: Principal, lease: EncryptionUnlockLease) -> Outcome<()> {
    trusted_relay()?;
    let (account, config) = approved_member(subject).await?;
    if account.id != lease.account_id || account.version != lease.account_version || config.revision != lease.pilot_revision
        || load(&account.id).revision != lease.revision || now() >= lease.expires_at {
        return Err("Encryption unlock authorization changed".into());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use ed25519_dalek::{Signer, SigningKey};

    fn scope() -> ProofScope<'static> {
        ProofScope { authority: Principal::from_slice(&[8]), subject: Principal::from_slice(&[9]), account_id: "pilot-account", pilot_revision: 1 }
    }

    fn signed_change(scope: &ProofScope<'_>, revision: u64, change: DeviceChange, signer: &SigningKey, device: Option<&SigningKey>) -> DeviceChangeProof {
        let mut proof = DeviceChangeProof {
            revision, expires_at: 120, change, signer: public(signer), signature: vec![], device_signature: None,
        };
        let message = change_message(scope, &proof);
        proof.signature = signer.sign(&message).to_bytes().to_vec();
        proof.device_signature = device.map(|key| key.sign(&message).to_bytes().to_vec());
        proof
    }

    fn public(signer: &SigningKey) -> Vec<u8> { signer.verifying_key().to_bytes().to_vec() }

    #[test]
    fn additions_and_recovery_require_current_proof_and_replace_old_authority() {
        let scope = scope();
        let first = SigningKey::from_bytes(&[5; 32]);
        let second = SigningKey::from_bytes(&[6; 32]);
        let recovery = SigningKey::from_bytes(&[7; 32]);
        let next_recovery = SigningKey::from_bytes(&[8; 32]);
        let replacement = SigningKey::from_bytes(&[9; 32]);
        let initialize = signed_change(&scope, 0, DeviceChange::Initialize { device: public(&first), recovery_key: public(&recovery) }, &first, None);
        let initialized = apply_change(EncryptionDevices::default(), &scope, 10, &initialize, |_| true).unwrap();
        assert_eq!(initialized.key_generation, 1);
        assert!(apply_change(initialized.clone(), &scope, 10, &initialize, |_| true).is_err());

        let add = DeviceChange::Add { device: public(&second) };
        let untrusted = signed_change(&scope, 1, add.clone(), &second, Some(&second));
        assert!(apply_change(initialized.clone(), &scope, 10, &untrusted, |_| true).is_err());
        let missing = signed_change(&scope, 1, add.clone(), &first, None);
        assert!(apply_change(initialized.clone(), &scope, 10, &missing, |_| true).is_err());
        let approved = signed_change(&scope, 1, add, &first, Some(&second));
        assert!(apply_change(initialized.clone(), &scope, 10, &approved, |_| false).is_err());
        let two_devices = apply_change(initialized, &scope, 10, &approved, |_| true).unwrap();
        assert_eq!(two_devices.devices.len(), 2);
        assert_eq!(two_devices.key_generation, 1);

        let revoke = signed_change(&scope, 2, DeviceChange::Revoke { device: public(&first) }, &second, None);
        let rotated = apply_change(two_devices, &scope, 10, &revoke, |_| true).unwrap();
        assert_eq!(rotated.devices[0].public_key, public(&second));
        assert_eq!(rotated.key_generation, 2);
        let recover = DeviceChange::Recover { device: public(&replacement), new_recovery_key: public(&next_recovery) };
        let proof = signed_change(&scope, 3, recover, &recovery, Some(&replacement));
        let recovered = apply_change(rotated, &scope, 10, &proof, |_| true).unwrap();
        assert_eq!(recovered.devices[0].public_key, public(&replacement));
        assert_eq!(recovered.key_generation, 3);
        let replay = signed_change(&scope, 4, DeviceChange::Recover { device: public(&first), new_recovery_key: public(&second) }, &recovery, Some(&first));
        assert!(apply_change(recovered, &scope, 10, &replay, |_| true).is_err());
    }

    #[test]
    fn unlock_signature_binds_authorities_account_generation_and_transport() {
        let mut scope = scope();
        let relay = Principal::from_slice(&[1]);
        let fixture = EncryptionUnlockProof { revision: 1, generation: 1, device: (0..32).collect(), counter: 1, expires_at: 120, signature: vec![] };
        let hash: String = Sha256::digest(unlock_message(&scope, relay, &[4; 48], &fixture)).iter().map(|byte| format!("{byte:02x}")).collect();
        assert_eq!(hash, "2c4bd6634cce3b68205c171e630dd1a8bb402565c42c8662299e0bd8b988ed40");
        let signer = SigningKey::from_bytes(&[22; 32]);
        let mut proof = EncryptionUnlockProof { revision: 1, generation: 1, device: public(&signer), counter: 1, expires_at: 120, signature: vec![] };
        let transport = [4; 48];
        proof.signature = signer.sign(&unlock_message(&scope, relay, &transport, &proof)).to_bytes().to_vec();
        assert!(verifies(&proof.device, &unlock_message(&scope, relay, &transport, &proof), &proof.signature).is_ok());
        assert!(verifies(&proof.device, &unlock_message(&scope, relay, &[5; 48], &proof), &proof.signature).is_err());
        assert!(verifies(&proof.device, &unlock_message(&scope, Principal::from_slice(&[2]), &transport, &proof), &proof.signature).is_err());
        scope.account_id = "different-account";
        assert!(verifies(&proof.device, &unlock_message(&scope, relay, &transport, &proof), &proof.signature).is_err());
        scope.account_id = "pilot-account";
        proof.generation += 1;
        assert!(verifies(&proof.device, &unlock_message(&scope, relay, &transport, &proof), &proof.signature).is_err());
    }
}
