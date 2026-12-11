// @flow
import { type AttachmentsForResources } from '../EditorFunctions/AttachmentResources';

const remoteId = /^remote:([A-Za-z0-9_-]{32})$/;

/** Remote IDs are scoped to the authenticated, currently leased project session. */
export const withRemoteAttachments = (
  attachments: AttachmentsForResources,
  getAuthorization: () => ?{| token: string, sessionId: string |}
): AttachmentsForResources => ({
  ...attachments,
  getFiles: async ids => {
    const authorization = getAuthorization();
    const files: { [string]: ?File } = {};
    if (!authorization) return files;
    await Promise.all(Array.from(new Set(ids)).map(async id => {
      const match = remoteId.exec(id);
      if (!match) return;
      const response = await fetch('/mcp/assets/' + match[1], {
        headers: {
          Authorization: 'Bearer ' + authorization.token,
          'Mcp-Session-Id': authorization.sessionId,
        },
        credentials: 'omit',
        cache: 'no-store',
        redirect: 'error',
      });
      if (!response.ok) throw new Error('Remote asset is unavailable.');
      const name = response.headers.get('X-Asset-Name');
      if (!name || !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(name))
        throw new Error('Invalid remote asset name.');
      const blob = await response.blob();
      if (blob.size > 16 * 1024 * 1024) throw new Error('Remote asset is too large.');
      files[id] = new File([blob], name, { type: blob.type });
    }));
    return files;
  },
});
