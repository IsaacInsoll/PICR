import { gql } from '../gql';

export const generateZipMutation = gql(/* GraphQL */ `
  mutation GenerateZip($folderId: ID!, $fileIds: [ID!]) {
    generateZip(folderId: $folderId, fileIds: $fileIds)
  }
`);
