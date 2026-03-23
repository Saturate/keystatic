/** Azure DevOps REST API response types */

export type AdoRef = {
  name: string;
  objectId: string;
  creator?: { displayName: string; id: string };
};

export type AdoRefsResponse = {
  value: AdoRef[];
  count: number;
};

export type AdoTreeItem = {
  objectId: string;
  relativePath: string;
  gitObjectType: 'blob' | 'tree';
  mode: string;
  /** Size in bytes — only for blobs */
  size?: number;
};

export type AdoTreeResponse = {
  treeEntries: AdoTreeItem[];
  _links: Record<string, { href: string }>;
};

/**
 * ADO items endpoint returns a flat list of items when recursionLevel=Full.
 * Different from the tree endpoint — items have paths with leading `/`.
 */
export type AdoItemResponse = {
  objectId: string;
  path: string;
  gitObjectType: 'blob' | 'tree';
  commitId: string;
  url: string;
};

export type AdoItemsResponse = {
  value: AdoItemResponse[];
  count: number;
};

export type AdoPushRefUpdate = {
  name: string;
  oldObjectId: string;
  newObjectId?: string;
};

export type AdoChangeType = 'add' | 'edit' | 'delete';

export type AdoPushChange = {
  changeType: AdoChangeType;
  item: { path: string };
  newContent?: {
    content: string;
    contentType: 'base64encoded';
  };
};

export type AdoPushRequest = {
  refUpdates: AdoPushRefUpdate[];
  commits: {
    comment: string;
    changes: AdoPushChange[];
  }[];
};

export type AdoPushResponse = {
  pushId: number;
  refUpdates: {
    repositoryId: string;
    name: string;
    oldObjectId: string;
    newObjectId: string;
  }[];
  commits: {
    commitId: string;
    treeId: string;
    comment: string;
  }[];
};

export type AdoRepositoryResponse = {
  id: string;
  name: string;
  defaultBranch: string;
  project: {
    id: string;
    name: string;
  };
  isDisabled: boolean;
  size: number;
};

export type AdoTokenResponse = {
  access_token: string;
  token_type: string;
  expires_in: number;
  refresh_token?: string;
  scope?: string;
};
