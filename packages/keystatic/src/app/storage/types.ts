import type { TreeEntry } from '../trees';

export type { TreeEntry };

export type BranchInfo = {
  id: string;
  commitSha: string;
  treeSha: string;
};

export type RepoInfo = {
  id: string;
  defaultBranch: string;
  isPrivate: boolean;
  owner: string;
  name: string;
  hasWritePermission: boolean;
  upstream: {
    owner: string;
    name: string;
  };
};

export type CommitInput = {
  branch: string;
  expectedHeadOid: string;
  message: { headline: string };
  fileChanges: {
    additions: { path: string; contents: string }[];
    deletions: { path: string }[];
  };
};

export type CommitResult = {
  commitSha: string;
  treeSha: string;
};

export type AuthToken = {
  accessToken: string;
};
