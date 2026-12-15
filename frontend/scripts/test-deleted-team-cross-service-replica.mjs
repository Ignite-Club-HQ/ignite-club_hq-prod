// Isolated PocketIC security regression. The canisters, accounts and clubs
// are synthetic; no live IC, device token, key or production ID is contacted.
import { bronzeClubSubscription } from './replica-club-subscriptions.mjs';
import assert from 'node:assert/strict';
import {PocketIc, PocketIcServer} from '@dfinity/pic';
import {Principal} from '@icp-sdk/core/principal';
import {IDL} from '@icp-sdk/core/candid';
import {idlFactory as clubIdl} from '../src/lab/bindings/club_domain/declarations/club_domain.did.js';
import {idlFactory as chatIdl} from '../src/lab/bindings/messaging_domain/declarations/messaging_domain.did.js';
import {idlFactory as eventsIdl} from '../src/lab/bindings/events_domain/declarations/events_domain.did.js';
import {idlFactory as mediaIdl} from '../src/lab/bindings/media_metadata/declarations/media_metadata.did.js';

for(const key of ['POCKET_IC_BIN','CLUB_DOMAIN_WASM','MESSAGING_DOMAIN_WASM','EVENTS_DOMAIN_WASM','MEDIA_METADATA_WASM']) {
  assert.ok(process.env[key],key+' must be a locally-built disposable artifact');
}
const principal=n=>Principal.fromUint8Array(Uint8Array.of(n,7,11));
const owner=principal(1), u10Only=principal(2), twoTeams=principal(3), admin=principal(4), outsider=principal(5);
const clubId='disposable-deleted-team-club', deletedId='u10', liveId='u12';
const ok=value=>{assert.ok(value && 'Ok' in value,JSON.stringify(value,(_k,v)=>typeof v==='bigint'?String(v):v));return value.Ok};
const denied=value=>assert.ok(value && 'Err' in value, 'Expected an Err instead of private records');
const team=(id,name)=>{
  const row={id,club_id:clubId,name,archived:false,is_active:true,is_shell:false,playhq_auto_create_events:false};
  for(const key of ['age_group','deleted_at_ms','description','division','folder_id','gender','logo_url','playhq_competition_id',
    'playhq_team_id','shell_claim_token','shell_claimed_at_ms','shell_claimed_by','shell_contact_email','shell_contact_name',
    'shell_invited_by','team_type']) row[key]=[];
  return row;
};
const server=await PocketIcServer.start({binPath:process.env.POCKET_IC_BIN});
let pic;
try{
  pic=await PocketIc.create(server.getUrl());
  const install=(idlFactory,wasm)=>pic.setupCanister({idlFactory,wasm,sender:owner,controllers:[owner],
    arg:IDL.encode([IDL.Principal],[owner])});
  const club=await install(clubIdl,process.env.CLUB_DOMAIN_WASM);
  const chat=await install(chatIdl,process.env.MESSAGING_DOMAIN_WASM);
  const events=await install(eventsIdl,process.env.EVENTS_DOMAIN_WASM);
  const media=await install(mediaIdl,process.env.MEDIA_METADATA_WASM);
  const as=(canister,who)=>{canister.actor.setPrincipal(who);return canister.actor;};
  // Restricted event-role proof, exposed through a narrow Candid actor in
  // disposable PocketIC only. No browser or unrelated principal can request
  // another user's current club role grants.
  const eventRolesIdl=({IDL})=>IDL.Service({
    read_event_member_roles_if_current:IDL.Func(
      [IDL.Principal,IDL.Text],
      [IDL.Variant({Ok:IDL.Vec(IDL.Tuple(IDL.Text,IDL.Opt(IDL.Text))),Err:IDL.Text})],
      []
    )
  });
  const roleProofActor=pic.createActor(eventRolesIdl,club.canisterId);
  const proofAs=async(from,subject,clubScope=clubId)=>{
    roleProofActor.setPrincipal(from);
    return roleProofActor.read_event_member_roles_if_current(subject,clubScope);
  };

  // New trusted consensus batch method, isolated from historical frontend
  // bindings so this disposable suite can test the exact server Candid ABI.
  const chatScopeIdl=({IDL})=>IDL.Service({
    read_chat_scope_access_batch:IDL.Func([
      IDL.Principal,IDL.Vec(IDL.Text),IDL.Vec(IDL.Tuple(IDL.Text,IDL.Text))
    ],[IDL.Variant({
      Ok:IDL.Record({
        clubs:IDL.Vec(IDL.Tuple(IDL.Text,IDL.Bool)),
        teams:IDL.Vec(IDL.Tuple(IDL.Text,IDL.Text,IDL.Bool)),
      }),Err:IDL.Text
    })],[]),
  });
  const chatScope=pic.createActor(chatScopeIdl,club.canisterId);
  const batch=async(from,subject,clubs,teams)=>{
    chatScope.setPrincipal(from);
    return chatScope.read_chat_scope_access_batch(subject,clubs,teams);
  };
  ok(await as(club,owner).set_messaging_domain_canister(chat.canisterId));
  ok(await as(club,owner).set_events_domain_canister(events.canisterId));
  ok(await as(chat,owner).set_club_domain_canister(club.canisterId));
  ok(await as(events,owner).set_club_domain_canister(club.canisterId));

  ok(await as(club,owner).create_club(clubId,'Disposable Club','disposable-club',[],[]));
  ok(await as(club,owner).save_team(team(deletedId,'U10')));
  ok(await as(club,owner).save_club_subscription(bronzeClubSubscription(clubId)));
  ok(await as(club,owner).save_team(team(liveId,'U12')));
  for(const [human,role,teamId] of [
    [u10Only,'parent',deletedId],[twoTeams,'parent',deletedId],[twoTeams,'parent',liveId],
    [admin,'club_admin',null]
  ]) ok(await as(club,owner).add_role_grant(human,clubId,role,teamId===null?[]:[teamId]));

  denied(await batch(outsider,twoTeams,[clubId],[[clubId,deletedId]]));
  denied(await batch(owner,twoTeams,[clubId],[[clubId,deletedId]]));
  denied(await batch(chat.canisterId,twoTeams,Array(65).fill(clubId),[]));
  const allowedBatch=ok(await batch(chat.canisterId,twoTeams,[clubId],[[clubId,deletedId],[clubId,liveId],[clubId,'nonexistent']]));
  assert.deepEqual(allowedBatch.clubs,[[clubId,true]]);
  assert.deepEqual(allowedBatch.teams,[[clubId,deletedId,true],[clubId,liveId,true],[clubId,'nonexistent',false]]);
  const outsiderBatch=ok(await batch(chat.canisterId,outsider,[clubId],[[clubId,liveId]]));
  assert.deepEqual(outsiderBatch.clubs,[[clubId,false]]);
  assert.deepEqual(outsiderBatch.teams,[[clubId,liveId,false]]);

  denied(await proofAs(outsider,twoTeams));
  denied(await proofAs(owner,twoTeams));
  denied(await proofAs(chat.canisterId,twoTeams));
  denied(await proofAs(events.canisterId,outsider));
  const preRoles=ok(await proofAs(events.canisterId,twoTeams));
  assert.ok(preRoles.some(([role,teamId])=>role==='parent'&&teamId[0]===deletedId));
  assert.ok(preRoles.some(([role,teamId])=>role==='parent'&&teamId[0]===liveId));
  denied(await proofAs(events.canisterId,twoTeams,'another-club'));

  const oldChat=ok(await as(chat,owner).ensure_conversation(clubId,[deletedId],[u10Only,twoTeams,admin]));
  assert.equal(oldChat.id,deletedId);
  ok(await as(chat,u10Only).send_message(deletedId,'Disposable private U10 message','test-u10-only',[],[]));
  const before=ok(await as(chat,twoTeams).read_account_open_conversation(deletedId,25));
  assert.equal(before.page.messages.length,1,'both-team parent could read U10 prior to deletion');
  // A live U12 chat ensures unread batching preserves a second independent
  // team when the U10 authority is subsequently revoked.
  ok(await as(chat,owner).ensure_conversation(clubId,[liveId],[owner,twoTeams,admin]));
  const first = ok(await as(chat,owner).send_message(liveId,'Disposable private U12 message','test-u12-owner',[],[]));
  const group = ok(await as(chat,owner).create_group_with_roles(clubId,[],'Disposable inbox group','group',
    [[owner,'owner'],[u10Only,'member']]));
  const groupMessage = ok(await as(chat,owner).send_message(group.conversation_id,'Group inbox preview','group-inbox-preview',[],[]));
  const [inboxGroups] = ok(await as(chat,u10Only).read_account_group_inbox(clubId,[]));
  assert.deepEqual(inboxGroups.map(([summary, latest]) => [summary.conversation_id, latest[0]?.id]),
    [[group.conversation_id,groupMessage.id]],'group inbox returns its authorized directory and latest message together');
  assert.deepEqual(ok(await as(chat,twoTeams).read_account_group_inbox(clubId,[])),[[]],
    'a member of the club outside the group cannot see the group or its preview');
  await assert.rejects(() => as(chat,outsider).read_account_group_inbox(clubId,[]),/membership|club|access/i);
  const stamps = ok(await as(chat,u10Only).read_account_inbox_snapshot_versions([[group.conversation_id,clubId,'group']]));
  assert.deepEqual(stamps,[[group.conversation_id,[{id:groupMessage.id,sequence:groupMessage.sequence,edited_at_ms:[]}]]],
    'snapshot checks return the current revision without any message text');
  assert.deepEqual(ok(await as(chat,twoTeams).read_account_inbox_snapshot_versions([[group.conversation_id,clubId,'group']])),[],
    'a non-participant cannot validate a private snapshot');
  assert.deepEqual(ok(await as(chat,u10Only).read_account_inbox_snapshot_versions([[group.conversation_id,'other-club','group']])),[],
    'a snapshot cannot borrow the authority of a different club');
  const unreadBefore=await as(chat,twoTeams).read_account_my_unread_counts();
  assert.ok(unreadBefore.some(r=>r.conversation_id===deletedId && r.count>0n),
    'protected unread summary includes currently authorized U10');
  assert.ok(unreadBefore.some(r=>r.conversation_id===liveId && r.count>0n),
    'protected unread summary includes currently authorized U12');
  const inboxBefore = new Map(ok(await as(chat,twoTeams).read_account_latest_inbox_messages([deletedId,liveId,deletedId])));
  assert.equal(inboxBefore.size,2,'duplicate preview IDs produce a single row');
  assert.equal(inboxBefore.get(deletedId)?.[0]?.body,'Disposable private U10 message');
  assert.equal(inboxBefore.get(liveId)?.[0]?.body,'Disposable private U12 message');

  const beforePage=ok(await as(chat,twoTeams).read_account_list_latest_messages_page(deletedId,[],20));
  assert.equal(beforePage.messages.length,1,'first-page protected read includes authorized U10');
  const unreadAfterPage=await as(chat,twoTeams).read_account_my_unread_counts();
  assert.deepEqual(unreadAfterPage,unreadBefore,
    'read-only message pages must never mark unread conversations as read');


  const newer = ok(await as(chat,owner).send_message(liveId,'New U12 preview','test-u12-new',[],[]));
  const currentPreview = () => as(chat,twoTeams).read_account_latest_inbox_messages([liveId]);
  assert.equal(ok(await currentPreview())[0]?.[1]?.[0]?.body,'New U12 preview','sends advance a warm index');
  const openPage = async (limit) => ok(await as(chat,twoTeams).read_account_open_conversation(liveId, limit)).page;
  const newest = await openPage(1);
  assert.deepEqual(newest.messages.map(row => row.id), [newer.id]);
  assert.deepEqual(newest.next_sequence, [newer.sequence]);
  assert.equal(newest.latest_sequence, newer.sequence);
  const opened = ok(await as(chat,twoTeams).read_account_open_conversation(liveId,30));
  const currentMetadata = ok(await as(chat,twoTeams).read_account_get_group_metadata(liveId));
  assert.equal(opened.sender_audience.length,1,'an admitted chat page carries its sender audience');
  const [senderAudience] = opened.sender_audience;
  assert.equal(senderAudience.conversation_id,liveId);
  assert.equal(senderAudience.kind,'team');
  assert.deepEqual(senderAudience.club_id,[clubId]);
  assert.deepEqual(senderAudience.team_id,[liveId]);
  assert.deepEqual(senderAudience.members.map(p=>p.toText()),currentMetadata.members.map(p=>p.toText()));
  const complete = opened.page;
  assert.deepEqual(complete.messages.map(row => row.id), [first.id, newer.id]);
  assert.deepEqual(complete.next_sequence, []);
  ok(await as(chat,owner).delete_message(newer.id));
  const afterDelete = await openPage(1);
  assert.deepEqual(afterDelete.messages.map(row => row.id), [first.id]);
  assert.deepEqual(afterDelete.next_sequence, []);
  assert.equal(afterDelete.latest_sequence, first.sequence);
  assert.equal(ok(await currentPreview())[0]?.[1]?.[0]?.body,'Disposable private U12 message',
    'deleting the latest message exposes the previous visible message');

  const start=BigInt((await pic.getTime())+3_600_000);
  const createEvent=async(teamId,title)=>ok(await as(events,owner).create_event(
    clubId,[teamId],title,'Disposable event','training',[],[],[],[],start,start+3_600_000n,[],false,[],[]));
  const oldEvent=await createEvent(deletedId,'U10 fixture');
  const liveEvent=await createEvent(liveId,'U12 fixture');
  const socialEvent=ok(await as(events,owner).create_event(
    clubId,[],'Club social','Open to all club members','social',[],[],[],[],start,start+3_600_000n,[],false,[],[]));
  const member=principal(6), coach=principal(7), teamAdmin=principal(8), adminOnTeam=principal(9);
  const parent=principal(10), guardian=principal(11), clubOnlyParent=principal(12);
  for (const [account,role,scope] of [
    [member,'member',[]], [coach,'coach',[liveId]], [teamAdmin,'team_admin',[liveId]],
    [adminOnTeam,'club_admin',[]], [adminOnTeam,'player',[deletedId]], [clubOnlyParent,'parent',[]],
  ]) ok(await as(club,owner).add_role_grant(account,clubId,role,scope));
  const child=ok(await as(club,owner).create_child_for_parent_on_team(clubId,liveId,parent));
  ok(await as(club,owner).link_guardian(child.id,guardian));
  assert.deepEqual(await as(club,guardian).read_account_my_role_grants(),[],
    'a guardian assignment does not create a team or staff role');
  assert.ok((await as(club,guardian).read_account_list_my_children()).some(row=>row.id===child.id),
    'the caller-scoped child reader returns the canonical guardian assignment');

  for (const [account,fixtures] of [
    [admin,[socialEvent,oldEvent,liveEvent]], [adminOnTeam,[socialEvent,oldEvent,liveEvent]],
    [member,[socialEvent]], [clubOnlyParent,[socialEvent]], [coach,[socialEvent,liveEvent]],
    [teamAdmin,[socialEvent,liveEvent]], [parent,[socialEvent,liveEvent]],
    [guardian,[socialEvent,liveEvent]], [outsider,[]],
  ]) {
    const expected=fixtures.map(row=>row.id).sort();
    const single=await as(events,account).read_account_list_events([clubId],[]);
    const batched=ok(await as(events,account).read_account_list_events_multi([clubId],[]));
    assert.deepEqual(single.map(row=>row.id).sort(),expected,'single protected read for '+account.toText());
    assert.deepEqual(batched.map(row=>row.id).sort(),expected,'batched protected read for '+account.toText());
  }
  ok(await as(club,owner).unlink_guardian(child.id,guardian));
  denied(await proofAs(events.canisterId,guardian));
  assert.deepEqual(await as(events,guardian).read_account_list_events([clubId],[]),[]);

  // Only metadata is read in this fixture. No vault operation, download or
  // key retrieval is part of the audience assertion.
  ok(await as(media,owner).set_gallery_authorities(club.canisterId,media.canisterId));
  const galleryAsset=async scope=>{
    const path=`clubs/${clubId}/${scope[0] ?? 'club'}-photo`;
    const asset=ok(await as(media,owner).register_asset(clubId,'photo','image/jpeg','fixture-hash',path,'club',99_999_999_999_999n));
    ok(await as(media,owner).set_blob_ref(asset.id,[{canister:media.canisterId.toText(),path,content_hash:'fixture-hash'}]));
    if(scope.length) ok(await as(media,owner).set_asset_scope(asset.id,scope,[],[],[],[],[]));
    return asset.id;
  };
  const clubPhoto=await galleryAsset([]), oldPhoto=await galleryAsset([deletedId]), livePhoto=await galleryAsset([liveId]);
  for (const [viewer,assetIds] of [
    [admin,[clubPhoto,oldPhoto,livePhoto]], [adminOnTeam,[clubPhoto,oldPhoto,livePhoto]],
    [member,[clubPhoto]], [coach,[clubPhoto,livePhoto]], [teamAdmin,[clubPhoto,livePhoto]],
    [parent,[clubPhoto]], [twoTeams,[clubPhoto,oldPhoto,livePhoto]], [outsider,[]],
  ]) {
    const page=ok(await as(media,viewer).read_account_list_assets_page(clubId,[],60n));
    assert.deepEqual(page.assets.map(row=>row.id).sort(),assetIds.sort(),'gallery visibility for '+viewer.toText());
  }
  const beforeEvents=await as(events,twoTeams).read_account_list_events([clubId],[]);
  assert.equal(beforeEvents.some(e=>e.id===oldEvent.id),true,'U10 accessible prior to deletion');
  assert.equal(beforeEvents.some(e=>e.id===liveEvent.id),true,'U12 accessible prior to deletion');

  ok(await as(club,owner).soft_delete_team(deletedId));
  const postRoles=ok(await proofAs(events.canisterId,twoTeams));
  assert.ok(!postRoles.some(([_,teamId])=>teamId[0]===deletedId),
    'revoked U10 team grant must not appear in event role proof');
  assert.ok(postRoles.some(([role,teamId])=>role==='parent'&&teamId[0]===liveId),
    'U12 membership must remain effective after U10 deletion');
  denied(await proofAs(events.canisterId,u10Only));

  const revokedBatch=ok(await batch(chat.canisterId,twoTeams,[clubId],[[clubId,deletedId],[clubId,liveId]]));
  assert.deepEqual(revokedBatch.clubs,[[clubId,true]]);
  assert.deepEqual(revokedBatch.teams,[[clubId,deletedId,false],[clubId,liveId,true]],
    'deleted team must be revoked even for member of another team');
  const oldOnlyBatch=ok(await batch(chat.canisterId,u10Only,[clubId],[[clubId,deletedId]]));
  assert.deepEqual(oldOnlyBatch.clubs,[[clubId,false]]);
  assert.deepEqual(oldOnlyBatch.teams,[[clubId,deletedId,false]]);
  const afterInbox=ok(await as(chat,twoTeams).read_account_recent_conversations(twoTeams,10));
  assert.ok(!afterInbox.some(c=>c.conversation_id===deletedId),
    'protected ChatGPT inbox must hide deleted team thread');
  const unreadAfterDelete=await as(chat,twoTeams).read_account_my_unread_counts();
  assert.ok(!unreadAfterDelete.some(r=>r.conversation_id===deletedId),
    'revoked team must not leak through unread summary');
  assert.ok(unreadAfterDelete.some(r=>r.conversation_id===liveId && r.count>0n),
    'independent live-team unread count must survive revocation');
  const unreadOldOnly=await as(chat,u10Only).read_account_my_unread_counts();
  assert.ok(!unreadOldOnly.some(r=>r.conversation_id===deletedId),
    'former U10-only parent must not see U10 unread metadata');


  assert.equal(await as(club,owner).read_account_is_club_member(u10Only,clubId),false,
    'U10-only parent no longer club member');
  assert.equal(await as(club,owner).read_account_is_club_member(twoTeams,clubId),true,
    'parent still holds independent U12 role');
  assert.equal(await as(club,owner).read_account_is_club_member(admin,clubId),true,
    'independent club admin survives');

  for(const human of [u10Only,twoTeams,admin]){
    await assert.rejects(()=>as(chat,human).read_account_open_conversation(deletedId,25),
      /Team chat|Conversation|team|access|authority/i,'deleted team cannot disclose old chat');
    await assert.rejects(()=>as(chat,human).read_account_list_latest_messages_page(deletedId,[],20),
      /Team chat|Conversation|team|access|authority/i,
      'deleted team must not disclose protected message-history page');
    denied(await as(chat,human).open_conversation_query(deletedId,25));
  }
  const twoTeamEvents=await as(events,twoTeams).read_account_list_events([clubId],[]);
  assert.ok(!twoTeamEvents.some(e=>e.id===oldEvent.id),'deleted U10 event is hidden even from another team parent');
  assert.ok(twoTeamEvents.some(e=>e.id===liveEvent.id),'U12 event remains visible');
  const oldOnlyEvents=await as(events,u10Only).read_account_list_events([clubId],[]);
  assert.ok(!oldOnlyEvents.some(e=>e.id===oldEvent.id || e.id===liveEvent.id),'former parent denied');
  const adminEvents=await as(events,admin).read_account_list_events([clubId],[]);
  assert.ok(!adminEvents.some(e=>e.id===oldEvent.id),'club admin may not see deleted team data');
  assert.ok(adminEvents.some(e=>e.id===liveEvent.id),'club admin still sees live U12');
  denied(await as(events,twoTeams).read_account_get_event_roster(oldEvent.id));

  const inboxAfter = new Map(ok(await as(chat,twoTeams).read_account_latest_inbox_messages([deletedId,liveId])));
  assert.equal(inboxAfter.has(deletedId),false,'a revoked scope must not leak a cached inbox preview');
  assert.equal(inboxAfter.get(liveId)?.[0]?.body,'Disposable private U12 message');

  // Restoring a soft-deleted team does not silently resurrect revoked grants.
  ok(await as(club,owner).restore_team(deletedId));
  assert.equal(await as(club,owner).read_account_is_club_member(u10Only,clubId),false);
  await assert.rejects(() => as(chat,u10Only).read_account_group_inbox(clubId,[]),/membership|club|access/i,
    'a revoked club member cannot read their former group inbox');
  assert.deepEqual(ok(await as(chat,u10Only).read_account_inbox_snapshot_versions([[group.conversation_id,clubId,'group']])),[],
    'a revoked member cannot reauthorize an inbox snapshot');
  await assert.rejects(()=>as(chat,u10Only).read_account_open_conversation(deletedId,25),
    /Team chat|Conversation|team|access|authority/i);
  assert.ok(!(await as(events,u10Only).read_account_list_events([clubId],[]))
    .some(e=>e.id===oldEvent.id));

  // An explicit new admission restores only the intended U10 member's access.
  ok(await as(club,owner).add_role_grant(u10Only,clubId,'parent',[deletedId]));
  const rejoinedRoles=ok(await proofAs(events.canisterId,u10Only));
  assert.ok(rejoinedRoles.some(([role,teamId])=>role==='parent'&&teamId[0]===deletedId),
    'explicit new U10 grant is necessary to restore event authority');

  const restored=ok(await as(chat,u10Only).read_account_open_conversation(deletedId,25));
  assert.equal(restored.page.messages.length,1);
  assert.ok((await as(events,u10Only).read_account_list_events([clubId],[]))
    .some(e=>e.id===oldEvent.id));
  assert.ok(!((await as(events,outsider).read_account_list_events([clubId],[]))
    .some(e=>e.id===oldEvent.id)));
  const restoredBatch=ok(await batch(chat.canisterId,u10Only,[clubId],[[clubId,deletedId]]));
  assert.deepEqual(restoredBatch.teams,[[clubId,deletedId,true]]);
  const restoredInbox=ok(await as(chat,u10Only).read_account_recent_conversations(u10Only,10));
  assert.ok(restoredInbox.some(c=>c.conversation_id===deletedId),
    'new explicit grant restores the single intended inbox conversation');
  console.log('PASS: current club roles, team memberships, guardian-only access and revocation, trusted chat scope, deleted-team revocation and explicit rejoin; disposable PocketIC only');
} finally {await pic?.tearDown();await server.stop();}
