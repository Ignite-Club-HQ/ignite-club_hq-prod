import { connectLiveShardRouter } from './domains';
import type { FeatureBackendContext } from './featureRouter';
import { liveApprovalStatus } from './generalActivation';
import { readPinnedGroupRegistry } from './groupRegistryPager';
import { openLiveGroupReadSession } from './groupSessionLive';
import { assertOpenCloudGroupCanister, opencloudEnvironment, opencloudPinnedTarget } from './opencloudEnvironment';
import { withReadDeadline } from './readDeadline';

/** OpenCloud builds omit the Mainnet snapshot. Keep existing club reads on the
 * pinned base group and require a governor-approved receipt for new clubs. */
export async function createOpenCloudClub<T>(ctx: FeatureBackendContext, clubId: string,
  create: (ctx: FeatureBackendContext) => Promise<T>): Promise<T> {
  const alias = opencloudEnvironment();
  const baseGroup = 'base';
  const pinned = alias ? opencloudPinnedTarget() : null;
  if (!alias || !pinned || ctx.target.alias !== alias || ctx.target.networkKind !== 'cloud_engine' || ctx.target.host !== pinned.host ||
      Object.entries(pinned.canisterIds).some(([name, id]) => ctx.target.canisterIds[name] !== id)) {
    throw new Error('Club creation is outside the pinned OpenCloud deployment');
  }

  const { actor } = await connectLiveShardRouter(ctx.target, ctx.identity);
  await withReadDeadline((async () => {
    const registry = await readPinnedGroupRegistry((rev, cursor, limit) => actor.read_group_registry_page(alias, rev, cursor, limit));
    const approval = await liveApprovalStatus(actor, alias, registry);
    if (!approval.active) throw new Error('OpenCloud routing approval is incomplete');
    const accepting = registry.groups.filter(group => group.accepting);
    if (registry.groups.length !== 2 || !registry.groups.some(group => group.id === 'g2') ||
        accepting.length !== 1 || accepting[0].id !== baseGroup) {
      throw new Error('No approved base group is open for OpenCloud club creation');
    }
    for (const group of registry.groups) {
      for (const domain of group.domains) assertOpenCloudGroupCanister(group.id, domain.domain, domain.canister.toText());
      const photos = group.photo_store[0];
      if (!photos) throw new Error('Missing photo store in OpenCloud group');
      assertOpenCloudGroupCanister(group.id, 'media_blob_store', photos.toText());
    }
  })(), 'OpenCloud club routing approval');

  const placed = await actor.place_my_new_club(clubId, alias);
  if ('Err' in placed) throw new Error(placed.Err);
  const { club_id, group_id, revision } = placed.Ok;
  if (club_id !== clubId || group_id !== baseGroup) throw new Error('Unexpected OpenCloud club placement');

  const session = await openLiveGroupReadSession(ctx);
  try {
    return await session.createInGroup({ clubId, groupId: group_id, revision }, 'club_domain', create);
  } finally {
    session.dispose();
  }
}
