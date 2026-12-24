import type { FileFields, FolderFields, UserFields } from '../db/picrDb.js';
import { db } from '../db/picrDb.js';
import type { AccessType } from '@shared/gql/graphql.js';
import { folderAndAllParentIds } from '../helpers/folderAndAllParentIds.js';
import { usersForFolders } from '../helpers/usersForFolders.js';
import { sendNtfyNotification } from './sendNtfyNotification.js';
import {
  urlForImage,
  userUrlForFile,
  userUrlForFolder,
} from '../helpers/url.js';
import { dbUserDevice } from '../db/models/index.js';
import { and, eq, inArray, isNotNull } from 'drizzle-orm';
import type { ExpoNotifications } from './sendExpoNotification.js';
import { sendExpoNotifications } from './sendExpoNotification.js';
import { heroImageForFolder } from '../graphql/helpers/heroImageForFolder.js';

export type NotificationType =
  'downloaded' | 'viewed' | 'rated' | 'flagged' | 'commented';

export interface NotificationPayload {
  title: string; // it will just be 'PICR' or something like that for now
  message: string;
  url?: string;
  imageUrl?: string;
  type: NotificationType; // see https://docs.ntfy.sh/emojis/
  userId?: number; // if specified, don't notify this user as they "created" the event
}

export const sendFolderViewedNotification = async (
  folder: FolderFields,
  user: UserFields,
  type: AccessType,
  selectedFileCount?: number,
) => {
  // only notify if it's a 'public' user
  if (user.userType !== 'Link') {
    return;
  }

  const heroImage = await heroImageForFolder(folder);
  const imageUrl = heroImage ? await urlForImage(heroImage, 250) : undefined;
  await sendNotification(folder, {
    title: user.name,
    message: selectedFileCount
      ? `${type} ${selectedFileCount} ${selectedFileCount === 1 ? 'file' : 'files'} from ${folder.name}`
      : `${type} ${folder.name}`,
    type: type === 'View' ? 'viewed' : 'downloaded',
    url: userUrlForFolder(folder.id),
    imageUrl,
  });
};

export const sendCommentAddedNotification = async (
  folder: FolderFields,
  file: FileFields,
  user: UserFields,
  type: NotificationType,
  value?: string,
) => {
  const imageUrl = await urlForImage(file, 250);
  await sendNotification(folder, {
    title: user.name,
    message: `${type} ${value} on ${file.name} in ${folder.name}`,
    type,
    userId: user.id,
    url: userUrlForFile(file),
    imageUrl,
  });
};

const sendNotification = async (
  folder: FolderFields,
  payload: NotificationPayload,
) => {
  const folderIds = await folderAndAllParentIds(folder);
  const users = await usersForFolders(folderIds);
  const ntfys = users
    .filter(
      (u): u is UserFields & { ntfy: string } =>
        !!u.ntfy && payload.userId !== u.id,
    )
    .map((u) => {
      const email =
        u.ntfyEmail && u.username?.includes('@') ? u.username : undefined;
      return sendNtfyNotification(u.ntfy, payload, { email });
    });

  const userIds = users.map((u) => u.id).filter((i) => i !== payload.userId);
  const devices = await db.query.dbUserDevice.findMany({
    where: and(
      inArray(dbUserDevice.userId, userIds),
      eq(dbUserDevice.enabled, true),
      isNotNull(dbUserDevice.notificationToken),
    ),
  });
  const expos: ExpoNotifications[] = devices.map(({ notificationToken }) => ({
    token: notificationToken,
    payload,
  }));

  const sendExpo = sendExpoNotifications(expos);

  return await Promise.all([...ntfys, sendExpo]);
};
