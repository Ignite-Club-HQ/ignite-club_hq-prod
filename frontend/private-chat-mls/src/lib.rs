//! Real-identity DEV worker candidate. Not a release or canister authorization.
use ic_principal::Principal;
use openmls::prelude::*;
use openmls_basic_credential::SignatureKeyPair;
use openmls_rust_crypto::OpenMlsRustCrypto;
use openmls_traits::OpenMlsProvider;
use openmls_traits::signatures::Signer;
use serde::{Deserialize as De, Serialize as Ser};
use tls_codec::{Deserialize, Serialize};
use wasm_bindgen::prelude::*;

const SUITE: Ciphersuite = Ciphersuite::MLS_128_DHKEMX25519_CHACHA20POLY1305_SHA256_Ed25519;
const MAX_WIRE: usize = 64 * 1024;
const MAX_STATE: usize = 4 * 1024 * 1024;
type R<T> = Result<T, String>;
fn error() -> String { "Private chat could not be verified".into() }
fn json<T: Ser>(value: &T) -> R<Vec<u8>> { serde_json::to_vec(value).map_err(|_| error()) }
fn parse<T: serde::de::DeserializeOwned>(bytes: &[u8]) -> R<T> {
    if bytes.len() > MAX_STATE { return Err(error()); }
    serde_json::from_slice(bytes).map_err(|_| error())
}
fn id(value: &str) -> R<()> {
    if value.is_empty() || value.len() > 128 || !value.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'_' || c == b'-') {
        return Err(error());
    }
    Ok(())
}
fn principal(value: &str) -> R<()> {
    let p = Principal::from_text(value).map_err(|_| error())?;
    if p == Principal::anonymous() || p == Principal::management_canister() || p.to_text() != value { return Err(error()); }
    Ok(())
}
fn decimal(value: &str) -> R<u64> {
    let parsed: u64 = value.parse().map_err(|_| error())?;
    if parsed.to_string() != value { return Err(error()); }
    Ok(parsed)
}

#[derive(Clone, Debug, PartialEq, Eq, Ser, De)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Scope {
    environment: String, host: String, identity_canister: String, messaging_canister: String,
    principal: String, device_id: String, conversation_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    generation: Option<String>,
}
impl Scope {
    fn validate(&self) -> R<()> {
        // Each environment is bound to its own identity and messaging canisters; DEV and PROD never mix.
        let released = self.host == "https://s53an-5aaaa-aaac5-aaaaa-cai.icp.net" && match self.environment.as_str() {
            "opencloud-dev" => self.identity_canister == "h5lly-yyaaa-aaac5-aadqq-cai" &&
                ["gzgek-byaaa-aaac5-aadwq-cai", "f4s7b-4qaaa-aaac5-aad5a-cai"].contains(&self.messaging_canister.as_str()),
            "opencloud-prod" => self.identity_canister == "fyeax-jqaaa-aaac5-aaeaq-cai" &&
                ["e4jpf-qqaaa-aaac5-aaegq-cai", "hz5uo-nyaaa-aaac5-aaena-cai"].contains(&self.messaging_canister.as_str()),
            _ => false,
        };
        if !released || self.generation.as_ref().is_some_and(|g| decimal(g).map_or(true, |n| !(2..=32).contains(&n))) { return Err(error()); }
        principal(&self.principal)?; id(&self.device_id)?; id(&self.conversation_id)
    }
    fn conversation(&self) -> R<Vec<u8>> {
        self.validate()?;
        match &self.generation {
            Some(g) => json(&("ignite-private-conversation", 1, &self.environment, &self.host,
                &self.identity_canister, &self.messaging_canister, &self.conversation_id, g)),
            None => json(&("ignite-private-conversation", 1, &self.environment, &self.host,
                &self.identity_canister, &self.messaging_canister, &self.conversation_id)),
        }
    }
    fn credential(&self, owner: &str, device: &str) -> R<Vec<u8>> {
        principal(owner)?; id(device)?;
        json(&("ignite-private-device", 1, &self.environment, &self.host,
            &self.identity_canister, &self.messaging_canister, owner, device))
    }
}
#[derive(Clone, Ser, De)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Member { principal: String, device_id: String, signing_key: Vec<u8> }
#[derive(Clone, Ser, De)]
#[serde(deny_unknown_fields)]
struct Roster { revision: String, members: Vec<Member> }
impl Roster {
    fn validate(&self) -> R<()> {
        decimal(&self.revision)?;
        if self.members.len() < 2 || self.members.len() > 16 { return Err(error()); }
        let mut identities = std::collections::HashSet::new();
        let mut keys = std::collections::HashSet::new();
        let mut owners = std::collections::HashSet::new();
        for m in &self.members {
            principal(&m.principal)?; id(&m.device_id)?;
            if m.signing_key.len() != 32 || !identities.insert((&m.principal, &m.device_id)) || !keys.insert(&m.signing_key) { return Err(error()); }
            owners.insert(&m.principal);
        }
        // Pilot is real two-person DMs only, not club/staff groups.
        if owners.len() != 2 { return Err(error()); }
        Ok(())
    }
}
#[derive(Clone, Ser, De)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Header { conversation: String, revision: String, epoch: String, sender_principal: String, sender_device_id: String, message_id: String }
impl Header {
    fn aad(&self) -> R<Vec<u8>> {
        decimal(&self.revision)?; decimal(&self.epoch)?; principal(&self.sender_principal)?;
        id(&self.sender_device_id)?; id(&self.message_id)?;
        json(&("ignite-private-application", 1, &self.conversation, &self.revision, &self.epoch,
            &self.sender_principal, &self.sender_device_id, &self.message_id))
    }
}
#[derive(Ser, De)]
#[serde(deny_unknown_fields)]
struct Snapshot { version: u8, scope: Scope, signer_public: Vec<u8>, group_id: Option<Vec<u8>>, rows: Vec<(Vec<u8>, Vec<u8>)> }

struct Device { provider: OpenMlsRustCrypto, signer: SignatureKeyPair, scope: Scope, group: Option<MlsGroup> }
impl Device {
    fn sign_enrollment(&self, payload: &[u8]) -> R<Vec<u8>> {
        if payload.len() > 4096 { return Err(error()); }
        let text = std::str::from_utf8(payload).map_err(|_| error())?;
        let lines: Vec<_> = text.split('\n').collect();
        let hex: String = self.signer.public().iter().map(|b| format!("{b:02x}")).collect();
        if lines.len() != 10 || lines[0] != "ignite-private-device-enrollment-v1" ||
            lines[1] != self.scope.messaging_canister || lines[2] != self.scope.principal ||
            lines[4] != self.scope.device_id || lines[5] != hex { return Err(error()); }
        self.signer.sign(payload).map_err(|_| error())
    }
    fn new(scope: Scope) -> R<Self> {
        scope.validate()?;
        let provider = OpenMlsRustCrypto::default();
        let signer = SignatureKeyPair::new(SUITE.signature_algorithm()).map_err(|_| error())?;
        signer.store(provider.storage()).map_err(|_| error())?;
        Ok(Self { provider, signer, scope, group: None })
    }
    fn sign_approval(&self, payload: &[u8]) -> R<Vec<u8>> {
        if payload.len() > 4096 { return Err(error()); }
        let text = std::str::from_utf8(payload).map_err(|_| error())?;
        let lines: Vec<_> = text.split('\n').collect();
        if lines.len() != 10 || lines[0] != "ignite-private-device-enrollment-v1" ||
            lines[1] != self.scope.messaging_canister || lines[2] != self.scope.principal ||
            lines[4] == self.scope.device_id || lines[7] != format!("device:{}", self.scope.device_id) ||
            lines[5].len() != 64 || lines[6].len() != 64 || lines[8].len() != 64 { return Err(error()); }
        id(lines[4])?; decimal(lines[3])?; decimal(lines[9])?;
        for h in [lines[5], lines[6], lines[8]] { if !h.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b)) { return Err(error()); } }
        self.signer.sign(payload).map_err(|_| error())
    }
    fn credential(&self) -> R<CredentialWithKey> {
        Ok(CredentialWithKey { credential: BasicCredential::new(self.scope.credential(&self.scope.principal, &self.scope.device_id)?).into(), signature_key: self.signer.public().into() })
    }
    fn fork_conversation(&mut self, scope: Scope) -> R<()> {
        scope.validate()?;
        let mut expected = self.scope.clone();
        expected.conversation_id = scope.conversation_id.clone();
        expected.generation = scope.generation.clone();
        // Only the retained sign-in bootstrap may mint a fresh DM candidate.
        // Never rebind a live group, another account/device or deployment.
        if self.group.is_some() || self.scope.conversation_id != "device-bootstrap" || scope != expected ||
            scope.conversation_id == "device-bootstrap" { return Err(error()); }
        self.scope = scope;
        Ok(())
    }
    fn key_package(&self) -> R<Vec<u8>> {
        KeyPackage::builder().build(SUITE, &self.provider, &self.signer, self.credential()?).map_err(|_| error())?
            .key_package().tls_serialize_detached().map_err(|_| error())
    }
    fn create(&mut self) -> R<()> {
        if self.group.is_some() { return Err(error()); }
        self.group = Some(MlsGroup::builder().ciphersuite(SUITE)
            .with_group_id(GroupId::from_slice(&self.scope.conversation()?)).use_ratchet_tree_extension(true)
            .build(&self.provider, &self.signer, self.credential()?).map_err(|_| error())?);
        Ok(())
    }
    fn add(&mut self, wire: &[u8], expected: &Member) -> R<Vec<u8>> {
        if wire.len() > MAX_WIRE { return Err(error()); }
        let package = KeyPackageIn::tls_deserialize_exact(wire).map_err(|_| error())?
            .validate(self.provider.crypto(), ProtocolVersion::Mls10).map_err(|_| error())?;
        let credential = BasicCredential::try_from(package.leaf_node().credential().clone()).map_err(|_| error())?;
        if credential.identity() != self.scope.credential(&expected.principal, &expected.device_id)? ||
            package.leaf_node().signature_key().as_slice() != expected.signing_key { return Err(error()); }
        let group = self.group.as_mut().ok_or_else(error)?;
        // Initial two-device setup only; linking and membership changes need
        // server-authorized control receipts before they can use this bridge.
        if group.members().count() != 1 { return Err(error()); }
        let (_, welcome, _) = group.add_members(&self.provider, &self.signer, &[package]).map_err(|_| error())?;
        let wire = MlsMessageOut::from(welcome).tls_serialize_detached().map_err(|_| error())?;
        group.merge_pending_commit(&self.provider).map_err(|_| error())?;
        Ok(wire)
    }
    fn add_many(&mut self, wires: &[Vec<u8>], expected: &[Member]) -> R<Vec<u8>> {
        if wires.is_empty() || wires.len() > 5 || wires.len() != expected.len() { return Err(error()); }
        let mut full = expected.to_vec();
        full.push(Member { principal: self.scope.principal.clone(), device_id: self.scope.device_id.clone(), signing_key: self.signer.public().into() });
        Roster { revision: "1".into(), members: full }.validate()?;
        let mut packages = Vec::new();
        for (wire, member) in wires.iter().zip(expected) {
            if wire.len() > MAX_WIRE { return Err(error()); }
            let package = KeyPackageIn::tls_deserialize_exact(wire).map_err(|_| error())?
                .validate(self.provider.crypto(), ProtocolVersion::Mls10).map_err(|_| error())?;
            let credential = BasicCredential::try_from(package.leaf_node().credential().clone()).map_err(|_| error())?;
            if credential.identity() != self.scope.credential(&member.principal, &member.device_id)? ||
                package.leaf_node().signature_key().as_slice() != member.signing_key { return Err(error()); }
            packages.push(package);
        }
        let group = self.group.as_mut().ok_or_else(error)?;
        // Fresh generation only: no online membership commit or epoch replay path.
        if group.members().count() != 1 || group.epoch().as_u64() != 0 { return Err(error()); }
        let (_, welcome, _) = group.add_members(&self.provider, &self.signer, &packages).map_err(|_| error())?;
        let wire = MlsMessageOut::from(welcome).tls_serialize_detached().map_err(|_| error())?;
        if wire.len() > 16_384 { return Err(error()); }
        group.merge_pending_commit(&self.provider).map_err(|_| error())?;
        Ok(wire)
    }
    fn join(&mut self, wire: &[u8], roster: &Roster) -> R<()> {
        if self.group.is_some() || wire.len() > MAX_WIRE { return Err(error()); }
        let message = MlsMessageIn::tls_deserialize_exact(wire).map_err(|_| error())?;
        let welcome = match message.extract() { MlsMessageBodyIn::Welcome(w) => w, _ => return Err(error()) };
        let group = StagedWelcome::new_from_welcome(&self.provider, &MlsGroupJoinConfig::builder().build(), welcome, None)
            .map_err(|_| error())?.into_group(&self.provider).map_err(|_| error())?;
        self.group = Some(group);
        self.validate_roster(roster)
    }
    fn validate_roster(&self, roster: &Roster) -> R<()> {
        roster.validate()?;
        let group = self.group.as_ref().ok_or_else(error)?;
        if group.group_id().as_slice() != self.scope.conversation()? || group.members().count() != roster.members.len() { return Err(error()); }
        for member in group.members() {
            let cred = BasicCredential::try_from(member.credential).map_err(|_| error())?;
            let matches = roster.members.iter().filter(|m| {
                self.scope.credential(&m.principal, &m.device_id).is_ok_and(|expected| cred.identity() == expected) && member.signature_key == m.signing_key
            }).count();
            if matches != 1 { return Err(error()); }
        }
        if !roster.members.iter().any(|m| m.principal == self.scope.principal && m.device_id == self.scope.device_id && m.signing_key == self.signer.public()) { return Err(error()); }
        Ok(())
    }
    fn validate_header(&self, header: &Header, roster: &Roster) -> R<Vec<u8>> {
        self.validate_roster(roster)?;
        let group = self.group.as_ref().ok_or_else(error)?;
        if header.conversation.as_bytes() != self.scope.conversation()? || header.revision != roster.revision ||
            decimal(&header.epoch)? != group.epoch().as_u64() { return Err(error()); }
        header.aad()
    }
    fn encrypt(&mut self, plaintext: &[u8], header: &Header, roster: &Roster) -> R<Vec<u8>> {
        if plaintext.len() > 16 * 1024 || header.sender_principal != self.scope.principal || header.sender_device_id != self.scope.device_id { return Err(error()); }
        let aad = self.validate_header(header, roster)?;
        let group = self.group.as_mut().ok_or_else(error)?;
        group.set_aad(aad);
        let wire = group.create_message(&self.provider, &self.signer, plaintext).map_err(|_| error())?
            .tls_serialize_detached().map_err(|_| error())?;
        if wire.len() > MAX_WIRE { return Err(error()); }
        Ok(wire)
    }
    fn decrypt(&mut self, wire: &[u8], header: &Header, roster: &Roster) -> R<Vec<u8>> {
        if wire.len() > MAX_WIRE { return Err(error()); }
        let aad = self.validate_header(header, roster)?;
        let sender = roster.members.iter().find(|m| m.principal == header.sender_principal && m.device_id == header.sender_device_id).ok_or_else(error)?;
        let expected_credential = self.scope.credential(&sender.principal, &sender.device_id)?;
        let message = MlsMessageIn::tls_deserialize_exact(wire).map_err(|_| error())?;
        let protocol = message.try_into_protocol_message().map_err(|_| error())?;
        let group = self.group.as_mut().ok_or_else(error)?;
        let processed = group.process_message(&self.provider, protocol).map_err(|_| error())?;
        let credential = BasicCredential::try_from(processed.credential().clone()).map_err(|_| error())?;
        if processed.aad() != aad || credential.identity() != expected_credential { return Err(error()); }
        match processed.into_content() {
            ProcessedMessageContent::ApplicationMessage(msg) => {
                let bytes = msg.into_bytes();
                if bytes.len() > 16 * 1024 { return Err(error()); }
                Ok(bytes)
            },
            // No silently accepted proposals, welcomes or membership commits.
            _ => Err(error()),
        }
    }
    fn snapshot(&self) -> R<Vec<u8>> {
        let values = self.provider.storage().values.read().map_err(|_| error())?;
        let mut rows: Vec<_> = values.iter().map(|(k, v)| (k.clone(), v.clone())).collect();
        rows.sort_by(|a, b| a.0.cmp(&b.0));
        let bytes = json(&Snapshot { version: 1, scope: self.scope.clone(), signer_public: self.signer.public().into(),
            group_id: self.group.as_ref().map(|g| g.group_id().as_slice().to_vec()), rows })?;
        if bytes.len() > MAX_STATE { return Err(error()); }
        Ok(bytes)
    }
    fn restore(scope: Scope, bytes: &[u8]) -> R<Self> {
        scope.validate()?;
        let state: Snapshot = parse(bytes)?;
        if state.version != 1 || state.scope != scope || state.rows.len() > 4096 || state.signer_public.len() != 32 { return Err(error()); }
        let expected_group = scope.conversation()?;
        if state.group_id.as_ref().is_some_and(|id| *id != expected_group) { return Err(error()); }
        let provider = OpenMlsRustCrypto::default();
        {
            let mut values = provider.storage().values.write().map_err(|_| error())?;
            for (k, v) in state.rows { if values.insert(k, v).is_some() { return Err(error()); } }
        }
        let signer = SignatureKeyPair::read(provider.storage(), &state.signer_public, SUITE.signature_algorithm()).ok_or_else(error)?;
        let group = match state.group_id {
            Some(id) => Some(MlsGroup::load(provider.storage(), &GroupId::from_slice(&id)).map_err(|_| error())?.ok_or_else(error)?),
            None => None,
        };
        Ok(Self { provider, signer, scope, group })
    }
}

// The worker is one-shot after any failed operation. The parent must dispose it
// and restore ONLY the AES-GCM/CAS-acknowledged state, never this failed candidate.
#[wasm_bindgen]
pub struct DevMlsDevice { device: Option<Device> }
fn js(error: String) -> JsError { JsError::new(&error) }
#[wasm_bindgen]
impl DevMlsDevice {
    #[wasm_bindgen(constructor)]
    pub fn new(scope: &[u8]) -> Result<DevMlsDevice, JsError> { Ok(Self { device: Some(Device::new(parse(scope).map_err(js)?).map_err(js)?) }) }
    pub fn restore(scope: &[u8], snapshot: &[u8]) -> Result<DevMlsDevice, JsError> { Ok(Self { device: Some(Device::restore(parse(scope).map_err(js)?, snapshot).map_err(js)?) }) }
    pub fn signing_public_key(&self) -> Result<Vec<u8>, JsError> { Ok(self.device.as_ref().ok_or_else(|| js(error()))?.signer.public().into()) }
    pub fn key_package(&self) -> Result<Vec<u8>, JsError> { self.device.as_ref().ok_or_else(|| js(error()))?.key_package().map_err(js) }
    // Only sign the exact enrolled device's canonical server challenge; never
    // expose a general signing oracle or the private key to the UI.
    pub fn sign_enrollment(&self, payload: &[u8]) -> Result<Vec<u8>, JsError> {
        self.device.as_ref().ok_or_else(|| js(error()))?.sign_enrollment(payload).map_err(js)
    }
    pub fn snapshot(&self) -> Result<Vec<u8>, JsError> { self.device.as_ref().ok_or_else(|| js(error()))?.snapshot().map_err(js) }
    pub fn sign_approval(&self, payload: &[u8]) -> Result<Vec<u8>, JsError> {
        self.device.as_ref().ok_or_else(|| js(error()))?.sign_approval(payload).map_err(js)
    }
    pub fn add_members(&mut self, wires: &[u8], members: &[u8]) -> Result<Vec<u8>, JsError> {
        self.mutate(|d| d.add_many(&parse::<Vec<Vec<u8>>>(wires)?, &parse::<Vec<Member>>(members)?))
    }
    pub fn create_group(&mut self) -> Result<(), JsError> { self.mutate(|d| d.create()) }
    pub fn fork_conversation(&mut self, scope: &[u8]) -> Result<(), JsError> { self.mutate(|d| d.fork_conversation(parse(scope)?)) }
    pub fn add_member(&mut self, wire: &[u8], member: &[u8]) -> Result<Vec<u8>, JsError> { self.mutate(|d| d.add(wire, &parse(member)?)) }
    pub fn join(&mut self, welcome: &[u8], roster: &[u8]) -> Result<(), JsError> { self.mutate(|d| d.join(welcome, &parse(roster)?)) }
    pub fn encrypt(&mut self, plaintext: &[u8], header: &[u8], roster: &[u8]) -> Result<Vec<u8>, JsError> { self.mutate(|d| d.encrypt(plaintext, &parse(header)?, &parse(roster)?)) }
    pub fn decrypt(&mut self, ciphertext: &[u8], header: &[u8], roster: &[u8]) -> Result<Vec<u8>, JsError> { self.mutate(|d| d.decrypt(ciphertext, &parse(header)?, &parse(roster)?)) }
}

#[cfg(test)]
mod tests;
impl DevMlsDevice {
    fn mutate<T>(&mut self, action: impl FnOnce(&mut Device) -> R<T>) -> Result<T, JsError> {
        let outcome = action(self.device.as_mut().ok_or_else(|| js(error()))?);
        if outcome.is_err() { self.device = None; }
        outcome.map_err(js)
    }
}