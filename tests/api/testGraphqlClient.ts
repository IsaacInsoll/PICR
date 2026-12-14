import { getAdminAccessToken } from '../adminAuth';
import { Client, fetchExchange } from 'urql';
import type { ICredentials } from '../../shared/types/credentials';

import { adminCredentialHeader } from '../../shared/auth/adminAuth';
import { testUrl } from './testVariables';

/**
 * Admin credentials go to the admin endpoint and everything else to the
 * share-link endpoint, like the web app's clients (#150).
 */
export const createTestGraphqlClient = async (
  headers: Record<string, string>,
) => {
  return new Client({
    url:
      testUrl +
      (adminCredentialHeader in headers ? 'admin/graphql' : 'graphql'),
    suspense: true,
    exchanges: [fetchExchange],
    fetchOptions: () => {
      return { headers };
    },
  });
};

export const getUserHeader = async (credentials: ICredentials) => {
  const token = await getAdminAccessToken(testUrl, credentials);
  return { [adminCredentialHeader]: `Bearer ${token}` };
};

export const getLinkHeader = async (uuid: string, galleryPasscode?: string) => {
  return {
    uuid,
    ...(galleryPasscode ? { 'gallery-passcode': galleryPasscode } : {}),
  };
};
