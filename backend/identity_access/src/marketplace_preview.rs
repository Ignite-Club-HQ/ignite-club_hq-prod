//! Standalone Dev preview. Never add this caller to ordinary readers.
use super::*;
use sha2::{Digest, Sha256};

const IDENTITY: &str = "h5lly-yyaaa-aaac5-aadqq-cai";
const BUSINESS: &str = "cxazs-kaaaa-aaac5-aaerq-cai";

fn pinned(identity: Principal, caller: Principal) -> bool {
    identity.to_text() == IDENTITY && caller.to_text() == BUSINESS
}

pub(super) fn is_preview(caller: Principal) -> bool {
    fresh_dev_build() && cloud_engine() && !opencloud_prod_admission_enabled()
        && !account_group_rehearsal_enabled()
        && pinned(ic_cdk::api::canister_self(), caller)
}

fn access(caller: Principal) -> Outcome<admission::Config> {
    let config = group2_admission();
    if !is_preview(caller) || !config.enabled || !config.member_access
        || config.readers.contains(&caller) || config.club_readers.contains(&caller) {
        return Err("Marketplace preview unavailable".into());
    }
    production_account_reads_clear()?;
    Ok(config)
}

pub(super) async fn read(caller: Principal, subject: Principal) -> Outcome<MemberAdmission> {
    if subject == Principal::anonymous() || subject == Principal::management_canister() {
        return Err("Admission required".into());
    }
    verify_reader_inventory(caller, || access(caller)).await?;
    // No suspension, deletion or alias changes can interleave after this point.
    let account = current_service_account(subject).map_err(|_| "Admission required")?;
    project(subject, account)
}

fn project(subject: Principal, account: Account) -> Outcome<MemberAdmission> {
    if account.status != AccountStatus::Active || !account.principals.contains(&subject) || account.id.is_empty() {
        return Err("Admission required".into());
    }
    let digest = Sha256::new().chain_update(b"ignite/dev/marketplace/v1\0")
        .chain_update(account.id.as_bytes()).finalize();
    Ok(MemberAdmission {
        eligibility: PrincipalEligibility { subject, decision: EligibilityDecision::Eligible,
            account_version: None, denied_through_version: None },
        account: Some(Account { id: format!("{digest:x}"), principals: vec![subject],
            version: 0, status: AccountStatus::Active }),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn exact_dev_pair_only() {
        let dev = Principal::from_text(IDENTITY).unwrap();
        let actor = Principal::from_text(BUSINESS).unwrap();
        assert!(pinned(dev, actor));
        assert!(!pinned(actor, dev));
        assert!(!pinned(dev, Principal::anonymous()));
        assert!(!pinned(Principal::from_text("fyeax-jqaaa-aaac5-aaeaq-cai").unwrap(), actor));
        assert!(!is_preview(actor));
    }
    #[test]
    fn scoped_id_without_aliases_or_versions() {
        let a = Principal::self_authenticating([1]);
        let b = Principal::self_authenticating([2]);
        let mut source = Account {id:"synthetic".into(), principals:vec![a,b], version:17, status:AccountStatus::Active};
        let result = project(a, source.clone()).unwrap();
        let safe = result.account.unwrap();
        assert_eq!(safe.principals, vec![a]);
        assert_eq!(safe.version,0);
        assert!(result.eligibility.account_version.is_none());
        assert_ne!(safe.id,source.id);
        assert_eq!(safe.id,project(b,source.clone()).unwrap().account.unwrap().id);
        source.principals.pop();
        assert!(project(b,source.clone()).is_err());
        source.status = AccountStatus::Suspended;
        assert!(project(a,source).is_err());
    }
}
