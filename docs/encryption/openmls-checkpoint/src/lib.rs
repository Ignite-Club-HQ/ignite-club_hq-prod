//! Synthetic-only bridge checkpoint. Never import into Ignite or use real identities.
use openmls::prelude::*;
use openmls_basic_credential::SignatureKeyPair;
use openmls_rust_crypto::OpenMlsRustCrypto;
use openmls_traits::OpenMlsProvider;
use serde::{Deserialize as SerdeDeserialize, Serialize as SerdeSerialize};
use tls_codec::{Deserialize, Serialize};
use wasm_bindgen::prelude::*;

const SUITE: Ciphersuite = Ciphersuite::MLS_128_DHKEMX25519_CHACHA20POLY1305_SHA256_Ed25519;
const MAX_WIRE: usize = 64 * 1024;
const MAX_SNAPSHOT: usize = 4 * 1024 * 1024;

fn fail(stage: &str) -> JsError { JsError::new(stage) }
fn synthetic(label: &str) -> Result<(), JsError> {
    if !label.starts_with("synthetic:") || label.len() > 128 {
        return Err(fail("Only bounded synthetic labels are allowed"));
    }
    Ok(())
}

#[derive(SerdeSerialize, SerdeDeserialize)]
struct Snapshot {
    version: u8,
    label: String,
    signer_public: Vec<u8>,
    group_id: Option<Vec<u8>>,
    rows: Vec<(Vec<u8>, Vec<u8>)>,
}

#[wasm_bindgen]
pub struct SyntheticDevice {
    provider: OpenMlsRustCrypto,
    signer: SignatureKeyPair,
    credential: CredentialWithKey,
    label: String,
    group: Option<MlsGroup>,
}

#[wasm_bindgen]
impl SyntheticDevice {
    #[wasm_bindgen(constructor)]
    pub fn new(label: &str) -> Result<SyntheticDevice, JsError> {
        synthetic(label)?;
        let provider = OpenMlsRustCrypto::default();
        let signer = SignatureKeyPair::new(SUITE.signature_algorithm())
            .map_err(|_| fail("Synthetic device signing-key creation failed"))?;
        signer.store(provider.storage()).map_err(|_| fail("Synthetic signing-key storage failed"))?;
        let credential = CredentialWithKey {
            credential: BasicCredential::new(label.as_bytes().to_vec()).into(),
            signature_key: signer.public().into(),
        };
        Ok(Self { provider, signer, credential, label: label.into(), group: None })
    }

    pub fn key_package(&self) -> Result<Vec<u8>, JsError> {
        let package = KeyPackage::builder().build(SUITE, &self.provider, &self.signer, self.credential.clone())
            .map_err(|_| fail("Synthetic key-package creation failed"))?;
        package.key_package().tls_serialize_detached().map_err(|_| fail("Key-package encoding failed"))
    }

    pub fn create_group(&mut self, id: &str) -> Result<(), JsError> {
        synthetic(id)?;
        if self.group.is_some() { return Err(fail("Synthetic device already has a group")); }
        self.group = Some(MlsGroup::builder().ciphersuite(SUITE)
            .with_group_id(GroupId::from_slice(id.as_bytes()))
            .use_ratchet_tree_extension(true)
            .build(&self.provider, &self.signer, self.credential.clone())
            .map_err(|_| fail("Synthetic group creation failed"))?);
        Ok(())
    }

    pub fn add_member(&mut self, wire: &[u8]) -> Result<Vec<u8>, JsError> {
        if wire.len() > MAX_WIRE { return Err(fail("Key package exceeds checkpoint limit")); }
        let package = KeyPackageIn::tls_deserialize_exact(wire)
            .map_err(|_| fail("Key-package decoding failed"))?
            .validate(self.provider.crypto(), ProtocolVersion::Mls10)
            .map_err(|_| fail("Key-package validation failed"))?;
        let group = self.group.as_mut().ok_or_else(|| fail("Synthetic group is missing"))?;
        let (_, welcome, _) = group.add_members(&self.provider, &self.signer, &[package])
            .map_err(|_| fail("Synthetic member addition failed"))?;
        let wire = MlsMessageOut::from(welcome).tls_serialize_detached()
            .map_err(|_| fail("Welcome encoding failed"))?;
        group.merge_pending_commit(&self.provider).map_err(|_| fail("Synthetic add commit failed"))?;
        Ok(wire)
    }

    pub fn join(&mut self, wire: &[u8]) -> Result<(), JsError> {
        if self.group.is_some() || wire.len() > MAX_WIRE { return Err(fail("Synthetic join refused")); }
        let message = MlsMessageIn::tls_deserialize_exact(wire).map_err(|_| fail("Welcome decoding failed"))?;
        let welcome = match message.extract() {
            MlsMessageBodyIn::Welcome(welcome) => welcome,
            _ => return Err(fail("Expected a synthetic Welcome")),
        };
        let config = MlsGroupJoinConfig::builder().build();
        let group = StagedWelcome::new_from_welcome(&self.provider, &config, welcome, None)
            .map_err(|_| fail("Synthetic Welcome validation failed"))?
            .into_group(&self.provider).map_err(|_| fail("Synthetic group join failed"))?;
        synthetic(std::str::from_utf8(group.group_id().as_slice()).map_err(|_| fail("Invalid synthetic group label"))?)?;
        self.group = Some(group);
        Ok(())
    }

    pub fn send(&mut self, plaintext: &[u8]) -> Result<Vec<u8>, JsError> {
        if plaintext.len() > 16 * 1024 { return Err(fail("Text exceeds checkpoint limit")); }
        self.group.as_mut().ok_or_else(|| fail("Synthetic group is missing"))?
            .create_message(&self.provider, &self.signer, plaintext)
            .map_err(|_| fail("Synthetic message encryption failed"))?
            .tls_serialize_detached().map_err(|_| fail("Message encoding failed"))
    }

    pub fn receive(&mut self, wire: &[u8]) -> Result<Vec<u8>, JsError> {
        if wire.len() > MAX_WIRE { return Err(fail("Message exceeds checkpoint limit")); }
        let message = MlsMessageIn::tls_deserialize_exact(wire).map_err(|_| fail("Message decoding failed"))?;
        let protocol = message.try_into_protocol_message().map_err(|_| fail("Unexpected protocol message type"))?;
        // OpenMLS can advance receiver state before reporting a failed operation.
        // Discard that entire candidate on error; a genuine retry must still work.
        let before = self.snapshot()?;
        let outcome = (|| {
            let group = self.group.as_mut().ok_or_else(|| fail("Synthetic group is missing"))?;
            let processed = group.process_message(&self.provider, protocol)
                .map_err(|_| fail("Message authentication, membership or replay check failed"))?;
            match processed.into_content() {
                ProcessedMessageContent::ApplicationMessage(message) => Ok(message.into_bytes()),
                ProcessedMessageContent::StagedCommitMessage(commit) => {
                    group.merge_staged_commit(&self.provider, *commit).map_err(|_| fail("Synthetic membership commit failed"))?;
                    Ok(Vec::new())
                }
                _ => Err(fail("Unsupported checkpoint message content")),
            }
        })();
        if outcome.is_err() {
            *self = Self::restore(&self.label, &before)?;
        }
        outcome
    }

    pub fn remove_peer(&mut self) -> Result<Vec<u8>, JsError> {
        let group = self.group.as_mut().ok_or_else(|| fail("Synthetic group is missing"))?;
        let own = group.own_leaf_index();
        let peer = group.members().find(|member| member.index != own)
            .ok_or_else(|| fail("Synthetic peer is missing"))?.index;
        let (commit, _, _) = group.remove_members(&self.provider, &self.signer, &[peer])
            .map_err(|_| fail("Synthetic member removal failed"))?;
        let wire = commit.tls_serialize_detached().map_err(|_| fail("Removal encoding failed"))?;
        group.merge_pending_commit(&self.provider).map_err(|_| fail("Removal commit failed"))?;
        Ok(wire)
    }

    // Contains synthetic secret state. The harness encrypts this before persistence.
    // This is NOT a production backup format or authority to resume old epochs.
    pub fn snapshot(&self) -> Result<Vec<u8>, JsError> {
        let values = self.provider.storage().values.read().map_err(|_| fail("Synthetic storage lock failed"))?;
        let mut rows: Vec<_> = values.iter().map(|(key, value)| (key.clone(), value.clone())).collect();
        rows.sort_by(|a, b| a.0.cmp(&b.0));
        let snapshot = Snapshot { version: 1, label: self.label.clone(), signer_public: self.signer.public().into(),
            group_id: self.group.as_ref().map(|group| group.group_id().as_slice().to_vec()), rows };
        let bytes = serde_json::to_vec(&snapshot).map_err(|_| fail("Synthetic snapshot encoding failed"))?;
        if bytes.len() > MAX_SNAPSHOT { return Err(fail("Synthetic snapshot exceeds checkpoint limit")); }
        Ok(bytes)
    }

    pub fn restore(expected_label: &str, bytes: &[u8]) -> Result<SyntheticDevice, JsError> {
        synthetic(expected_label)?;
        if bytes.len() > MAX_SNAPSHOT { return Err(fail("Synthetic snapshot exceeds checkpoint limit")); }
        let snapshot: Snapshot = serde_json::from_slice(bytes).map_err(|_| fail("Synthetic snapshot decoding failed"))?;
        if snapshot.version != 1 || snapshot.label != expected_label || snapshot.rows.len() > 4096 {
            return Err(fail("Synthetic snapshot identity or version mismatch"));
        }
        let provider = OpenMlsRustCrypto::default();
        {
            let mut values = provider.storage().values.write().map_err(|_| fail("Synthetic storage lock failed"))?;
            for (key, value) in snapshot.rows {
                if values.insert(key, value).is_some() { return Err(fail("Duplicate synthetic storage row")); }
            }
        }
        let signer = SignatureKeyPair::read(provider.storage(), &snapshot.signer_public, SUITE.signature_algorithm())
            .ok_or_else(|| fail("Synthetic signing key could not be restored"))?;
        let credential = CredentialWithKey { credential: BasicCredential::new(expected_label.as_bytes().to_vec()).into(),
            signature_key: signer.public().into() };
        let group = match snapshot.group_id {
            Some(id) => {
                synthetic(std::str::from_utf8(&id).map_err(|_| fail("Invalid synthetic group label"))?)?;
                Some(MlsGroup::load(provider.storage(), &GroupId::from_slice(&id))
                    .map_err(|_| fail("Synthetic group state read failed"))?
                    .ok_or_else(|| fail("Synthetic group state is missing"))?)
            }
            None => None,
        };
        Ok(Self { provider, signer, credential, label: expected_label.into(), group })
    }
}