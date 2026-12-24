import { contextPermissions } from '../../auth/contextPermissions.js';
import { hashFolderContents, prepareSelectedZip } from '../../helpers/zip.js';
import { addToZipQueue } from '../../helpers/zipQueue.js';
import { GraphQLID, GraphQLList, GraphQLNonNull, GraphQLString } from 'graphql';
import { AccessType, LinkMode } from '@shared/gql/graphql.js';
import { createAccessLog, updateUserLastAccess } from '../../db/picrDb.js';
import type { PicrResolver } from '../helpers/picrResolver.js';
import type { MutationGenerateZipArgs } from '@shared/gql/graphql.js';
import { GraphQLError } from 'graphql/error/index.js';
import { sendFolderViewedNotification } from '../../notifications/notifications.js';
import { log } from '../../logger.js';

const resolver: PicrResolver<object, MutationGenerateZipArgs> = async (
  _,
  params,
  context,
) => {
  const { user, folder } = await contextPermissions(
    context,
    params.folderId,
    'View',
  );
  if (user.userType === 'Link' && user.linkMode === LinkMode.ProofNoDownloads) {
    throw new GraphQLError('Downloads are disabled for this link');
  }
  const started = Date.now();
  let stage = 'hashing folder contents';
  try {
    const archive =
      params.fileIds != null
        ? await prepareSelectedZip(folder, params.fileIds, user.id)
        : await hashFolderContents(folder);
    stage = 'recording download activity';
    const logged = await createAccessLog(
      user,
      folder,
      context,
      AccessType.Download,
    );
    if (logged) {
      await updateUserLastAccess(user.id);
    }

    stage = 'queueing generation';
    addToZipQueue(archive);
    log(
      'info',
      `ZIP request accepted for folder ${folder.id} (${archive.hash}) in ${Date.now() - started}ms`,
    );
    if (logged) {
      // Delivery must not wait for external notification services or their
      // metadata lookups. Catch failures from the entire notification path.
      void sendFolderViewedNotification(
        folder,
        user,
        AccessType.Download,
        archive.selectedFiles?.length,
      ).catch((error: unknown) => {
        log(
          'error',
          `ZIP download notification failed for folder ${folder.id}: ${String(error)}`,
        );
      });
    }
    return archive.hash;
  } catch (error) {
    log(
      'error',
      `ZIP request failed for folder ${folder.id} while ${stage}: ${String(error)}`,
    );
    throw error;
  }
};

export const generateZip = {
  type: new GraphQLNonNull(GraphQLString),
  resolve: resolver,
  args: {
    fileIds: { type: new GraphQLList(new GraphQLNonNull(GraphQLID)) },
    folderId: { type: GraphQLID },
  },
};
