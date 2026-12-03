//! Recover missing registry metadata for a club that already has an owner.

use super::*;

#[derive(CandidType, Deserialize)]
struct ClubLocation {
    id: String,
    deleted_at_ms: Option<u64>,
}

const MAX_REPAIR_GROUPS: u32 = 8;

/// Registers an existing club in its verified group without moving any data.
#[ic_cdk::update(guard = "require_governor")]
async fn restore_existing_club_assignment(
    club_id: String,
    target_alias: String,
    group_id: String,
    expected_revision: u64,
) -> Outcome<GroupAssignment> {
    let _writer = private_name_writer_window::enter()?;
    registry_writable()?;
    validate_club_id(&club_id)?;
    require_unmoved_club(&club_id)?;
    let group = group_for(&group_id)
        .filter(|g| g.target_alias == target_alias)
        .ok_or("Unknown group for this deployment")?;
    if let Some(existing) = group_assignment_for(&club_id) {
        return same_assignment(existing, &group_id);
    }
    if media_growth_local() {
        return Err("Existing club recovery requires separate media growth accounting".into());
    }
    let page = read_group_registry_page(target_alias, Some(expected_revision), None, MAX_REPAIR_GROUPS)?;
    if page.next_cursor.is_some() {
        return Err("Cannot verify every group within the repair budget".into());
    }
    let mut authorities = Vec::new();
    for candidate in &page.groups {
        let authority = candidate.domains.iter().find(|d| d.domain == "club_domain")
            .ok_or("Missing club authority")?.canister;
        if authorities.iter().any(|(_, prior)| *prior == authority) {
            return Err("Multiple groups claim the same club authority".into());
        }
        authorities.push((&candidate.id, authority));
    }
    let legacy = WEBSITE_DEFAULT.with(|c| c.borrow().get().clone());
    if !legacy.is_empty() && !authorities.iter().any(|(_, p)| p.as_slice() == legacy) {
        return Err("Legacy club authority is outside the verified deployment groups".into());
    }
    for (candidate, authority) in authorities {
        let reply = ic_cdk::call::Call::bounded_wait(authority, "get_club_profile")
            .with_arg(&club_id)
            .await
            .map_err(|_| "Club authority is unavailable")?;
        let row = reply.candid::<Outcome<Option<ClubLocation>>>()
            .map_err(|_| "Invalid club authority response")??;
        match row {
            Some(row) if candidate == &group_id && row.id == club_id && row.deleted_at_ms.is_none() => {}
            None if candidate != &group_id => {}
            _ => return Err("Club is not held exclusively by the requested group".into()),
        }
        if current_revision() != expected_revision {
            return Err("Registry changed during ownership verification".into());
        }
    }
    require_governor()?;
    registry_writable()?;
    record_verified_assignment(club_id, &group.id, expected_revision)
}

fn require_unmoved_club(club_id: &str) -> Outcome<()> {
    let prefix = domain_key(club_id, "");
    if route_for(club_id).is_some() || migration_for(club_id).is_some()
        || DOMAIN_ROUTES.with(|rows| rows.borrow().range(prefix.clone()..).next()
            .is_some_and(|row| row.key().starts_with(&prefix)))
    {
        return Err("Existing routes require a verified migration".into());
    }
    Ok(())
}

fn same_assignment(existing: GroupAssignment, group_id: &str) -> Outcome<GroupAssignment> {
    if existing.group_id != group_id {
        return Err("Club already belongs to another group".into());
    }
    Ok(existing)
}

fn record_verified_assignment(
    club_id: String, group_id: &str, expected_revision: u64,
) -> Outcome<GroupAssignment> {
    require_unmoved_club(&club_id)?;
    if let Some(existing) = group_assignment_for(&club_id) {
        return same_assignment(existing, group_id);
    }
    if current_revision() != expected_revision {
        return Err("Revision conflict".into());
    }
    // Refresh the group in case health changed during the ownership check
    // without changing the registry revision.
    let mut group = group_for(group_id).ok_or("Unknown group")?;
    let revision = expected_revision.checked_add(1).ok_or("Revision exhausted")?;
    group.assigned_clubs = group.assigned_clubs.checked_add(1).ok_or("Club count exhausted")?;
    let assignment = GroupAssignment { club_id, group_id: group.id.clone(), revision };
    save_group(&group);
    GROUP_ASSIGNMENTS.with(|rows| rows.borrow_mut().insert(
        assignment.club_id.as_bytes().to_vec(), encode(&assignment),
    ));
    REVISION.with(|value| value.borrow_mut().set(revision));
    Ok(assignment)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn records_existing_club_in_a_closed_group_only_once() {
        let mut group = groups::tests::group("repair-group", 0);
        group.accepting = false;
        save_group(&group);
        let before = current_revision();
        let configuration = configuration_revision();
        let assignment = record_verified_assignment("unassigned-club".into(), &group.id, before).unwrap();
        assert_eq!(assignment.revision, before + 1);
        assert_eq!(group_assignment_for("unassigned-club"), Some(assignment.clone()));
        assert_eq!(record_verified_assignment("unassigned-club".into(), &group.id, before), Ok(assignment));
        assert!(record_verified_assignment("unassigned-club".into(), "other", before).is_err());
        assert!(record_verified_assignment("different-club".into(), &group.id, before).is_err());
        assert_eq!(current_revision(), before + 1);
        assert_eq!(configuration_revision(), configuration);
        let after = group_for(&group.id).unwrap();
        assert_eq!(after.assigned_clubs, group.assigned_clubs + 1);
        assert!(!after.accepting);
        assert!(placement_owner("unassigned-club").is_none());
    }
}
