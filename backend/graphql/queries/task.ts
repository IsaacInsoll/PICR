import { queueTaskStatus } from '../../filesystem/fileQueue.js';
import type { Task, QueryTasksArgs } from '@shared/gql/graphql.js';
import { zipTaskStatus } from '../../helpers/zipQueue.js';
import { contextPermissions } from '../../auth/contextPermissions.js';
import { GraphQLID, GraphQLList, GraphQLString, GraphQLNonNull } from 'graphql';
import { taskType } from '../types/taskType.js';
import type { PicrResolver } from '../helpers/picrResolver.js';
import { mediaScanTaskStatus } from '../../filesystem/mediaScanActivity.js';
import { postBootMaintenanceTaskStatus } from '../../boot/postBootMaintenanceStatus.js';

export const taskResolver: PicrResolver<object, QueryTasksArgs> = async (
  _,
  params,
  context,
) => {
  const { folder, permissions } = await contextPermissions(
    context,
    params.folderId ?? 1,
    'View',
  );

  const taskList: Task[] = [];
  // ZIPs are only reported to a client that already holds the download ID. The
  // ID is enough to download the archive, so it must not appear in the general
  // list, where proof-only visitors could read it.
  if (params.downloadId) {
    const zip = zipTaskStatus(folder, params.downloadId);
    return zip ? [zip] : [];
  }

  if (permissions === 'Admin') {
    const scan = mediaScanTaskStatus();
    if (scan) taskList.push(scan);

    const thumbs = queueTaskStatus();
    if (thumbs) taskList.push(thumbs);

    const maintenance = postBootMaintenanceTaskStatus();
    if (maintenance) taskList.push(maintenance);
  }

  return taskList;
};

export const tasks = {
  type: new GraphQLNonNull(new GraphQLList(new GraphQLNonNull(taskType))),
  resolve: taskResolver,
  args: {
    downloadId: { type: GraphQLString },
    folderId: { type: GraphQLID },
  },
};
